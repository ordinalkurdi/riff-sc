'use strict';

// SoundCloud account: sign in, like sync (heart -> SoundCloud) and imports.
// Server side lives in src/server/soundcloud-auth.js (/api/sc-* routes).

(function () {
  var scImporting = false;

  function scBase() {
    return 'http://127.0.0.1:' + state.serverPort;
  }

  function scEl(id) { return document.getElementById(id); }

  function scSetShown(id, shown) {
    var e = scEl(id);
    if (e) e.style.display = shown ? '' : 'none';
  }

  function scToast(msg, kind) {
    if (typeof showToast === 'function') showToast(msg, kind || 'info');
  }

  async function loadScAccount() {
    var data = null;
    try {
      var res = await fetch(scBase() + '/api/sc-status');
      data = await res.json();
    } catch (e) {}
    renderScAccount(data);
  }

  function renderScAccount(data) {
    var nameEl = scEl('sc-account-name');
    var subEl = scEl('sc-account-sub');
    if (!nameEl || !subEl) return;
    var authed = !!(data && data.success && data.authenticated && data.profile);
    if (authed) {
      nameEl.textContent = data.profile.username || 'SoundCloud user';
      subEl.textContent = 'Connected · hearts on SoundCloud tracks sync to your account';
    } else {
      nameEl.textContent = 'SoundCloud account';
      subEl.textContent = (data && data.error) ? data.error : 'Not connected';
    }
    scSetShown('btn-sc-login', !authed);
    scSetShown('btn-sc-logout', authed);
    scSetShown('sc-account-actions', authed);
  }

  async function scLogin() {
    if (!window.electronAPI || typeof window.electronAPI.scLogin !== 'function') {
      scToast('Sign in is only available in the desktop app', 'info');
      return;
    }
    var btn = scEl('btn-sc-login');
    if (btn) btn.disabled = true;
    var result = null;
    try {
      result = await window.electronAPI.scLogin();
    } catch (e) {
      result = { ok: false, error: e && e.message ? e.message : 'Sign in failed' };
    }
    if (btn) btn.disabled = false;
    if (result && result.ok && result.profile) {
      scToast('Connected as ' + result.profile.username, 'success');
    } else if (result && result.error === 'already_open') {
      scToast('The sign in window is already open', 'info');
    } else if (result && result.error && result.error !== 'window_closed') {
      scToast('Sign in failed: ' + result.error, 'error');
    } else {
      scToast('Sign in was not completed', 'info');
    }
    loadScAccount();
  }

  async function scLogout() {
    if (window.electronAPI && typeof window.electronAPI.scLogout === 'function') {
      try { await window.electronAPI.scLogout(); } catch (e) {}
    }
    scToast('Logged out of SoundCloud', 'info');
    loadScAccount();
  }

  // Push a like/unlike to the user's SoundCloud account (when connected).
  async function syncScLike(track, liked) {
    try {
      if (!track || track.platform !== 'soundcloud' || !/^\d+$/.test(String(track.id || ''))) return;
      var res = await fetch(scBase() + '/api/sc-like', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trackId: String(track.id), liked: !!liked })
      });
      var data = await res.json();
      if (data && data.success) return;
      // Not signed in is the normal case for local-only users: stay quiet.
      if (data && data.code === 'NOT_AUTHENTICATED') { loadScAccount(); return; }
      scToast('Saved locally, but the SoundCloud like failed: ' + ((data && data.error) || 'unknown error'), 'error');
    } catch (e) {
      scToast('Saved locally, but the SoundCloud like failed', 'error');
    }
  }
  window.syncScLike = syncScLike;

  async function importScLikes() {
    if (scImporting) return;
    scImporting = true;
    var btn = scEl('btn-sc-import-likes');
    if (btn) btn.disabled = true;
    try {
      var res = await fetch(scBase() + '/api/sc-likes');
      var data = await res.json();
      if (!data.success || !Array.isArray(data.tracks)) throw new Error(data.error || 'Failed to fetch liked tracks');
      var existing = new Set(state.favorites.map(function (f) { return getTrackCanonicalId(f); }));
      var fresh = data.tracks.filter(function (t) { return !existing.has(getTrackCanonicalId(t)); });
      if (fresh.length > 0) {
        state.favorites = fresh.map(stampAddedAt).concat(state.favorites);
        try { localStorage.setItem('devsize_favorites', JSON.stringify(state.favorites)); } catch (e) {}
        if (typeof updateFavoritesBadge === 'function') updateFavoritesBadge();
        if (typeof updateFavoriteIcon === 'function') updateFavoriteIcon();
        if (state.currentView === 'favorites' && typeof renderFavoritesView === 'function') renderFavoritesView();
      }
      var skipped = data.tracks.length - fresh.length;
      scToast(
        'Imported ' + fresh.length + ' liked track' + (fresh.length === 1 ? '' : 's') + (skipped ? ', ' + skipped + ' already saved' : ''),
        fresh.length ? 'success' : 'info'
      );
    } catch (e) {
      scToast('Import failed: ' + e.message, 'error');
    } finally {
      scImporting = false;
      if (btn) btn.disabled = false;
    }
  }

  function mergeScPlaylist(name, cover, tracks) {
    var cleanName = String(name || 'Imported playlist').trim() || 'Imported playlist';
    var pl = state.playlists.find(function (p) { return (p.name || '').toLowerCase() === cleanName.toLowerCase(); });
    if (!pl) {
      var created = createPlaylist(cleanName, tracks, cover || '', { skipOpen: true, importedPlatform: 'soundcloud', importedAt: Date.now() });
      return created ? created.tracks.length : 0;
    }
    var added = 0;
    for (var i = 0; i < tracks.length; i++) {
      var t = tracks[i];
      if (!t) continue;
      if (!pl.tracks.some(function (x) { return isSameTrack(x, t); })) {
        pl.tracks.push(stampAddedAt(t));
        added++;
      }
    }
    if (added) {
      try { localStorage.setItem('devsize_playlists', JSON.stringify(state.playlists)); } catch (e) {}
    }
    return added;
  }

  async function importScPlaylists(kind) {
    if (scImporting) return;
    scImporting = true;
    var btn = scEl(kind === 'own' ? 'btn-sc-import-playlists' : 'btn-sc-import-liked-playlists');
    var progressEl = scEl('sc-playlists-progress');
    if (btn) btn.disabled = true;
    try {
      var listPath = kind === 'own' ? '/api/sc-playlists' : '/api/sc-liked-playlists';
      var listRes = await fetch(scBase() + listPath);
      var listData = await listRes.json();
      if (!listData.success || !Array.isArray(listData.playlists)) throw new Error(listData.error || 'Failed to fetch playlists');
      var playlists = listData.playlists;
      if (playlists.length === 0) {
        scToast(kind === 'own' ? 'No playlists on your SoundCloud account' : 'You have no liked playlists', 'info');
        return;
      }
      var imported = 0, addedTracks = 0, failed = 0;
      for (var i = 0; i < playlists.length; i++) {
        var pl = playlists[i];
        if (progressEl) {
          progressEl.style.display = '';
          progressEl.textContent = 'Importing "' + pl.name + '" (' + (i + 1) + '/' + playlists.length + ')…';
        }
        try {
          var trRes = await fetch(scBase() + '/api/sc-playlist-tracks?id=' + encodeURIComponent(pl.id));
          var trData = await trRes.json();
          if (!trData.success || !Array.isArray(trData.tracks)) throw new Error(trData.error || 'Failed to fetch playlist tracks');
          addedTracks += mergeScPlaylist(trData.name || pl.name, trData.cover || pl.cover, trData.tracks);
          imported++;
        } catch (e) {
          failed++;
        }
      }
      if (typeof renderPlaylistsList === 'function') renderPlaylistsList();
      scToast(
        'Imported ' + imported + '/' + playlists.length + ' playlist' + (playlists.length === 1 ? '' : 's') +
          (addedTracks ? ' (' + addedTracks + ' new track' + (addedTracks === 1 ? '' : 's') + ')' : '') +
          (failed ? ', ' + failed + ' failed' : ''),
        imported ? 'success' : 'error'
      );
    } catch (e) {
      scToast('Import failed: ' + e.message, 'error');
    } finally {
      scImporting = false;
      if (btn) btn.disabled = false;
      if (progressEl) { progressEl.textContent = ''; progressEl.style.display = 'none'; }
    }
  }

  function bind(id, fn) {
    var b = scEl(id);
    if (b) b.addEventListener('click', fn);
  }

  function initScAccountUi() {
    bind('btn-sc-login', scLogin);
    bind('btn-sc-logout', scLogout);
    bind('btn-sc-import-likes', importScLikes);
    bind('btn-sc-import-playlists', function () { importScPlaylists('own'); });
    bind('btn-sc-import-liked-playlists', function () { importScPlaylists('liked'); });
    scSetShown('btn-sc-logout', false);
    scSetShown('sc-account-actions', false);
    scSetShown('sc-playlists-progress', false);

    // Refresh the account card whenever Integrations is opened.
    if (typeof showSettingsCategory === 'function') {
      var orig = showSettingsCategory;
      window.showSettingsCategory = function (cat) {
        var r = orig.apply(this, arguments);
        if (cat === 'integrations') loadScAccount();
        return r;
      };
    }
    setTimeout(loadScAccount, 1500);
    window.addEventListener('focus', function () { loadScAccount(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initScAccountUi);
  } else {
    initScAccountUi();
  }
})();

// ---- "My Wave" source switch (YouTube / SoundCloud) on the home page ----
(function () {
  var KEY = 'riff_wave_source';

  function getWaveSource() {
    try { return localStorage.getItem(KEY) === 'soundcloud' ? 'soundcloud' : 'youtube'; } catch (e) { return 'youtube'; }
  }
  window.getWaveSource = getWaveSource;

  // true when a track belongs to the currently selected wave source
  function waveTrackMatchesSource(track) {
    if (!track) return false;
    var isSc = track.platform === 'soundcloud' || track.source === 'soundcloud';
    return getWaveSource() === 'soundcloud' ? isSc : !isSc;
  }
  window.waveTrackMatchesSource = waveTrackMatchesSource;

  function reflect() {
    var cur = getWaveSource();
    document.querySelectorAll('#wave-source-toggle .wave-source-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.source === cur);
    });
  }

  function setWaveSource(src) {
    src = src === 'soundcloud' ? 'soundcloud' : 'youtube';
    if (src === getWaveSource()) return;
    try { localStorage.setItem(KEY, src); } catch (e) {}
    // the cached wave belongs to the previous source
    try { localStorage.removeItem('riff_my_wave_cache'); } catch (e) {}
    try { if (window.HomeCache && typeof window.HomeCache.set === 'function') window.HomeCache.set('home_vibe', []); } catch (e) {}
    // drop what is on screen from the previous source right away
    try { myWaveCurrentTracks = []; state.vibeTracks = []; } catch (e) {}
    reflect();
    var refresh = document.getElementById('btn-refresh-vibe');
    window._waveRefreshNoAutoplay = !state.myWaveActive;
    if (refresh) refresh.click();
    else if (typeof fetchPersonalVibe === 'function') fetchPersonalVibe(true).catch(function () {});
  }
  window.setWaveSource = setWaveSource;

  function init() {
    var wrap = document.getElementById('wave-source-toggle');
    if (!wrap) return;
    wrap.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.wave-source-btn') : null;
      if (b) setWaveSource(b.dataset.source);
    });
    reflect();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
