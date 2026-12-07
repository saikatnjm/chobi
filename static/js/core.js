/* Shared helpers. Everything hangs off window.CHOBI; no build step, no dependencies. */
(() => {
  'use strict';
  const D = (window.CHOBI = {});

  D.$ = (s, el = document) => el.querySelector(s);
  D.$$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  D.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  D.dec = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  D.icon = (id, cls) => `<svg${cls ? ` class="${cls}"` : ''} aria-hidden="true"><use href="#i-${id}"/></svg>`;
  D.isDir = (href) => href.endsWith('/');
  D.baseName = (href) => D.dec(href.replace(/\/$/, '').split('/').pop() || '/');

  /* Browser storage is a convenience only; every read/write may fail. */
  D.store = {
    get(k, d) { try { const v = localStorage.getItem('chobi.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { if (v == null) localStorage.removeItem('chobi.' + k); else localStorage.setItem('chobi.' + k, JSON.stringify(v)); } catch (e) {} },
  };

  D.toast = (msg, ms = 2000) => {
    const t = D.$('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(D.toast.tm); D.toast.tm = setTimeout(() => t.classList.remove('show'), ms);
  };

  D.api = async (path, params, opts = {}) => {
    const qs = params instanceof URLSearchParams ? params.toString() : new URLSearchParams(params || {}).toString();
    const init = { method: opts.method || 'GET', signal: opts.signal };
    if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers = { 'Content-Type': 'application/json' }; }
    if (init.method !== 'GET' && !init.headers) init.headers = { 'Content-Type': 'application/json' };
    const r = await fetch(`/api/${path}${qs ? '?' + qs : ''}`, init);
    let data = null;
    try { data = await r.json(); } catch (e) { /* not JSON */ }
    if (!r.ok && r.status !== 202) throw new Error((data && data.error) || `Request failed (${r.status})`);
    if (r.status === 202) data = { ...(data || {}), _pending: true };
    return data;
  };

  /* ---- file types ---- */
  const TYPES = {
    video: 'mkv mp4 avi m4v mov wmv flv webm mpg mpeg ts m2ts vob 3gp divx rmvb',
    audio: 'mp3 flac aac m4a wav ogg opus wma mka',
    image: 'jpg jpeg png gif webp bmp svg ico',
    sub: 'srt ass ssa sub vtt idx sup',
    archive: 'zip rar 7z tar gz bz2 xz tgz r00 r01',
    disc: 'iso img bin cue mdf mds nrg',
    app: 'exe msi apk xapk apks obb dmg deb rpm appimage bat sh jar',
    doc: 'pdf epub mobi azw3 doc docx txt nfo md rtf chm xls xlsx ppt pptx',
  };
  const EXT2TYPE = {};
  for (const [t, list] of Object.entries(TYPES)) list.split(' ').forEach((e) => (EXT2TYPE[e] = t));
  D.extOf = (name) => { const m = /\.([a-z0-9]{1,8})$/i.exec(name); return m ? m[1].toLowerCase() : ''; };
  D.typeOf = (href) => (D.isDir(href) ? 'folder' : EXT2TYPE[D.extOf(D.baseName(href))] || 'file');

  D.fmtSize = (b) => {
    if (b == null) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let n = b;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
    return (i === 0 ? n : n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0)) + ' ' + u[i];
  };
  const dfmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  D.fmtDate = (t) => {
    if (!t) return '';
    const days = (Date.now() - t) / 864e5;
    if (days < 1 && days > -1) return 'Today';
    if (days < 2 && days > 0) return 'Yesterday';
    if (days < 7 && days > 0) return Math.floor(days) + ' days ago';
    return dfmt.format(t);
  };
  D.fmtTime = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  };

  /* Search normalisation: case, accents, dots, underscores, punctuation. */
  D.norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  /* ---- servers ---- */
  D.portal = null; // {sections: {name: [{section,name,host,href,url,source}]}, hosts: {id: {base, source, kind}}}
  D.status = {};
  D.origUrl = (host, href) => {
    const h = D.portal && D.portal.hosts[host];
    return (h ? h.base : `http://172.16.50.${host}`) + href;
  };
  D.hostLabel = (host) => {
    const h = D.portal && D.portal.hosts[host];
    if (!h) return host;
    return h.base.replace(/^https?:\/\//, '');
  };
  D.loadPortal = async () => {
    try { D.portal = await D.api('portal'); } catch (e) { D.portal = { sections: {}, hosts: {}, errors: [e.message] }; }
    document.dispatchEvent(new CustomEvent('chobi:portal'));
    return D.portal;
  };
  D.loadStatus = async () => {
    try { D.status = await D.api('status'); } catch (e) { /* ignore */ }
    document.dispatchEvent(new CustomEvent('chobi:status'));
  };

  D.copy = async (text) => {
    try { await navigator.clipboard.writeText(text); D.toast('Link copied'); }
    catch (e) { prompt('Copy this link:', text); }
  };

  /* Genres (from Wikidata via the server): {Thriller: Set(groupKey), ...} */
  D.genres = null;
  D.loadGenres = async () => {
    for (let i = 0; i < 60; i++) {
      try {
        const r = await D.api('genres');
        if (!r._pending) {
          D.genres = {};
          for (const [g, keys] of Object.entries(r.genres)) D.genres[g] = new Set(keys);
          document.dispatchEvent(new CustomEvent('chobi:genres'));
          return D.genres;
        }
      } catch (e) { return null; }
      await new Promise((res) => setTimeout(res, 5000));
    }
    return null;
  };
  D.genresOf = (key) => (D.genres ? Object.keys(D.genres).filter((g) => D.genres[g].has(key)) : []);

  /* IMDb + Rotten Tomatoes ratings (via the server): groupKey -> {imdb: 8.6, votes, rt: 73|null, id: 'tt…'} */
  D.ratings = new Map();
  D.loadRatings = async () => {
    // The first build looks up the whole library, so keep polling quietly for up to ~40 min.
    for (let i = 0; i < 120; i++) {
      try {
        const r = await D.api('ratings');
        if (!r._pending) {
          const m = new Map();
          for (const [k, a] of Object.entries(r.ratings || {})) m.set(k, { imdb: (+a[0] || 0) / 10, votes: +a[1] || 0, rt: a[2] == null || isNaN(a[2]) ? null : Math.round(a[2]), id: String(a[3] || '') });
          D.ratings = m;
          document.dispatchEvent(new CustomEvent('chobi:ratings'));
          return m;
        }
      } catch (e) { return null; }
      await new Promise((res) => setTimeout(res, 20000));
    }
    return null;
  };

  /* Watch history ("Continue watching"), stored by the local server. */
  D.history = [];
  D.loadHistory = async () => {
    try { D.history = (await D.api('history')).items || []; } catch (e) { /* ignore */ }
    D.indexHistory();
    document.dispatchEvent(new CustomEvent('chobi:history'));
    return D.history;
  };
  D.saveHistory = (item, quiet) => {
    const i = D.history.findIndex((h) => h.id === item.id);
    const wasDone = i >= 0 && D.isDone(D.history[i]);
    if (i >= 0) D.history.splice(i, 1);
    D.history.unshift({ ...item, at: Date.now() });
    D.indexHistory();
    D.api('history', null, { method: 'POST', body: item }).catch(() => {});
    if (!quiet || wasDone !== D.isDone(item)) document.dispatchEvent(new CustomEvent('chobi:history'));
  };
  D.deleteHistory = (id) => {
    D.history = D.history.filter((h) => h.id !== id);
    D.indexHistory();
    D.api('history', { id }, { method: 'DELETE' }).catch(() => {});
    document.dispatchEvent(new CustomEvent('chobi:history'));
  };
  /* Finished = marked done, or into the end credits (last 5 min / 7% of a movie, last 15 s of a short clip). */
  D.isDone = (h) => !!h && (h.done === true || (h.dur > 0 && (h.dur > 600
    ? h.pos >= h.dur * 0.93 || h.dur - h.pos <= 300
    : h.pos >= h.dur - 15)));
  // Quick lookups for posters: which movies are watched, and how far the others got.
  D.hidx = { watched: new Set(), prog: new Map() };
  D.indexHistory = () => {
    const watched = new Set(), prog = new Map();
    for (const h of D.history) {
      if (!h.key) continue;
      if (D.isDone(h)) watched.add(h.key);
      else if (h.dur && !prog.has(h.key)) prog.set(h.key, Math.round((h.pos / h.dur) * 100));
    }
    D.hidx = { watched, prog };
  };
  D.markWatched = (g, on) => {
    if (on) {
      D.saveHistory({ id: 'key:' + g.key, key: g.key, title: g.t + (g.y ? ` (${g.y})` : ''), poster: g.poster ? { host: g.poster.host, href: g.poster.href } : null, pos: 1, dur: 1, done: true });
    } else {
      D.history.filter((h) => h.key === g.key && D.isDone(h)).forEach((h) => D.deleteHistory(h.id));
    }
  };
  /* My list ("Watch later" / favourites), stored by the local server so every device sees the same list.
     Items: {id, kind: 'movie'|'folder', title, key?, y?, host?, href?, poster?, at}. */
  D.mylist = [];
  D.listIds = new Set();
  const listChanged = () => { D.listIds = new Set(D.mylist.map((i) => i.id)); document.dispatchEvent(new CustomEvent('chobi:mylist')); };
  D.loadMyList = async () => {
    try { D.mylist = (await D.api('mylist')).items || []; } catch (e) { /* ignore */ }
    listChanged();
    return D.mylist;
  };
  D.listItemForMovie = (g) => ({ id: 'key:' + g.key, kind: 'movie', key: g.key, title: g.t, y: g.y || undefined, poster: g.poster ? { host: g.poster.host, href: g.poster.href } : undefined });
  D.listItemForFolder = (host, href, title) => ({ id: `f:${host}|${href}`, kind: 'folder', host, href, title, poster: { host, href } });
  D.inList = (id) => D.listIds.has(id);
  // Add or remove; returns true when it is now in the list.
  D.toggleList = (item) => {
    const on = !D.inList(item.id);
    if (on) {
      D.mylist.unshift({ ...item, at: Date.now() });
      D.api('mylist', null, { method: 'POST', body: item }).catch(() => D.toast("Couldn't save My list"));
    } else {
      D.mylist = D.mylist.filter((i) => i.id !== item.id);
      D.api('mylist', { id: item.id }, { method: 'DELETE' }).catch(() => {});
    }
    listChanged();
    D.toast(on ? `Added to My list: ${item.title}` : 'Removed from My list');
    return on;
  };
  D.listBtnHtml = (id, cls = 'btn ghost') => {
    const on = D.inList(id);
    return `<button type="button" class="${cls}${on ? ' on' : ''}" data-mylist="${D.esc(id)}" aria-pressed="${on}" title="${on ? 'Remove from My list' : 'Save to watch later'}">${D.icon(on ? 'check' : 'plus')}${on ? 'In My list' : 'My list'}</button>`;
  };

  /* "Show/Season 1/Show.S01E05.mkv" -> {show, ep: 'S01E05'} */
  D.episodeInfo = (href) => {
    const name = D.baseName(href);
    const m = /\bS(\d{1,2})[ ._-]?E(\d{1,3})\b/i.exec(name) || /\b(\d{1,2})x(\d{2,3})\b/.exec(name);
    if (!m) return null;
    const parts = D.dec(href).split('/').filter(Boolean);
    parts.pop();
    let folder = parts.pop() || '';
    if (/^season|^s\d+$/i.test(folder.trim())) folder = parts.pop() || folder;
    const show = folder.replace(/\s*[([].*$/, '').replace(/-(?=[A-Z])/g, ': ').trim() || name;
    return { show, ep: `S${String(+m[1]).padStart(2, '0')}E${String(+m[2]).padStart(2, '0')}` };
  };
  /* Folder that holds the poster for a file: its own folder, or the show folder above "Season N". */
  D.posterFolder = (href) => {
    const parts = href.split('/');
    parts.pop();
    const folder = D.dec(parts[parts.length - 1] || '');
    if (/^season|^s\d+$/i.test(folder.trim())) parts.pop();
    return parts.join('/') + '/';
  };

  /* Posters fade in when loaded; a missing poster leaves the typographic card. */
  document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.poster')) e.target.classList.add('ok'); }, true);
  document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG' && e.target.closest('.poster')) e.target.remove(); }, true);

  /* Playback URL helpers */
  D.m3uUrl = (host, href, title) => `/api/play.m3u?${new URLSearchParams({ host, href, title: title || D.baseName(href) })}`;
  D.watchHash = (title, cands, key) => {
    const p = new URLSearchParams();
    p.set('t', title);
    if (key) p.set('k', key);
    cands.forEach((c) => p.append('v', `${c.host}|${c.href}`));
    return '#/watch?' + p.toString();
  };
})();
