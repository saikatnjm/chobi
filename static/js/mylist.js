/* My list (#/mylist): movies and series you saved to watch later, newest first.
   Saved on the local server (cache/mylist.json), so the PC and the phone share one list. */
(() => {
  'use strict';
  const D = window.CHOBI;
  const { $, $$, esc, icon } = D;
  const L = (D.mylistPage = { app: null, q: '' });

  function folderCard(i) {
    const img = i.poster ? `<img decoding="async" alt="" src="/api/poster?${new URLSearchParams({ host: i.poster.host, href: i.poster.href, v: 2 })}">` : '';
    return `<a class="pcard" href="#/b/${esc(i.host)}${esc(i.href)}" title="${esc(i.title)}">
      <div class="poster" style="--h:${(i.title.length * 37) % 360}">
        <div class="ptype"><span class="pt-title">${esc(i.title)}</span></div>
        ${img}<span class="pq">Folder</span>
        <button type="button" class="plist on" data-mylist="${esc(i.id)}" aria-label="Remove from My list" title="In My list (click to remove)">${icon('check')}</button>
      </div>
      <div class="pmeta"><div class="pt">${esc(i.title)}</div><div class="ps">Series / folder · ${esc(D.hostLabel(i.host))}</div></div>
    </a>`;
  }
  // A saved movie the index doesn't have (yet): still clickable, with what we saved.
  function savedMovieCard(i) {
    const img = i.poster ? `<img decoding="async" alt="" src="/api/poster?${new URLSearchParams({ host: i.poster.host, href: i.poster.href, v: 2 })}">` : '';
    return `<a class="pcard" href="#/movie/${encodeURIComponent(i.key)}" title="${esc(i.title)}">
      <div class="poster" style="--h:${(i.title.length * 37) % 360}">
        <div class="ptype"><span class="pt-title">${esc(i.title)}</span>${i.y ? `<span class="pt-year">${i.y}</span>` : ''}</div>${img}
        <button type="button" class="plist on" data-mylist="${esc(i.id)}" aria-label="Remove from My list" title="In My list (click to remove)">${icon('check')}</button>
      </div>
      <div class="pmeta"><div class="pt">${esc(i.title)}</div><div class="ps">${i.y || ''}</div></div>
    </a>`;
  }
  L.cardFor = (i) => {
    if (i.kind === 'folder') return folderCard(i);
    const g = D.movies.byKey.get(i.key);
    return g ? D.movies.cardHtml(g) : savedMovieCard(i);
  };
  L.rowHtml = () => {
    if (!D.mylist.length) return '';
    return `<section class="rowsec">
      <div class="wrap rowhead"><h2>My list <span>${D.mylist.length}</span></h2><a class="linkish" href="#/mylist">See all</a></div>
      <div class="railwrap mylist-rail">
        <button type="button" class="rail-arrow l" data-rail="-1" aria-label="Scroll left">${icon('back')}</button>
        <div class="rail">${D.mylist.slice(0, 24).map(L.cardFor).join('')}</div>
        <button type="button" class="rail-arrow r" data-rail="1" aria-label="Scroll right">${icon('chev')}</button>
      </div></section>`;
  };

  function gridHtml() {
    const all = D.mylist;
    if (!all.length) {
      return `<div class="empty"><b>Your list is empty</b>Press <b>${icon('plus')} My list</b> on a movie, or on a series folder in Browse, to save it for later. On a computer you can also hover a poster and press ${icon('plus')}.</div>`;
    }
    const q = D.norm(L.q);
    const list = q ? all.filter((i) => D.norm(`${i.title} ${i.y || ''}`).includes(q)) : all;
    return list.length ? `<div class="posters mylist-grid">${list.map(L.cardFor).join('')}</div>` : `<div class="empty">Nothing in My list matches “${esc(L.q)}”.</div>`;
  }
  function render() {
    if (!L.app) return;
    const n = D.mylist.length;
    L.app.innerHTML = `<div class="wrap page">
      <div class="page-head"><div><h1 class="page-title">My list</h1>
        <p class="page-sub">${n ? `${n} saved to watch later, newest first. The same list shows on your phone and your PC.` : ''}</p></div></div>
      ${n > 6 ? `<div class="btools"><label class="search">${icon('search', 'search-ico')}<input id="lq" type="search" placeholder="Find in My list…" value="${esc(L.q)}" aria-label="Find in My list" spellcheck="false"></label></div>` : ''}
      <div id="lgrid">${gridHtml()}</div>
    </div>`;
    L.app.querySelectorAll('img[data-src]').forEach((i) => D.movies.watchImg(i));
  }
  L.mount = (app) => {
    L.app = app;
    document.title = 'Chobi · My list';
    render();
    window.scrollTo(0, 0);
    D.loadMyList();
    if (!D.movies.groups.length && !D.movies.loading) D.movies.load();
  };
  L.unmount = () => { L.app = null; };
  document.addEventListener('input', (e) => {
    if (!L.app || e.target.id !== 'lq') return;
    L.q = e.target.value;
    $('#lgrid', L.app).innerHTML = gridHtml();
    L.app.querySelectorAll('img[data-src]').forEach((i) => D.movies.watchImg(i));
  });

  // Every + / ✓ button on the page shows the current state (cards may come from cached HTML).
  D.syncListBtns = (root = document) => {
    $$('[data-mylist]', root).forEach((b) => {
      const on = D.inList(b.dataset.mylist);
      if (b.classList.contains('on') === on && b.dataset.synced) return;
      b.dataset.synced = '1';
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on);
      b.title = on ? 'In My list (click to remove)' : 'Save to My list';
      b.innerHTML = b.classList.contains('plist') ? icon(on ? 'check' : 'plus') : `${icon(on ? 'check' : 'plus')}${on ? 'In My list' : 'My list'}`;
    });
  };
  function syncNav() {
    const n = D.mylist.length;
    $$('[data-nav="mylist"]').forEach((a) => {
      const old = a.querySelector('.nav-n');
      if (old) old.remove();
      if (n) a.insertAdjacentHTML('beforeend', ` <span class="nav-n">${n}</span>`);
    });
  }
  document.addEventListener('chobi:mylist', () => {
    D.syncListBtns();
    syncNav();
    if (L.app && !L.app.contains(document.activeElement)) render();
    else if (L.app) { $('#lgrid', L.app).innerHTML = gridHtml(); L.app.querySelectorAll('img[data-src]').forEach((i) => D.movies.watchImg(i)); }
  });
  ['chobi:movies', 'chobi:ratings', 'chobi:history'].forEach((ev) => document.addEventListener(ev, () => { if (L.app && !L.q) render(); }));

  // + / ✓ anywhere: posters (inside a link), the movie sheet, Browse folders.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mylist]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    const id = b.dataset.mylist;
    let item = D.mylist.find((i) => i.id === id);
    if (!item && id.startsWith('key:')) {
      const g = D.movies.byKey.get(id.slice(4));
      if (g) item = D.listItemForMovie(g);
    } else if (!item && id.startsWith('f:')) {
      item = D.listItemForFolder(b.dataset.host, b.dataset.href, b.dataset.title || D.baseName(b.dataset.href));
    }
    if (item) D.toggleList(item);
  }, true);
})();
