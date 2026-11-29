'use strict';

// "For you" wave: grows to ~60 tracks in the background, keeps growing while it
// plays (no repeats), the carousel follows the playing track, and refreshing
// starts the new wave right away.

(function () {
  var TARGET = 60;
  var waveGen = 0;
  var sessionSeen = { ids: new Set(), keys: new Set() };

  function idOf(t) {
    return (typeof getTrackCanonicalId === 'function' ? getTrackCanonicalId(t) : '') || (t && t.id ? String(t.id).trim() : '');
  }
  function keyOf(t) {
    if (!t || !t.artist || !t.title || typeof getTrackNormalizedKey !== 'function') return '';
    var k = getTrackNormalizedKey(t.artist, t.title);
    return k && k !== '::' ? k : '';
  }
  function remember(tracks) {
    (tracks || []).forEach(function (t) {
      var i = idOf(t), k = keyOf(t);
      if (i) sessionSeen.ids.add(i);
      if (k) sessionSeen.keys.add(k);
    });
    if (sessionSeen.ids.size > 600) sessionSeen = { ids: new Set(), keys: new Set() };
  }
  // audio.js calls this when it adds tracks to the queue
  window.rememberWaveShown = remember;

  function isUsable(t) {
    if (!t || !t.title || (!t.id && !t.url)) return false;
    if (typeof isTrackBlocked === 'function' && isTrackBlocked(t)) return false;
    if (typeof isArtistBlocked === 'function' && isArtistBlocked(t.artist)) return false;
    if (typeof isTrackFailedOrUnavailable === 'function' && isTrackFailedOrUnavailable(t)) return false;
    if (typeof getTrackThumbUrl === 'function' && !getTrackThumbUrl(t)) return false;
    if (typeof waveTrackMatchesSource === 'function' && !waveTrackMatchesSource(t)) return false;
    return true;
  }

  function persistWave() {
    var list = (myWaveCurrentTracks || []).slice(0, 150);
    try { localStorage.setItem('riff_my_wave_cache', JSON.stringify({ ts: Date.now(), tracks: list })); } catch (e) {}
    try { if (window.HomeCache && typeof window.HomeCache.set === 'function') window.HomeCache.set('home_vibe', list); } catch (e) {}
  }

  // Adds tracks to the wave list + carousel (and to the queue while the wave plays).
  function waveAppend(tracks, opts) {
    opts = opts || {};
    if (!Array.isArray(tracks) || tracks.length === 0) return [];
    if (!Array.isArray(myWaveCurrentTracks)) myWaveCurrentTracks = [];
    var ids = new Set(), keys = new Set();
    myWaveCurrentTracks.forEach(function (t) { var i = idOf(t), k = keyOf(t); if (i) ids.add(i); if (k) keys.add(k); });
    var fresh = [];
    tracks.forEach(function (t) {
      if (!isUsable(t)) return;
      var i = idOf(t), k = keyOf(t);
      if ((i && ids.has(i)) || (k && keys.has(k))) return;
      if (i) ids.add(i);
      if (k) keys.add(k);
      fresh.push(t);
    });
    if (fresh.length === 0) return [];

    myWaveCurrentTracks.push.apply(myWaveCurrentTracks, fresh);
    state.vibeTracks = myWaveCurrentTracks;
    persistWave();

    // carousel
    try {
      var row = document.getElementById('home-vibe-grid');
      if (row && homeMode === 'wave') {
        var existing = row.querySelectorAll('.my-wave-track-card').length;
        if (existing === 0) {
          renderHomeCarousel('wave');
        } else {
          var frag = document.createDocumentFragment();
          fresh.forEach(function (t, n) { frag.appendChild(buildHomeCard(t, 'wave', existing + n)); });
          row.appendChild(frag);
          if (typeof updateCoverflowCards === 'function') updateCoverflowCards(row);
          if (typeof refreshOverflowFades === 'function') refreshOverflowFades();
        }
      }
    } catch (e) {}

    // queue (only when the caller did not already add them there)
    if (opts.queue && state.myWaveActive && Array.isArray(state.queue)) {
      var qIds = new Set(), qKeys = new Set();
      state.queue.forEach(function (t) { var i = idOf(t), k = keyOf(t); if (i) qIds.add(i); if (k) qKeys.add(k); });
      var toQueue = fresh.filter(function (t) {
        var i = idOf(t), k = keyOf(t);
        return !((i && qIds.has(i)) || (k && qKeys.has(k)));
      });
      if (toQueue.length) {
        state.queue.push.apply(state.queue, toQueue);
        try { if (typeof updateQueueBadge === 'function') updateQueueBadge(); } catch (e) {}
        try { if (typeof renderQueueView === 'function' && state.currentView === 'queue') renderQueueView(); } catch (e) {}
      }
    }
    return fresh;
  }
  window.waveAppend = waveAppend;

  async function fetchMore(limit) {
    var taste = typeof computeTasteProfile === 'function' ? await computeTasteProfile() : { seeds: [], topArtists: [] };
    var base = typeof getWaveAvoid === 'function' ? getWaveAvoid() : { ids: [], keys: [], artists: [] };
    var ids = new Set(Array.isArray(base.ids) ? base.ids : []);
    var keys = new Set(Array.isArray(base.keys) ? base.keys : []);
    sessionSeen.ids.forEach(function (i) { ids.add(i); });
    sessionSeen.keys.forEach(function (k) { keys.add(k); });
    var add = function (t) { var i = idOf(t), k = keyOf(t); if (i) ids.add(i); if (k) keys.add(k); };
    (myWaveCurrentTracks || []).forEach(add);
    if (state.myWaveActive) (state.queue || []).forEach(add);
    var res = await fetch('http://127.0.0.1:' + state.serverPort + '/api/vibe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        history: (state.history || []).slice(0, 30),
        favorites: (state.favorites || []).slice(0, 25),
        platform: 'youtube',
        source: (typeof getWaveSource === 'function' ? getWaveSource() : 'youtube'),
        limit: limit || 16,
        clientProfile: taste,
        seeds: taste.seeds || [],
        avoid: { ids: Array.from(ids), keys: Array.from(keys), artists: Array.isArray(base.artists) ? base.artists : [] }
      })
    });
    var data = await res.json();
    return (data && data.success && Array.isArray(data.tracks)) ? data.tracks : [];
  }

  // Grow the current wave up to TARGET tracks, in the background.
  async function waveFillInBackground() {
    var gen = ++waveGen;
    if (state.isHotPicks) return;
    remember(myWaveCurrentTracks);
    var empties = 0, attempts = 0;
    while (gen === waveGen && (myWaveCurrentTracks || []).length < TARGET && empties < 2 && attempts < 8) {
      attempts++;
      var more = [];
      try { more = await fetchMore(16); } catch (e) { more = []; }
      if (gen !== waveGen) return;
      var added = waveAppend(more, { queue: true });
      remember(added);
      empties = added.length ? 0 : empties + 1;
    }
  }
  window.waveFillInBackground = waveFillInBackground;
  window.waveCancelFill = function () { waveGen++; };

  // Start the current wave from its first track (or a random one when shuffle is on).
  function startNewWave() {
    var list = myWaveCurrentTracks;
    if (!Array.isArray(list) || list.length === 0) return false;
    state.isRadioQueue = true;
    state.myWaveActive = true;
    state._shufflePlayedIndices = new Set();
    state._shufflePlayedIds = new Set();
    var startIdx = state.isShuffle ? Math.floor(Math.random() * list.length) : 0;
    playTrack(list[startIdx], list.slice(), startIdx);
    return true;
  }
  window.startNewWave = startNewWave;

  // ---- carousel follows the playing track ----
  var pendingFollow = null;

  function scrollRowToPlaying(row, instant) {
    if (!row || !pendingFollow) return;
    var list = myWaveCurrentTracks || [];
    var idx = list.findIndex(function (t) { return isSameTrack(t, pendingFollow); });
    if (idx < 0) return;
    if (instant) {
      var cards = row.querySelectorAll('.my-wave-track-card');
      if (cards.length > 1) {
        var step = cards[1].offsetLeft - cards[0].offsetLeft;
        if (step > 0) row.scrollLeft = Math.max(0, Math.min(idx, cards.length - 1)) * step;
      }
      if (typeof updateCoverflowCards === 'function') updateCoverflowCards(row);
    } else {
      scrollCarouselTo(row, idx);
    }
  }

  window.waveFollowTrack = function (track) {
    try {
      if (!track || !state.myWaveActive || homeMode !== 'wave') return;
      pendingFollow = track;
      var row = document.getElementById('home-vibe-grid');
      if (!row) return;
      if (row.offsetParent === null) return; // Home is not visible; done when it appears
      scrollRowToPlaying(row, false);
    } catch (e) {}
  };

  function initFollowObserver() {
    var row = document.getElementById('home-vibe-grid');
    if (!row || typeof IntersectionObserver !== 'function') return;
    new IntersectionObserver(function (entries) {
      if (entries.some(function (en) { return en.isIntersecting; }) && state.myWaveActive && homeMode === 'wave' && state.currentTrack) {
        pendingFollow = state.currentTrack;
        scrollRowToPlaying(row, true);
      }
    }).observe(row);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initFollowObserver);
  else initFollowObserver();
})();
