/* Full-screen video player with YouTube-style controls and automatic server fallback.
   Video bytes come straight from the original server; only subtitles go through /api/subtitle. */
(() => {
  'use strict';
  const D = window.CHOBI;
  const { $, esc, icon, store } = D;
  const root = $('#player');
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const P = (D.player = { open, close, isOpen: () => !root.hidden });

  let v, st = null, hideTm, stallTm, saveTm, audioTm;

  function buildDom() {
    root.innerHTML = `
      <div class="pl-stage">
        <video playsinline preload="auto"></video>
        <div class="pl-center" aria-hidden="true"><span class="pl-bigbtn">${icon('play')}</span></div>
        <div class="pl-mid">
          <button type="button" class="pl-btn" data-a="rew" aria-label="Back 10 seconds">${icon('rew')}</button>
          <button type="button" class="pl-btn pl-midplay" data-a="toggle" aria-label="Play or pause">${icon('play')}</button>
          <button type="button" class="pl-btn" data-a="fwd" aria-label="Forward 10 seconds">${icon('fwd')}</button>
        </div>
        <div class="pl-flash" aria-hidden="true"></div>
        <div class="pl-bufinfo" hidden></div>
        <div class="pl-msg" hidden></div>
        <div class="pl-top">
          <button type="button" class="pl-btn" data-a="close" title="Back (Esc)" aria-label="Back">${icon('back')}</button>
          <div class="pl-title"><div class="pl-name"></div><div class="pl-src"></div></div>
        </div>
        <div class="pl-bottom">
          <div class="pl-seek" role="slider" aria-label="Seek" tabindex="0">
            <div class="pl-rail"><div class="pl-buf"></div><div class="pl-played"></div><div class="pl-hover"></div></div>
            <div class="pl-knob"></div><div class="pl-thumb"><img alt=""></div><div class="pl-tip"></div>
          </div>
          <div class="pl-row">
            <button type="button" class="pl-btn" data-a="toggle" aria-label="Play (k)" title="Play (k)">${icon('play')}</button>
            <button type="button" class="pl-btn" data-a="rew" aria-label="Back 10 seconds (j)" title="Back 10 s (j)">${icon('rew')}</button>
            <button type="button" class="pl-btn" data-a="fwd" aria-label="Forward 10 seconds (l)" title="Forward 10 s (l)">${icon('fwd')}</button>
            <div class="pl-vol">
              <button type="button" class="pl-btn" data-a="mute" aria-label="Mute (m)" title="Mute (m)">${icon('vol')}</button>
              <input type="range" class="pl-volr" min="0" max="1" step="0.05" aria-label="Volume">
            </div>
            <div class="pl-time"><span class="pl-cur">0:00</span> / <span class="pl-dur">0:00</span></div>
            <div class="pl-spacer"></div>
            <button type="button" class="pl-btn" data-a="cc" aria-label="Subtitles (c)" title="Subtitles (c)">${icon('cc')}</button>
            <button type="button" class="pl-btn" data-a="menu" aria-label="Settings" title="Speed, source and subtitles">${icon('gear')}</button>
            <button type="button" class="pl-btn" data-a="pip" aria-label="Picture in picture" title="Picture in picture">${icon('pip')}</button>
            <button type="button" class="pl-btn" data-a="full" aria-label="Full screen (f)" title="Full screen (f)">${icon('full')}</button>
          </div>
        </div>
        <div class="pl-menu" hidden></div>
        <div class="pl-subs" hidden role="dialog" aria-label="Subtitles"></div>
        <input type="file" class="pl-subfile" accept=".srt,.vtt,text/vtt" hidden>
      </div>`;
    v = $('video', root);
    root.classList.toggle('lucid', !!store.get('lucid', false));
    v.volume = store.get('vol', 1);
    v.muted = store.get('muted', false);
    $('.pl-volr', root).value = v.muted ? 0 : v.volume;

    v.addEventListener('play', syncPlay);
    v.addEventListener('pause', syncPlay);
    v.addEventListener('timeupdate', syncTime);
    v.addEventListener('progress', syncBuf);
    v.addEventListener('durationchange', syncTime);
    v.addEventListener('volumechange', syncVol);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', () => { if (!buf) root.classList.remove('buffering'); clearTimeout(stallTm); checkAudio(); autoSubs(); });
    v.addEventListener('canplay', () => { if (!buf) root.classList.remove('buffering'); });
    v.addEventListener('loadeddata', onLoaded);
    v.addEventListener('load', (e) => { // a subtitle track finished loading: restore its saved sync, fit the clock
      if (e.target.tagName !== 'TRACK' || !st) return;
      const t = e.target.track;
      const saved = store.get(syncKey(t), null);
      if (saved) { t._a = saved.a; t._b = saved.b; }
      layoutCues(t);
    }, true);
    v.addEventListener('timeupdate', () => { // keep the "tap the line you heard" list moving while the panel is open
      if (!st || $('.pl-subs', root).hidden || Date.now() - (st.linesAt || 0) < 900) return;
      st.linesAt = Date.now();
      const box = $('#pslines', root);
      if (box) box.innerHTML = linesHtml();
    });
    v.addEventListener('error', onError);
    v.addEventListener('ended', () => { showUi(true); upNext(); });
    v.addEventListener('pause', () => saveProgress());
    v.addEventListener('click', () => { if (lastPointer !== 'touch') toggle(); });
    v.addEventListener('dblclick', () => { if (lastPointer !== 'touch') fullscreen(); });

    root.addEventListener('click', onClick);
    setupTouch();
    root.addEventListener('mousemove', showUi);
    root.addEventListener('touchstart', showUi, { passive: true });
    $('.pl-volr', root).addEventListener('input', (e) => { v.volume = +e.target.value; v.muted = v.volume === 0; });
    setupSeek();
    root.addEventListener('submit', (e) => {
      if (!e.target.matches('[data-subsform]')) return;
      e.preventDefault();
      const f = e.target;
      st.subs.title = f.q.value.trim();
      if (f.y) st.subs.year = f.y.value.trim();
      if (f.se) { const m = /S?(\d+)\D*E?(\d+)/i.exec(f.se.value); if (m) { st.subs.season = +m[1]; st.subs.episode = +m[2]; } }
      searchSubs();
    });
    $('.pl-subfile', root).addEventListener('change', (e) => { if (e.target.files[0]) addSubFile(e.target.files[0]); e.target.value = ''; });
    const stage = $('.pl-stage', root);
    stage.addEventListener('dragover', (e) => { e.preventDefault(); });
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (f && /\.(srt|vtt)$/i.test(f.name)) addSubFile(f); else if (f) D.toast('Drop a .srt or .vtt subtitle file');
    });
    document.addEventListener('fullscreenchange', () => {
      $('[data-a="full"]', root).innerHTML = icon(document.fullscreenElement ? 'unfull' : 'full');
    });
  }

  /* ------------------------------------------------------------- open */
  async function open(title, cands, key) {
    if (!v) buildDom();
    if (st) { saveProgress(); clearInterval(st.nextTm); }
    stopBuffer();
    root.hidden = false;
    if (coarse.matches && !document.fullscreenElement) fullscreen(true);
    document.body.classList.add('noscroll');
    const epi = D.episodeInfo(cands[0].href);
    if (epi && /\.[a-z0-9]{2,4}$/i.test(title)) title = `${epi.show} · ${epi.ep}`;
    st = { title, key, cands: [], i: -1, failed: [], subOn: store.get('subs', false), resumed: false };
    $('.pl-name', root).textContent = title;
    $('.pl-src', root).textContent = 'Finding a server that responds…';
    message(`<span class="spinner lg"></span><div>Finding a working copy…</div>`);
    root.classList.add('buffering');
    showUi();
    const p = new URLSearchParams();
    cands.forEach((c) => p.append('v', `${c.host}|${c.href}`));
    try {
      const r = await D.api('resolve', p);
      if (!st) return;
      st.cands = r.candidates.filter((c) => c.url);
      st.failed = r.candidates.filter((c) => !c.url);
      let start = st.cands.findIndex((c) => c.ok);
      if (start < 0) {
        // Nothing answered the quick check; still try them in order.
        start = 0;
      }
      if (!st.cands.length) return failAll('None of the servers holding this movie answered.');
      st.cands.slice(0, start).forEach((c) => { c.skip = c.error || 'did not answer'; });
      tryIndex(start);
    } catch (e) {
      failAll(e.message);
    }
  }

  function tryIndex(i) {
    clearTimeout(stallTm); clearTimeout(audioTm);
    if (!st) return;
    st.remux = null;
    st.probe = null;
    applyCueOffset(0);
    while (i < st.cands.length && st.cands[i].skip) i++;
    if (i >= st.cands.length) return failAll();
    st.i = i;
    const c = st.cands[i];
    message('');
    root.classList.add('buffering');
    $('.pl-src', root).textContent = srcLabel(c) + (i > 0 ? ` · copy ${i + 1} of ${st.cands.length}` : '');
    // Reset tracks (your own subtitle files are kept)
    v.querySelectorAll('track').forEach((t) => { if (!t.src.startsWith('blob:')) t.remove(); });
    (c.subs || []).forEach((href, k) => {
      const t = document.createElement('track');
      t.kind = 'subtitles';
      t.label = D.baseName(href).replace(/\.(srt|vtt)$/i, '');
      t.srclang = /bangla|bengali|\bbn\b/i.test(href) ? 'bn' : 'en';
      t.src = `/api/subtitle?${new URLSearchParams({ host: c.host, href })}`;
      if (k === 0 && st.subOn) t.default = true;
      v.appendChild(t);
    });
    // Smooth playback: read through Chobi's read-ahead cache (falls back to the server if that fails).
    st.streaming = store.get('readAhead', true) && !c.noStream;
    v.src = st.streaming ? `/api/stream?${new URLSearchParams({ host: c.host, href: c.file })}` : c.url;
    watchCache();
    v.load();
    v.play().catch(() => { /* autoplay may be blocked; user can press play */ });
    syncCc();
    fetchProbe(c);
    // A server that accepts the connection but sends nothing: move on.
    stallTm = setTimeout(() => { if (v.readyState < 2) next('stopped responding'); }, 20000);
  }

  function srcLabel(c) {
    const q = (/\b(2160p|1080p|720p|480p)\b/i.exec(D.dec(c.file || '')) || [])[1];
    return [q, c.source, D.hostLabel(c.host), D.fmtSize(c.size), c.bps ? `${(c.bps / 1e6).toFixed(c.bps < 1e7 ? 1 : 0)} Mbps` : ''].filter(Boolean).join(' · ');
  }

  function onLoaded() {
    clearTimeout(stallTm);
    root.classList.remove('buffering');
    if (v.videoWidth === 0 && v.videoHeight === 0 && DUR() > 60) {
      // Audio played but the browser can't decode the picture (often HEVC/x265).
      return next("the browser can't decode this video format");
    }
    const src = st.cands[st.i].url; // the server's URL identifies the file, whichever way it is read
    const h = D.history.find((x) => x.url === src);
    const saved = h ? (D.isDone(h) ? 0 : h.pos) : store.get('pos:' + src, 0);
    if (!st.resumed && saved > 60 && DUR() && !D.isDone({ pos: saved, dur: DUR() })) {
      st.resumed = true;
      if (!st.remux) v.currentTime = saved;
      else if (st.remux.offset < 1) remuxLoad(saved);
      D.toast(`Resumed at ${D.fmtTime(saved)}. Press 0 to start over.`, 3500);
    }
    clearInterval(saveTm);
    saveTm = setInterval(() => { if (!v.paused && T() > 30) saveProgress(); }, 20000);
    const c = st.cands[st.i];
    if (c.bps && needBps() && c.bps < needBps() * 1.3 && smallerCopy()) {
      message(`<div class="pl-note">This server is slow right now, so the video may pause to buffer.${speedHtml(true)}
        <button type="button" class="btn sm ghost" data-a="dismiss">Keep this copy</button></div>`, true);
    }
  }

  /* Continue watching: remember the file, position and (for episodes) the show. */
  function saveProgress(extra) {
    if (!st || st.i < 0 || !v.currentSrc || !isFinite(DUR()) || T() < 20) return;
    const c = st.cands[st.i];
    const ep = D.episodeInfo(c.file || '');
    store.set('pos:' + c.url, Math.floor(T()));
    const pos = Math.floor(T()), dur = Math.floor(DUR());
    D.saveHistory({
      id: c.url, url: c.url, host: c.host, file: c.file, key: st.key || '',
      title: ep ? ep.show : st.title, show: ep ? ep.show : '', ep: ep ? ep.ep : '',
      poster: { host: c.host, href: D.posterFolder(c.file) },
      pos, dur, done: D.isDone({ pos, dur }), ...(extra || {}),
    }, true);
  }

  /* When an episode ends, offer the next file in the same folder. */
  async function upNext() {
    const c = st && st.cands[st.i];
    if (!c || !D.episodeInfo(c.file)) return saveProgress({ done: true });
    let nxt = null;
    try {
      const folder = c.file.replace(/[^/]+$/, '');
      const L = await D.api('list', { host: c.host, href: folder });
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
      const vids = L.items.filter((it) => D.typeOf(it.href) === 'video').sort((a, b) => coll.compare(a.href, b.href));
      const i = vids.findIndex((x) => x.href === c.file);
      if (i >= 0 && vids[i + 1]) nxt = vids[i + 1].href;
    } catch (e) { /* ignore */ }
    const info = nxt && D.episodeInfo(nxt);
    saveProgress({ done: true, ...(nxt ? { next: { host: c.host, file: nxt, ep: info ? info.ep : D.baseName(nxt) } } : {}) });
    if (!nxt || !st) return;
    // Netflix-style: the next episode starts by itself after 10 seconds unless cancelled.
    const href = D.watchHash(info ? `${info.show} · ${info.ep}` : st.title, [{ host: c.host, href: nxt }]);
    let n = 10;
    const draw = () => message(`<div class="pl-note">Up next: <b>${esc(info ? info.ep : D.baseName(nxt))}</b> in ${n} s
      <a class="btn sm" href="${esc(href)}" data-replace>${icon('play')}Play now</a>
      <button type="button" class="btn sm ghost" data-a="cancelnext">Cancel</button></div>`, true);
    draw();
    st.nextTm = setInterval(() => {
      if (!st) return;
      n -= 1;
      if (n > 0) return draw();
      clearInterval(st.nextTm);
      location.replace(href);
    }, 1000);
  }

  function onError() {
    if (!st || !v.getAttribute('src')) return;
    const c = st.cands[st.i];
    if (st.remux) {
      // ffmpeg couldn't do it (not installed, or the server refused): back to the original sound.
      const at = T();
      st.noRemux = true;
      st.remux = null;
      applyCueOffset(0);
      D.toast("Couldn't switch the sound here; playing the original", 3500);
      v.src = st.streaming ? `/api/stream?${new URLSearchParams({ host: c.host, href: c.file })}` : c.url;
      if (at > 5) v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true });
      v.play().catch(() => {});
      return;
    }
    if (st.streaming && !c.noStream) {
      // The read-ahead cache couldn't serve this copy: play it straight from the server instead.
      c.noStream = true;
      return reload(st.i, 'Playing directly from the server');
    }
    const code = v.error ? v.error.code : 0;
    const why = code === 4 || code === 3 ? "the browser can't play this file's format" : code === 2 ? 'the connection failed' : 'it could not be played';
    next(why);
  }

  function next(why) {
    if (!st) return;
    const c = st.cands[st.i];
    if (c) c.skip = why;
    // Next untried copy after this one, wrapping around to earlier copies.
    const n = st.cands.length;
    let j = -1;
    for (let k = 1; k < n; k++) { const x = (st.i + k) % n; if (!st.cands[x].skip) { j = x; break; } }
    if (j < 0) return failAll();
    D.toast(`Copy ${st.i + 1}: ${why}. Trying copy ${j + 1}…`, 3000);
    tryIndex(j);
  }

  function failAll(msg) {
    clearTimeout(stallTm);
    if (v) v.pause();
    root.classList.remove('buffering');
    if (!st) return;
    const any = st.cands[0];
    const reasons = st.cands.map((c, i) => `<li>Copy ${i + 1} (${esc(D.hostLabel(c.host))}): ${esc(c.skip || 'not tried')}</li>`).join('')
      + st.failed.map((c) => `<li>${esc(D.hostLabel(c.host))}: ${esc(c.error || 'unavailable')}</li>`).join('');
    const formatIssue = st.cands.some((c) => /format|decode/.test(c.skip || ''));
    message(`<div class="pl-fail">
      <h3>${formatIssue ? 'This file needs a different player' : 'Could not play this movie'}</h3>
      <p>${esc(msg || (formatIssue ? 'Browsers can’t play some formats used on these servers (usually HEVC/x265 video or AC3/DTS audio). VLC plays all of them.' : 'Every copy failed. The servers may be busy or offline right now.'))}</p>
      ${any ? `<div class="pl-fail-acts">
        <a class="btn primary" href="${esc(D.m3uUrl(any.host, any.file, st.title))}">${icon('vlc')}Open in VLC</a>
        <a class="btn" href="${esc(any.url)}" download>${icon('download')}Download</a>
        <button type="button" class="btn ghost" data-copy="${esc(any.url)}">${icon('link')}Copy link</button>
      </div>` : ''}
      ${reasons ? `<details><summary>What happened</summary><ul>${reasons}</ul></details>` : ''}
    </div>`);
    showUi(true);
  }

  // Chrome exposes decoded audio bytes; zero after a few seconds means silent playback (AC3/DTS/EAC3).
  function checkAudio() {
    clearTimeout(audioTm);
    audioTm = setTimeout(() => {
      if (!st || v.paused || v.muted || st.remux || (st.probe && st.probe.available)) return; // audio mode fixes it
      if (typeof v.webkitAudioDecodedByteCount === 'number' && v.webkitAudioDecodedByteCount === 0 && v.currentTime > 3) {
        const c = st.cands[st.i];
        message(`<div class="pl-note">No sound? This file's audio format (often AC3/DTS) doesn't play in browsers.
          <a class="btn sm" href="${esc(D.m3uUrl(c.host, c.file, st.title))}">${icon('vlc')}Open in VLC</a>
          ${st.cands.slice(st.i + 1).some((x) => !x.skip) ? '<button type="button" class="btn sm ghost" data-a="nextcopy">Try another copy</button>' : ''}
          <button type="button" class="btn sm ghost" data-a="dismiss">Dismiss</button></div>`, true);
      }
    }, 4000);
  }

  function message(html, corner) {
    const m = $('.pl-msg', root);
    m.hidden = !html;
    m.className = 'pl-msg' + (corner ? ' corner' : '');
    m.innerHTML = html || '';
  }

  /* ------------------------------------------------------------ close */
  function close() {
    if (!v) return;
    if (!v.ended) saveProgress();
    if (st) clearInterval(st.nextTm);
    clearInterval(cacheTm);
    stopBuffer();
    clearTimeout(stallTm); clearTimeout(audioTm); clearInterval(saveTm); clearTimeout(hideTm);
    st = null;
    v.pause();
    v.removeAttribute('src');
    v.querySelectorAll('track').forEach((t) => { if (t.src.startsWith('blob:')) URL.revokeObjectURL(t.src); t.remove(); });
    v.load(); // stops the download
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch (e) { /* ignore */ }
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    root.hidden = true;
    $('.pl-menu', root).hidden = true;
    $('.pl-subs', root).hidden = true;
    document.body.classList.remove('noscroll');
  }

  /* --------------------------------------------------------- controls */
  function toggle() {
    if (!v.getAttribute('src')) return;
    if (buf) { const resume = buf.resume; stopBuffer(); root.classList.remove('buffering'); if (resume) { v.play().catch(() => {}); flash('play'); return; } }
    if (v.paused) v.play().catch(() => {}); else v.pause();
    flash(v.paused ? 'pause' : 'play');
  }

  /* ---------------- Smart buffering ----------------
     Chrome resumes a stalled video the moment a few frames arrive, so a slow server makes playback
     stutter (play 1 s, stall, play 1 s…). After a stall we keep it paused until the browser says it
     can play on (readyState 4) AND a short cushion has built up, longer after each stall. The server
     measures its real speed when picking a copy; if it can't keep up with the file, we offer a smaller
     copy. (Chrome only reports ~3 s of buffered video for these files, so we don't count seconds.) */
  let buf = null;
  function needBps() { const c = st && st.cands[st.i]; const d = DUR(); return c && c.size && d && isFinite(d) ? (c.size * 8) / d : 0; }
  function smallerCopy() {
    const c = st.cands[st.i];
    return st.cands.map((x, i) => [x, i]).filter(([x, i]) => i !== st.i && !x.skip && x.size && c.size && x.size < c.size * 0.8)
      .sort((p, q) => p[0].size - q[0].size)[0];
  }
  function speedHtml(offerSwitch) {
    const c = st.cands[st.i], need = needBps(), have = c.bps;
    if (!have) return '';
    const slow = need && have < need * 1.3;
    const smaller = offerSwitch && slow && smallerCopy();
    return `<div class="pl-bufrate${slow ? ' slow' : ''}">Server speed ${(have / 1e6).toFixed(1)} Mbps${need ? ` · this file needs ${(need / 1e6).toFixed(1)}` : ''}</div>
      ${smaller ? `<button type="button" class="btn sm" data-copyi="${smaller[1]}">Switch to smaller copy · ${esc(D.fmtSize(smaller[0].size))}</button>` : ''}`;
  }
  function onWaiting() {
    root.classList.add('buffering');
    if (!st || buf || v.seeking || st.i < 0 || v.currentTime < 1) return; // start-up and seeks: the browser handles those
    st.stalls = (st.stalls || 0) + 1;
    startBuffer(Math.min(12000, 2000 * st.stalls));
  }
  function startBuffer(minWait) {
    stopBuffer();
    if (!st) return;
    buf = { minWait, t0: Date.now(), resume: !v.paused };
    root.classList.add('buffering');
    if (!v.paused) v.pause();
    buf.timer = setInterval(tickBuffer, 400);
    tickBuffer();
  }
  function stopBuffer() {
    if (buf) clearInterval(buf.timer);
    buf = null;
    const el = v && $('.pl-bufinfo', root);
    if (el) el.hidden = true;
  }
  function tickBuffer() {
    if (!buf || !st) return stopBuffer();
    const waited = Date.now() - buf.t0;
    if ((v.readyState >= 4 && waited >= buf.minWait) || (v.readyState >= 3 && waited >= buf.minWait + 8000) || waited > 30000) {
      const resume = buf.resume;
      stopBuffer();
      root.classList.remove('buffering');
      if (resume) v.play().catch(() => { /* autoplay blocked: the user presses play */ });
      return;
    }
    const el = $('.pl-bufinfo', root);
    el.hidden = waited < 600;
    el.innerHTML = `<div>Buffering · building a cushion${st.stalls > 1 ? ` (pause ${st.stalls})` : ''}</div>${speedHtml(true)}${st.streaming && st.cache ? `<div class="pl-bufrate">Downloaded ahead: ${esc(D.fmtSize(st.cache.ahead))}</div>` : ''}`;
  }
  function seekBy(s) { if (!isFinite(DUR())) return; seekTo(T() + s); flashText((s > 0 ? '+' : '−') + Math.abs(s) + ' s'); showUi(); }

  /* ---------------- Movie time ----------------
     In audio mode ffmpeg starts a new stream at every seek, so the <video> clock starts from 0 there.
     T()/DUR()/seekTo() always speak in movie time; use them instead of v.currentTime/v.duration. */
  function T() { return st && st.remux ? st.remux.offset + (v.currentTime || 0) : v.currentTime || 0; }
  function DUR() { return st && st.remux ? st.remux.duration : v.duration; }
  function seekTo(t) {
    const d = DUR();
    if (!isFinite(d)) return;
    t = Math.max(0, Math.min(d - 0.5, t));
    if (st && st.remux) {
      // Already buffered just ahead? Jump inside the current stream; otherwise restart ffmpeg there.
      const rel = t - st.remux.offset;
      for (let k = 0; k < v.buffered.length; k++) if (rel >= v.buffered.start(k) && rel <= v.buffered.end(k)) { v.currentTime = rel; return; }
      clearTimeout(st.seekTm);
      st.seekTm = setTimeout(() => remuxLoad(t), 150);
      return;
    }
    v.currentTime = t;
  }

  /* ---------------- Audio mode (ffmpeg on this PC) ----------------
     Browsers play only the first audio track and can't play AC3/DTS. /api/probe lists the tracks;
     /api/remux streams the same video (untouched) with the chosen track as AAC. */
  const LANGS = { hin: 'Hindi', eng: 'English', tam: 'Tamil', tel: 'Telugu', ben: 'Bangla', bn: 'Bangla', mal: 'Malayalam', kan: 'Kannada', mar: 'Marathi',
    kor: 'Korean', jpn: 'Japanese', chi: 'Chinese', zho: 'Chinese', spa: 'Spanish', fre: 'French', fra: 'French', ger: 'German', deu: 'German',
    ita: 'Italian', rus: 'Russian', tur: 'Turkish', ara: 'Arabic', urd: 'Urdu', pan: 'Punjabi', guj: 'Gujarati', tha: 'Thai', ind: 'Indonesian', und: 'Unknown' };
  const probes = new Map();
  async function fetchProbe(c) {
    let p = probes.get(c.url);
    if (!p) {
      try { p = await D.api('probe', { host: c.host, href: c.file }); } catch (e) { return; }
      probes.set(c.url, p);
    }
    if (!st || st.cands[st.i] !== c) return;
    st.probe = p;
    if (!p.available || !p.audio || !p.audio.length || st.noRemux) return;
    // Pick the language you chose last time if this file has it; switch when the browser can't play the first track.
    const pref = store.get('audioLang', '');
    const pi = pref ? p.audio.findIndex((a) => a.lang === pref) : -1;
    const want = pi >= 0 ? pi : 0;
    if (want !== 0 || !p.audio[0].ok) {
      D.toast(want !== 0 ? `Playing ${trackName(p.audio[want])} audio` : 'Converting the sound so the browser can play it', 2500);
      remuxLoad(T() > 1 ? T() : 0, want);
    }
  }
  function trackName(a) {
    const lang = LANGS[a.lang] || (a.lang ? a.lang.toUpperCase() : 'Track ' + (a.i + 1));
    const title = (a.title || '').trim();
    const useful = title && title.length < 30 && !/hdhub|www\.|\.(com|org|net)/i.test(title) && !title.toLowerCase().includes(lang.toLowerCase());
    return lang + (useful ? ` (${title})` : '');
  }
  function remuxLoad(t, audio) {
    if (!st) return;
    const c = st.cands[st.i];
    const a = audio != null ? audio : st.remux ? st.remux.audio : 0;
    t = Math.max(0, t || 0);
    st.remux = { offset: t, audio: a, duration: (st.probe && st.probe.duration) || DUR() };
    const tok = (st.remuxTok = (st.remuxTok || 0) + 1);
    applyCueOffset(t);
    stopBuffer();
    root.classList.add('buffering');
    v.src = `/api/remux?${new URLSearchParams({ host: c.host, href: c.file, audio: a, t: t.toFixed(2) })}`;
    v.play().catch(() => {});
    syncTime();
    // ffmpeg starts at the keyframe before t (0.3-8 s earlier), and the stream's clock starts ~0.08 s
    // before that frame. Ask where it really starts so the clock and subtitles line up.
    if (t > 0.5) {
      D.api('probe', { host: c.host, href: c.file, t: t.toFixed(2) }).then((p) => {
        if (!st || st.remuxTok !== tok || !st.remux || p.start == null) return;
        st.remux.offset = Math.max(0, p.start - 0.08);
        applyCueOffset(st.remux.offset);
        syncTime();
      }).catch(() => {});
    }
  }
  function chooseAudio(i) {
    const p = st.probe;
    const a = p.audio[i];
    store.set('audioLang', a.lang || '');
    const at = T();
    if (i === 0 && a.ok) {
      if (!st.remux) return;
      // Back to the file as it is (no ffmpeg).
      const c = st.cands[st.i];
      st.remux = null;
      applyCueOffset(0);
      v.src = st.streaming ? `/api/stream?${new URLSearchParams({ host: c.host, href: c.file })}` : c.url;
      if (at > 1) v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true });
      v.play().catch(() => {});
    } else {
      remuxLoad(at, i);
    }
    D.toast(`Audio: ${trackName(a)}`);
  }
  /* Subtitle cue times are movie times; in audio mode the video clock starts at the seek point. */
  function applyCueOffset(off) {
    if (!v || !st) return;
    st.cueOffset = off;
    Array.from(v.textTracks).forEach(layoutCues);
  }

  /* ---------------- Subtitle sync ----------------
     Every cue keeps its original time (_s0/_e0). Shown time = a·original + b − (audio-mode clock offset):
     b is the delay (buttons, G/H keys, one tap), a fixes a subtitle that slowly drifts (two taps far apart,
     e.g. made for a 25 fps video). The result is remembered per file and subtitle. */
  function syncKey(t) { const c = st && st.cands[st.i]; return c && t ? `subsync:${c.url}|${t.label}` : ''; }
  function layoutCues(t) {
    if (!t || !t.cues || !st) return;
    const a = t._a || 1, b = t._b || 0, off = st.cueOffset || 0;
    const pa = t._la || 1, pb = t._lb || 0, poff = t._loff || 0; // what is applied right now
    Array.from(t.cues).forEach((c) => {
      if (c._s0 == null) { c._s0 = (c.startTime + poff - pb) / pa; c._e0 = (c.endTime + poff - pb) / pa; }
      const start = Math.max(0, a * c._s0 + b - off);
      c.startTime = start;
      c.endTime = Math.max(start + 0.05, a * c._e0 + b - off);
    });
    t._la = a; t._lb = b; t._loff = off;
  }
  function saveSync(t) {
    const k = syncKey(t);
    if (!k) return;
    store.set(k, (t._a || 1) === 1 && !(t._b || 0) ? null : { a: t._a || 1, b: t._b || 0 });
  }
  function showingTrack() { return Array.from(v.textTracks).find((x) => x.mode === 'showing'); }
  function delayText(t) {
    const a = t._a || 1, now = T();
    const b = a === 1 ? t._b || 0 : now - (now - (t._b || 0)) / a; // with a speed fix, the delay right here
    return `${b > 0 ? '+' : b < 0 ? '−' : ''}${Math.abs(b).toFixed(1)} s${(t._a || 1) !== 1 ? ' · speed fixed' : ''}`;
  }
  // The lines around now (by the subtitle's own clock), so you can tap the one you just heard.
  function linesHtml() {
    const t = showingTrack();
    if (!t || !t.cues || !t.cues.length) return '<div class="ps-empty">Loading subtitle…</div>';
    if (t.cues[0]._s0 == null) layoutCues(t);
    const now = T(), a = t._a || 1, b = t._b || 0; // movie time, so audio mode's restarted clock doesn't matter
    if (!t._byTime || t._byTime.length !== t.cues.length) t._byTime = Array.from(t.cues).sort((x, y) => x._s0 - y._s0); // the browser re-sorts by shown time
    const all = t._byTime;
    let k = all.findIndex((c) => a * c._e0 + b >= now);
    if (k < 0) k = all.length;
    return all.slice(Math.max(0, k - 3), k + 4).map((c) => {
      const txt = c.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const at = a * c._s0 + b;
      const d = Math.round(at - now);
      const active = at <= now && a * c._e0 + b >= now;
      return `<button type="button" class="ps-line${active ? ' on' : ''}" data-heard="${c._s0}"><i>${d > 0 ? '+' : ''}${d} s</i>${esc(txt)}</button>`;
    }).join('');
  }
  // "I just heard this line": move the subtitle so that line starts now. Two taps far apart also fix the speed.
  function heardLine(s0) {
    const t = showingTrack();
    if (!t) return;
    const m = T() - 0.3; // people tap a moment after the line starts
    const pts = (t._pts || []).filter((p) => Math.abs(p.s - s0) > 30);
    pts.push({ s: s0, m });
    t._pts = pts.slice(-3);
    let a = t._a || 1, b;
    const sorted = t._pts.slice().sort((x, y) => x.s - y.s);
    const p = sorted[0], q = sorted[sorted.length - 1];
    if (q.s - p.s >= 60) { // the two taps furthest apart give the speed
      const na = (q.m - p.m) / (q.s - p.s);
      if (na > 0.85 && na < 1.15) { a = na; b = p.m - a * p.s; }
    }
    if (b == null) b = m - a * s0;
    t._a = Math.round(a * 100000) / 100000;
    t._b = Math.round(b * 100) / 100;
    layoutCues(t);
    saveSync(t);
    D.toast(t._a !== 1 ? `Synced, and the speed is fixed (${delayText(t)})` : `Synced to that line (${delayText(t)})`, 3000);
    renderSubs();
  }
  function resetSync() {
    const t = showingTrack();
    if (!t) return;
    t._a = 1; t._b = 0; t._pts = [];
    layoutCues(t);
    saveSync(t);
    D.toast('Subtitle timing reset');
    renderSubs();
  }
  function fullscreen(quiet) {
    const el = $('.pl-stage', root);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch (e) { /* ignore */ }
      return;
    }
    (el.requestFullscreen ? el.requestFullscreen({ navigationUI: 'hide' }) : Promise.reject())
      .then(() => { if (coarse.matches && screen.orientation && screen.orientation.lock) return screen.orientation.lock('landscape'); })
      .catch(() => { if (!quiet && !document.fullscreenElement) D.toast('Full screen is not available here'); });
  }

  /* ---------------- Touch (phones/tablets) ----------------
     Like the Netflix/YouTube apps: a tap shows or hides the controls (it doesn't pause),
     a double tap on the left/right half jumps back/forward 10 s (keep tapping to add more),
     and the big centre buttons play/pause and skip. */
  const coarse = matchMedia('(pointer: coarse)');
  let lastPointer = 'mouse';
  function setupTouch() {
    const stage = $('.pl-stage', root);
    let tapTm = null, lastTap = 0, lastX = 0, streak = 0;
    stage.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; }, { passive: true });
    stage.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || !st) return;
      if (e.target.closest('.pl-top, .pl-bottom, .pl-mid button, .pl-menu, .pl-subs, .pl-msg button, .pl-msg a, .pl-bufinfo button')) return;
      const now = Date.now(), x = e.clientX, half = stage.clientWidth / 2;
      if (now - lastTap < 320 && (x < half) === (lastX < half)) {
        clearTimeout(tapTm); tapTm = null;
        streak = now - lastTap < 320 ? streak + 1 : 1;
        const dir = x < half ? -1 : 1;
        if (isFinite(DUR())) seekTo(T() + dir * 10);
        flashSide(dir, streak * 10);
        lastTap = now; lastX = x;
        return;
      }
      streak = 0; lastTap = now; lastX = x;
      clearTimeout(tapTm);
      tapTm = setTimeout(() => {
        tapTm = null;
        if (root.classList.contains('ui') && !v.paused) { root.classList.remove('ui'); clearTimeout(hideTm); } else showUi();
      }, 260);
    });
  }
  function flashSide(dir, secs) {
    const f = $('.pl-flash', root);
    f.className = 'pl-flash ' + (dir < 0 ? 'l' : 'r');
    f.innerHTML = `<b>${dir < 0 ? '−' : '+'}${secs} s</b>`;
    void f.offsetWidth;
    f.classList.add('go');
  }
  async function pip() {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch (e) { D.toast('Picture in picture is not available'); }
  }
  function setSubs(idx) {
    const tracks = Array.from(v.textTracks);
    tracks.forEach((t, i) => (t.mode = i === idx ? 'showing' : 'disabled'));
    st.subOn = idx >= 0; store.set('subs', st.subOn);
    syncCc();
  }
  function toggleCc() {
    const tracks = Array.from(v.textTracks);
    if (!tracks.length) return openSubs();
    const on = tracks.findIndex((t) => t.mode === 'showing');
    setSubs(on >= 0 ? -1 : 0);
    D.toast(on >= 0 ? 'Subtitles off' : `Subtitles: ${tracks[0].label}`);
  }
  function syncCc() {
    const b = $('[data-a="cc"]', root);
    const has = v.querySelectorAll('track').length > 0;
    b.classList.toggle('dim', !has && !v.textTracks.length);
    b.classList.toggle('on', has && st && st.subOn);
  }
  function setLucid(on) {
    store.set('lucid', on);
    root.classList.toggle('lucid', on);
    D.toast(on ? 'Lucid mode on: sharper picture' : 'Lucid mode off');
  }
  function flash(name) {
    const f = $('.pl-flash', root);
    f.className = 'pl-flash';
    f.innerHTML = icon(name); void f.offsetWidth; f.classList.add('go');
  }
  function flashText(t) {
    const f = $('.pl-flash', root);
    f.className = 'pl-flash';
    f.innerHTML = `<b>${esc(t)}</b>`; void f.offsetWidth; f.classList.add('go');
  }

  function showUi(sticky) {
    root.classList.add('ui');
    clearTimeout(hideTm);
    if (sticky === true) return;
    hideTm = setTimeout(() => { if (v && !v.paused && $('.pl-menu', root).hidden && $('.pl-subs', root).hidden && !root.querySelector('.pl-bottom:hover, .pl-seek.drag')) root.classList.remove('ui'); }, 2600); // not while the pointer rests on the controls (seek preview)
  }

  function syncPlay() {
    const paused = v.paused;
    root.querySelectorAll('[data-a="toggle"]').forEach((b) => { b.innerHTML = icon(paused ? 'play' : 'pause'); });
    root.classList.toggle('paused', paused);
    if (paused) showUi(true); else showUi();
  }
  function syncTime() {
    const d = DUR() || 0;
    if (st && st.dragTo != null) return; // the user is dragging the seek bar (audio mode)
    $('.pl-cur', root).textContent = D.fmtTime(T());
    $('.pl-dur', root).textContent = D.fmtTime(d);
    const pct = d ? (T() / d) * 100 : 0;
    $('.pl-played', root).style.width = pct + '%';
    $('.pl-knob', root).style.left = pct + '%';
    $('.pl-seek', root).setAttribute('aria-valuenow', Math.floor(T()));
  }
  /* Reload a copy and continue at the same moment (copy switch, smooth playback on/off, fallback). */
  function reload(i, note) {
    const pos = T();
    tryIndex(i);
    if (pos > 5) {
      st.resumed = true;
      v.addEventListener('loadedmetadata', () => { if (st.remux) remuxLoad(pos); else v.currentTime = pos; }, { once: true });
    }
    if (note) D.toast(note, 2500);
  }

  /* While smooth playback is on, the grey bar shows what Chobi has downloaded ahead. */
  let cacheTm;
  function watchCache() {
    clearInterval(cacheTm);
    if (!st || !st.streaming) return;
    const c = st.cands[st.i];
    const q = new URLSearchParams({ host: c.host, href: c.file });
    cacheTm = setInterval(async () => {
      if (!st || !st.streaming || root.hidden) return clearInterval(cacheTm);
      try {
        const info = await D.api('stream/info', q);
        if (!st || st.remux || !info.size || !v.duration) return;
        st.cache = info;
        const at = (v.currentTime / v.duration) * info.size;
        const run = info.ranges.find(([a, b]) => a <= at + CHUNK_SLACK && b > at);
        $('.pl-buf', root).style.width = ((run ? run[1] : at) / info.size) * 100 + '%';
      } catch (e) { /* ignore */ }
    }, 3000);
  }
  const CHUNK_SLACK = 512 * 1024;

  function syncBuf() {
    if (st && st.streaming && st.cache && !st.remux) return; // the read-ahead cache draws this bar
    const d = DUR();
    if (!d || !isFinite(d) || !v.buffered.length) return;
    let end = 0;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 1) end = Math.max(end, v.buffered.end(i));
    if (st && st.remux) end += st.remux.offset;
    $('.pl-buf', root).style.width = (end / d) * 100 + '%';
  }
  function syncVol() {
    $('[data-a="mute"]', root).innerHTML = icon(v.muted || v.volume === 0 ? 'mute' : 'vol');
    $('.pl-volr', root).value = v.muted ? 0 : v.volume;
    store.set('vol', v.volume); store.set('muted', v.muted);
  }

  function setupSeek() {
    const bar = $('.pl-seek', root);
    const tip = $('.pl-tip', root);
    const pos = (e) => {
      const r = bar.getBoundingClientRect();
      const x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
      return Math.max(0, Math.min(1, x / r.width));
    };
    let drag = false;
    const move = (e) => {
      const p = pos(e);
      $('.pl-hover', root).style.width = p * 100 + '%';
      tip.textContent = D.fmtTime(p * (DUR() || 0));
      tip.style.left = p * 100 + '%';
      thumbAt(p, bar);
      if (drag && isFinite(DUR())) {
        if (st && st.remux) { // audio mode: move the bar now, restart the stream when the finger/mouse lets go
          st.dragTo = p * DUR();
          $('.pl-played', root).style.width = p * 100 + '%';
          $('.pl-knob', root).style.left = p * 100 + '%';
          $('.pl-cur', root).textContent = D.fmtTime(st.dragTo);
        } else { v.currentTime = p * DUR(); syncTime(); }
      }
    };
    bar.addEventListener('mousemove', move);
    bar.addEventListener('mousedown', (e) => { drag = true; bar.classList.add('drag'); move(e); });
    bar.addEventListener('touchstart', (e) => { drag = true; bar.classList.add('drag'); move(e); }, { passive: true });
    window.addEventListener('mousemove', (e) => { if (drag) move(e); });
    window.addEventListener('touchmove', (e) => { if (drag) move(e); }, { passive: true });
    const endDrag = () => {
      if (drag && st && st.dragTo != null) { const t = st.dragTo; st.dragTo = null; seekTo(t); }
      drag = false;
      bar.classList.remove('drag');
    };
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('touchend', endDrag);
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { seekBy(5); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'ArrowLeft') { seekBy(-5); e.preventDefault(); e.stopPropagation(); }
    });
  }

  /* Seek-bar preview: a small picture of the frame under the mouse/finger (/api/frame, needs ffmpeg on the server).
     Light on the network: one request at a time, only after the pointer rests for a moment, 10 s steps (the
     server returns the keyframe at or before that time anyway), none while the video is buffering. */
  const thumb = { want: '', busy: false, tm: 0, shown: '', file: '' };
  function thumbAt(p, bar) {
    const box = $('.pl-thumb', root);
    const c = st && st.cands[st.i];
    const dur = DUR();
    if (!c || !c.file || !st.probe || !st.probe.available || !isFinite(dur) || !dur) return;
    if (thumb.file !== c.url) { thumb.file = c.url; thumb.shown = ''; box.classList.remove('on'); }
    const w = box.offsetWidth || 200, bw = bar.clientWidth;
    box.style.left = Math.max(w / 2, Math.min(bw - w / 2, p * bw)) + 'px';
    const step = dur > 600 ? 10 : 2;
    const t = Math.floor((p * dur) / step) * step;
    thumb.want = `/api/frame?${new URLSearchParams({ host: c.host, href: c.file, t })}`;
    if (thumb.want === thumb.shown) { box.classList.remove('wait'); return; }
    box.classList.add('wait');
    clearTimeout(thumb.tm);
    thumb.tm = setTimeout(loadThumb, 180);
  }
  function loadThumb() {
    if (thumb.busy || !thumb.want || thumb.want === thumb.shown || !v) return;
    if (!v.paused && v.readyState < 3) return; // buffering: the video needs the bandwidth more
    const url = thumb.want, img = new Image();
    thumb.busy = true;
    const done = (ok) => {
      thumb.busy = false;
      if (ok && thumb.file) {
        const box = $('.pl-thumb', root);
        $('img', box).src = url;
        thumb.shown = url;
        box.classList.add('on');
        if (thumb.want === url) box.classList.remove('wait');
      }
      if (thumb.want !== url) loadThumb(); // the pointer moved on while this one loaded
    };
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = url;
  }

  /* Your own subtitle file (.srt/.vtt) from this computer. Nothing is uploaded anywhere. */
  async function addSubFile(file) {
    const buf = await file.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { text = new TextDecoder('windows-1252').decode(buf); }
    addTrackText(text, file.name.replace(/\.(srt|vtt)$/i, ''), 'en');
  }

  function addTrackText(text, label, lang) {
    text = text.replace(/\r\n?/g, '\n').replace(/^\ufeff/, '');
    if (!text.startsWith('WEBVTT')) text = 'WEBVTT\n\n' + text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    const t = document.createElement('track');
    t.kind = 'subtitles';
    t.label = label;
    t.srclang = lang;
    t.src = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    v.appendChild(t);
    const idx = v.textTracks.length - 1;
    t.addEventListener('load', () => { setSubs(idx); renderSubs(); }, { once: true });
    setSubs(idx);
    D.toast(`Subtitles: ${label}`);
    renderSubs();
    return idx;
  }

  /* ---------------- Subtitle panel: loaded tracks, online search (English + Bangla), timing ---------------- */
  const LANG_SHORT = { eng: 'EN', ben: 'BN' };
  const LANG_NAME = { eng: 'English', ben: 'Bangla' };
  function subsQuery() {
    const c = st.cands[st.i] || {};
    const ep = D.episodeInfo(c.file || '');
    if (ep) return { title: ep.show, year: '', season: +ep.ep.slice(1, 3), episode: +ep.ep.slice(4) };
    const m = /^(.*?)\s*\((\d{4})\)\s*$/.exec(st.title || '');
    return m ? { title: m[1], year: m[2] } : { title: (st.title || '').replace(/\.[a-z0-9]{2,4}$/i, ''), year: '' };
  }
  function ensureSubs() {
    if (!st.subs) st.subs = { ...subsQuery(), tab: store.get('subLang', 'all'), results: null, loading: false, error: '', applied: {}, failed: {} };
    return st.subs;
  }
  function openSubs() {
    if (!st || st.i < 0) return;
    const p = $('.pl-subs', root);
    $('.pl-menu', root).hidden = true;
    p.hidden = !p.hidden;
    if (p.hidden) return;
    showUi(true);
    const S = ensureSubs();
    if (!S.results && !S.loading) searchSubs();
    renderSubs();
  }
  /* "Auto-add" setting: when a video starts without subtitles, find and add the best one in your language. */
  async function autoSubs() {
    const lang = store.get('autoSub', '');
    if (!st || st.autoSubTried || !lang || st.i < 0) return;
    st.autoSubTried = true;
    if (Array.from(v.textTracks).some((t) => t.mode === 'showing')) return;
    const S = ensureSubs();
    if (!S.results) await searchSubs();
    if (!st || st.subs !== S || !S.results) return;
    let i = S.results.findIndex((r) => r.lang === lang);
    if (i < 0 && lang !== 'eng') i = S.results.findIndex((r) => r.lang === 'eng');
    if (i >= 0) applySub(i);
  }
  async function searchSubs() {
    const S = st.subs;
    const c = st.cands[st.i];
    S.loading = true; S.error = ''; renderSubs();
    const params = { title: S.title, host: c.host, file: c.file };
    if (S.year) params.year = S.year;
    if (S.season) { params.season = S.season; params.episode = S.episode; }
    try {
      const r = await D.api('subs/search', params);
      if (st && st.subs === S) { S.results = r.results; S.hashed = r.hashed; S.sources = r.sources; }
    } catch (e) { S.error = e.message; S.results = []; }
    S.loading = false;
    renderSubs();
  }
  async function applySub(i, tries = 0) {
    const S = st.subs;
    const r = S.results[i];
    if (S.applied[r.id] != null) { setSubs(S.applied[r.id]); renderSubs(); return; }
    S.busy = r.id; renderSubs();
    try {
      const res = await fetch(`/api/subs/get?${new URLSearchParams({ link: r.link, enc: r.enc || '', episode: S.episode || '' })}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed');
      const text = await res.text();
      if (!st || st.subs !== S) return;
      const label = `${LANG_NAME[r.lang] || r.lang} · ${r.name.replace(/\.(srt|sub|vtt)$/i, '').slice(0, 40)}`;
      S.applied[r.id] = addTrackText(text, label, r.lang === 'ben' ? 'bn' : 'en');
      store.set('subLang', r.lang);
    } catch (e) {
      // The subtitle site sometimes refuses a download: quietly use the next one in the same language.
      S.failed[r.id] = true;
      const alt = S.results.findIndex((x) => x.lang === r.lang && !S.failed[x.id] && S.applied[x.id] == null);
      S.busy = null;
      if (tries < 2 && alt >= 0) { D.toast(`That subtitle didn't download. Trying another ${LANG_NAME[r.lang] || ''} one…`, 2500); return applySub(alt, tries + 1); }
      D.toast(e.message, 3500);
    }
    S.busy = null;
    renderSubs();
  }
  function shiftSubs(delta) {
    const t = showingTrack();
    if (!t || !t.cues) return D.toast('Turn subtitles on first (C)');
    t._b = Math.round(((t._b || 0) + delta) * 100) / 100;
    layoutCues(t);
    saveSync(t);
    D.toast(`Subtitle delay ${delayText(t)}`);
    renderSubs();
  }
  function renderSubs() {
    const p = $('.pl-subs', root);
    if (!p || p.hidden || !st) return;
    const S = st.subs || { results: null };
    const tracks = Array.from(v.textTracks);
    const on = tracks.findIndex((t) => t.mode === 'showing');
    const res = S.results || [];
    const count = (l) => res.filter((r) => r.lang === l).length;
    const shown = res.map((r, i) => [r, i]).filter(([r]) => S.tab === 'all' || r.lang === S.tab);
    const ft = (n) => n.toLocaleString();
    p.innerHTML = `
      <div class="ps-head"><h3>Subtitles</h3><button type="button" class="pl-btn" data-a="subsclose" aria-label="Close">${icon('x')}</button></div>
      <div class="ps-sec">
        <button type="button" class="ps-track${on < 0 ? ' on' : ''}" data-sub="-1"><span class="ps-radio"></span>Off</button>
        ${tracks.map((t, i) => `<button type="button" class="ps-track${on === i ? ' on' : ''}" data-sub="${i}"><span class="ps-radio"></span><span class="ps-tl">${esc(t.label || 'Track ' + (i + 1))}</span></button>`).join('')}
        ${on >= 0 ? `<div class="ps-syncbox">
          <div class="ps-timing"><span>Sync</span>${[['-1', '−1 s'], ['-0.1', '−0.1']].map(([d, l]) => `<button type="button" class="pm-chip" data-shift="${d}">${l}</button>`).join('')}<b>${delayText(tracks[on])}</b>${[['0.1', '+0.1'], ['1', '+1 s']].map(([d, l]) => `<button type="button" class="pm-chip" data-shift="${d}">${l}</button>`).join('')}<button type="button" class="pm-chip" data-a="resetsync" title="Back to the original timing">Reset</button></div>
          <div class="ps-hint">Words come early or late? Tap the line you <b>just heard</b>. If it slowly drifts again later, tap another line then; the speed gets fixed too. Keys: G earlier, H later.</div>
          <div class="ps-lines" id="pslines">${linesHtml()}</div>
        </div>` : ''}
      </div>
      <form class="ps-search" data-subsform>
        <input name="q" value="${esc(S.title || '')}" placeholder="Movie or show title" aria-label="Title" spellcheck="false">
        ${S.season ? `<input name="se" value="S${String(S.season).padStart(2, '0')}E${String(S.episode).padStart(2, '0')}" class="ps-small" aria-label="Episode">` : `<input name="y" value="${esc(S.year || '')}" placeholder="Year" inputmode="numeric" class="ps-small" aria-label="Year">`}
        <button type="submit" class="btn sm primary">${icon('search')}</button>
      </form>
      <div class="ps-tabs" role="tablist">
        ${[['all', 'All', res.length], ['eng', 'English', count('eng')], ['ben', 'Bangla', count('ben')]].map(([k, l, n]) =>
          `<button type="button" role="tab" class="pm-chip${S.tab === k ? ' on' : ''}" data-subtab="${k}">${l}${S.results ? ` ${n}` : ''}</button>`).join('')}
      </div>
      <div class="ps-results">
        ${S.loading ? '<div class="ps-empty"><span class="spinner"></span> Searching OpenSubtitles, SubSource and BanglaSubtitle for English and Bangla…</div>'
          : S.error ? `<div class="ps-empty">${esc(S.error)}</div>`
          : !S.results ? ''
          : !shown.length ? `<div class="ps-empty">No ${S.tab === 'all' ? '' : LANG_NAME[S.tab] + ' '}subtitles found. Try a shorter title${S.season ? '' : ' or remove the year'}.</div>`
          : shown.map(([r, i]) => {
            const applied = S.applied[r.id] != null;
            const active = applied && S.applied[r.id] === on;
            return `<button type="button" class="ps-row${active ? ' on' : ''}" data-sr="${i}">
              <span class="ps-lang ${r.lang}">${LANG_SHORT[r.lang] || r.lang}</span>
              <span class="ps-main"><span class="ps-name">${esc(r.name)}</span>
                <span class="ps-meta">${r.exact ? '<b class="ps-sync">Made for this file</b>' : r.sync ? '<b class="ps-sync">Perfect sync</b>' : ''}${r.hi ? '<i>HI</i>' : ''}${r.cds > 1 ? `<i>${r.cds} CDs</i>` : ''}${r.downloads ? `<span>${icon('download')}${ft(r.downloads)}</span>` : ''}<span>${esc(r.source || '')}</span></span></span>
              <span class="ps-act">${S.busy === r.id ? '<span class="spinner"></span>' : active ? 'On' : applied ? 'Use' : 'Add'}</span>
            </button>`;
          }).join('')}
      </div>
      <div class="ps-auto"><span>Auto-add when a video starts</span>${[['', 'Off'], ['eng', 'English'], ['ben', 'Bangla']].map(([k, l]) =>
        `<button type="button" class="pm-chip${store.get('autoSub', '') === k ? ' on' : ''}" data-autosub="${k}">${l}</button>`).join('')}</div>
      <div class="ps-foot">
        <button type="button" class="linkish" data-a="addsub">${icon('plus')} Add file from computer</button>
        <span>${S.sources ? Object.entries(S.sources).map(([k, ok]) => ok ? esc(k) : `<s title="Did not answer">${esc(k)}</s>`).join(' · ') : 'OpenSubtitles · SubSource · BanglaSubtitle'}${S.hashed ? ' · file matched' : ''}</span>
      </div>`;
  }

  // Audio tracks: from /api/probe (ffmpeg on this PC). Falls back to the browser's own list (Safari) or a VLC hint.
  function audioHtml() {
    const p = st.probe;
    const c = st.cands[st.i];
    if (p && p.available && p.audio && p.audio.length) {
      const cur = st.remux ? st.remux.audio : 0;
      return `<div class="pm-sec"><div class="pm-h">Audio</div>${p.audio.map((a, i) =>
        `<button type="button" class="pm-item${i === cur ? ' on' : ''}" data-track="${i}">${esc(trackName(a))}<span class="pm-bad">${a.channels > 2 ? ` · ${a.channels === 6 ? '5.1' : a.channels + ' ch'}` : ''}${a.ok ? '' : ' · converted for the browser'}</span></button>`).join('')}
        ${p.audio.length > 1 || !p.audio[0].ok ? '<div class="pm-empty">Other tracks play through Chobi (ffmpeg on this PC changes only the sound).</div>' : ''}</div>`;
    }
    const at = v.audioTracks;
    if (at && at.length > 1) {
      return `<div class="pm-sec"><div class="pm-h">Audio</div>${Array.from(at).map((a, i) =>
        `<button type="button" class="pm-item${a.enabled ? ' on' : ''}" data-audio="${i}">${esc(a.label || a.language || 'Track ' + (i + 1))}</button>`).join('')}</div>`;
    }
    if (p && p.available === false && /dual|multi|hindi|eng/i.test(D.dec(c.file || ''))) {
      return `<div class="pm-sec"><div class="pm-h">Audio</div><div class="pm-empty">Choosing another language needs ffmpeg on the PC running Chobi.</div></div>`;
    }
    return '';
  }

  function menuHtml() {
    const tracks = Array.from(v.textTracks);
    const on = tracks.findIndex((t) => t.mode === 'showing');
    const pref = store.get('qpref', '720p');
    return `
      <div class="pm-sec"><div class="pm-h">Speed</div><div class="pm-chips">${SPEEDS.map((s) => `<button type="button" class="pm-chip${v.playbackRate === s ? ' on' : ''}" data-speed="${s}">${s === 1 ? 'Normal' : s + '×'}</button>`).join('')}</div></div>
      <div class="pm-sec"><div class="pm-h">Subtitles</div>
        <button type="button" class="pm-item" data-a="cc">${icon('cc')} ${on >= 0 ? esc(tracks[on].label) : 'Off'} · find English / Bangla…</button>
      </div>
      ${audioHtml()}
      <div class="pm-sec"><div class="pm-h">Copies (server &amp; quality)</div>
        ${st.cands.map((c, i) => `<button type="button" class="pm-item${i === st.i ? ' on' : ''}" data-copyi="${i}">${esc(srcLabel(c))}${c.skip && i !== st.i ? ` <span class="pm-bad">· ${esc(c.skip)}</span>` : ''}</button>`).join('')}
      </div>
      <div class="pm-sec"><div class="pm-h">Lucid mode</div><div class="pm-chips">${[['1', 'On'], ['0', 'Off']].map(([k, l]) =>
        `<button type="button" class="pm-chip${(store.get('lucid', false) ? '1' : '0') === k ? ' on' : ''}" data-lucid="${k}">${l}</button>`).join('')}</div>
        <div class="pm-empty">Sharper picture with a little more colour (press V).</div></div>
      <div class="pm-sec"><div class="pm-h">Smooth playback</div><div class="pm-chips">${[['1', 'On'], ['0', 'Off']].map(([k, l]) =>
        `<button type="button" class="pm-chip${(store.get('readAhead', true) ? '1' : '0') === k ? ' on' : ''}" data-smooth="${k}">${l}</button>`).join('')}</div>
        <div class="pm-empty">${st.streaming ? `Chobi downloads ahead of you so the video keeps going when the server slows down.${st.cache ? ` ${esc(D.fmtSize(st.cache.ahead))} ready ahead${st.cache.rate ? ` · ${(st.cache.rate / 1e6).toFixed(0)} Mbps` : ''}.` : ''}` : 'Reading straight from the server.'}</div></div>
      <div class="pm-sec"><div class="pm-h">Prefer for next time</div><div class="pm-chips">${['720p', '1080p'].map((q) => `<button type="button" class="pm-chip${pref === q ? ' on' : ''}" data-qpref="${q}">${q}</button>`).join('')}</div></div>
      <div class="pm-sec pm-ext">
        <a class="pm-item" href="${esc(D.m3uUrl(st.cands[st.i].host, st.cands[st.i].file, st.title))}">${icon('vlc')} Open in VLC</a>
        <a class="pm-item" href="${esc(st.cands[st.i].url)}" download>${icon('download')} Download this file</a>
      </div>`;
  }

  function onClick(e) {
    const rep = e.target.closest('a[data-replace]');
    if (rep) { e.preventDefault(); location.replace(rep.getAttribute('href')); return; }
    const t = e.target.closest('[data-a],[data-speed],[data-sub],[data-copyi],[data-qpref],[data-copy],[data-audio],[data-sr],[data-subtab],[data-shift],[data-autosub],[data-smooth],[data-lucid],[data-track],[data-heard]');
    const menu = $('.pl-menu', root);
    if (!t) { if (!menu.hidden && !e.target.closest('.pl-menu')) menu.hidden = true; return; }
    if (t.dataset.sr != null) return applySub(+t.dataset.sr);
    if (t.dataset.subtab) { st.subs.tab = t.dataset.subtab; return renderSubs(); }
    if (t.dataset.shift) return shiftSubs(+t.dataset.shift);
    if (t.dataset.heard != null) return heardLine(+t.dataset.heard);
    if (t.dataset.autosub != null) { store.set('autoSub', t.dataset.autosub); return renderSubs(); }
    const a = t.dataset.a;
    if (a === 'close') return D.goBack('#/');
    if (a === 'toggle') toggle();
    else if (a === 'rew') seekBy(-10);
    else if (a === 'fwd') seekBy(10);
    else if (a === 'mute') v.muted = !v.muted;
    else if (a === 'full') fullscreen();
    else if (a === 'pip') pip();
    else if (a === 'cc') openSubs();
    else if (a === 'subsclose') $('.pl-subs', root).hidden = true;
    else if (a === 'dismiss') message('');
    else if (a === 'resetsync') resetSync();
    else if (a === 'cancelnext') { clearInterval(st.nextTm); message(''); }

    else if (a === 'addsub') $('.pl-subfile', root).click();
    else if (a === 'nextcopy') next('no sound in the browser');
    else if (a === 'menu') {
      if (!st || st.i < 0) return;
      menu.hidden = !menu.hidden;
      if (!menu.hidden) { menu.innerHTML = menuHtml(); showUi(true); }
    } else if (t.dataset.speed) { v.playbackRate = +t.dataset.speed; menu.innerHTML = menuHtml(); D.toast(`Speed ${v.playbackRate}×`); }
    else if (t.dataset.sub != null) { setSubs(+t.dataset.sub); if (!menu.hidden) menu.innerHTML = menuHtml(); renderSubs(); }
    else if (t.dataset.audio != null) { Array.from(v.audioTracks).forEach((a, i) => (a.enabled = i === +t.dataset.audio)); menu.innerHTML = menuHtml(); }
    else if (t.dataset.copyi != null) {
      const i = +t.dataset.copyi;
      st.cands[i].skip = null;
      menu.hidden = true;
      reload(i);
    } else if (t.dataset.qpref) { store.set('qpref', t.dataset.qpref); menu.innerHTML = menuHtml(); }
    else if (t.dataset.track != null) { menu.hidden = true; chooseAudio(+t.dataset.track); }
    else if (t.dataset.lucid != null) { setLucid(t.dataset.lucid === '1'); menu.innerHTML = menuHtml(); }
    else if (t.dataset.smooth != null) {
      store.set('readAhead', t.dataset.smooth === '1');
      st.cands[st.i].noStream = false;
      menu.hidden = true;
      reload(st.i, t.dataset.smooth === '1' ? 'Smooth playback on: downloading ahead' : 'Smooth playback off: reading straight from the server');
    }
    else if (t.dataset.copy) D.copy(t.dataset.copy);
  }

  document.addEventListener('keydown', (e) => {
    if (root.hidden || !v) return;
    if (/input|select|textarea/i.test(e.target.tagName) && e.target.type !== 'range') return;
    const k = e.key;
    const map = {
      ' ': toggle, k: toggle, K: toggle,
      j: () => seekBy(-10), l: () => seekBy(10), J: () => seekBy(-10), L: () => seekBy(10),
      ArrowLeft: () => seekBy(-5), ArrowRight: () => seekBy(5),
      ArrowUp: () => { v.muted = false; v.volume = Math.min(1, v.volume + 0.05); flashText(Math.round(v.volume * 100) + '%'); },
      ArrowDown: () => { v.volume = Math.max(0, v.volume - 0.05); flashText(Math.round(v.volume * 100) + '%'); },
      m: () => { v.muted = !v.muted; flash(v.muted ? 'mute' : 'vol'); }, M: () => { v.muted = !v.muted; },
      f: fullscreen, F: fullscreen, c: toggleCc, C: toggleCc, i: pip,
      v: () => setLucid(!store.get('lucid', false)), V: () => setLucid(!store.get('lucid', false)),
      g: () => shiftSubs(-0.1), G: () => shiftSubs(-0.1), h: () => shiftSubs(0.1), H: () => shiftSubs(0.1),
      '>': () => { const i = SPEEDS.indexOf(v.playbackRate); v.playbackRate = SPEEDS[Math.min(SPEEDS.length - 1, (i < 0 ? 2 : i) + 1)]; flashText(v.playbackRate + '×'); },
      '<': () => { const i = SPEEDS.indexOf(v.playbackRate); v.playbackRate = SPEEDS[Math.max(0, (i < 0 ? 2 : i) - 1)]; flashText(v.playbackRate + '×'); },
      Escape: () => { const m = $('.pl-menu', root), sp = $('.pl-subs', root); if (!sp.hidden) sp.hidden = true; else if (!m.hidden) m.hidden = true; else if (!document.fullscreenElement) D.goBack('#/'); },
    };
    if (/^[0-9]$/.test(k) && isFinite(DUR())) { seekTo((DUR() * +k) / 10); showUi(); e.preventDefault(); return; }
    if (map[k]) { map[k](); showUi(); e.preventDefault(); }
  });
})();
