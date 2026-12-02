/* Sites: bookmarks to streaming websites. They open in a new tab; Chobi doesn't play from them. */
(() => {
  'use strict';
  const D = window.CHOBI;
  const { $, esc, icon } = D;
  const S = (D.sites = { app: null, links: null });

  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }

  function render() {
    if (!S.app) return;
    const links = S.links || [];
    S.app.innerHTML = `<div class="wrap page narrow">
      <div class="page-head"><div><h1 class="page-title">Sites</h1>
        <p class="page-sub">Streaming websites you like, in one place. They open in a new tab.</p></div></div>
      ${S.links === null ? '<div class="skel" style="height:160px"></div>' : `<div class="sites">${links.map((l) => `
        <div class="site">
          <a class="site-main" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">
            <span class="site-ico">${esc((l.name || host(l.url)).slice(0, 1).toUpperCase())}</span>
            <span class="site-txt"><b>${esc(l.name || host(l.url))}</b><span>${esc(l.note || host(l.url))}</span></span>
            ${icon('external')}
          </a>
          <button type="button" class="icon-btn" data-unlink="${esc(l.url)}" title="Remove" aria-label="Remove ${esc(l.name)}">${icon('x')}</button>
        </div>`).join('') || '<p class="muted">No sites yet.</p>'}</div>`}
      <section class="panel" style="margin-top:22px">
        <h2>Add sites</h2>
        <p class="muted small">Paste one link, or a whole list at once (any text with links in it works). Your list is saved on this PC only.</p>
        <form class="addform" id="linkForm" autocomplete="off">
          <input name="url" type="text" inputmode="url" placeholder="https://… (or paste many)" aria-label="Website address or a list of links" spellcheck="false" required>
          <input name="name" type="text" placeholder="Name (optional)" aria-label="Name" maxlength="60" class="addname">
          <button type="submit" class="btn primary">${icon('plus')}Add</button>
        </form>
      </section>
    </div>`;
  }

  async function load() {
    try { S.links = (await D.api('links')).links; } catch (e) { S.links = []; D.toast(e.message); }
    render();
  }

  S.mount = (app) => { S.app = app; document.title = 'Chobi · Sites'; render(); load(); window.scrollTo(0, 0); };
  S.unmount = () => { S.app = null; };

  document.addEventListener('submit', async (e) => {
    if (!S.app || e.target.id !== 'linkForm') return;
    e.preventDefault();
    const f = e.target;
    // Pasted lists ("* https://site.net/ (Online)" lines, commas, spaces): take every link once.
    const found = [...new Set((f.url.value.match(/https?:\/\/[^\s)'"<>,]+/gi) || []).map((u) => u.replace(/[.;]+$/, '')))];
    const urls = found.length ? found : [f.url.value.trim()];
    const have = new Set((S.links || []).map((l) => l.url));
    let added = 0;
    try {
      for (const url of urls) {
        if (have.has(url)) continue;
        S.links = (await D.api('links', null, { method: 'POST', body: { url, name: urls.length === 1 ? f.name.value : '' } })).links;
        added++;
      }
      render();
      D.toast(added ? `${added} site${added === 1 ? '' : 's'} added` : 'Already in your list');
    } catch (err) { render(); D.toast(err.message, 3500); }
  });
  document.addEventListener('click', async (e) => {
    const t = S.app && e.target.closest('[data-unlink]');
    if (!t) return;
    try { S.links = (await D.api('links', { url: t.dataset.unlink }, { method: 'DELETE' })).links; render(); } catch (err) { D.toast(err.message); }
  });
})();
