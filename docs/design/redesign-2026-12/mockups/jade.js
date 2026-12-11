/* Jade redesign mockups: shared shell + behaviour. Throwaway, fictional data only. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const J = (window.Jade = {});

  /* ---------- icons (16px, 1.5 stroke) ---------- */
  const P = {
    now: '<circle cx="8" cy="8" r="5.75"/><path d="M8 5.1V8l2 1.4"/>',
    inbox: '<path d="M2.25 9.25 3.9 3.75a1 1 0 0 1 .96-.75h6.28a1 1 0 0 1 .96.75l1.65 5.5v3a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1z"/><path d="M2.4 9.25h3.1l.9 1.5h3.2l.9-1.5h3.1"/>',
    agents: '<rect x="2.25" y="3" width="11.5" height="10" rx="2"/><path d="m5.25 6.5 1.75 1.5-1.75 1.5M8.75 9.75h2"/>',
    tasks: '<circle cx="8" cy="8" r="5.75"/><path d="m5.75 8.1 1.6 1.6 3-3.2"/>',
    projects: '<path d="M2.25 4.6c0-.75.6-1.35 1.35-1.35h2.4c.38 0 .74.16 1 .44l.86.94h4.54c.75 0 1.35.6 1.35 1.35v5.92c0 .75-.6 1.35-1.35 1.35H3.6c-.75 0-1.35-.6-1.35-1.35z"/>',
    settings: '<path d="M2.75 4.75h6.5M12.25 4.75h1M2.75 11.25h1M6.75 11.25h6.5"/><circle cx="10.75" cy="4.75" r="1.5"/><circle cx="5.25" cy="11.25" r="1.5"/>',
    help: '<circle cx="8" cy="8" r="5.75"/><path d="M6.45 6.35a1.65 1.65 0 0 1 3.15.65c0 1.1-1.6 1.3-1.6 2.3"/><path d="M8 11.3v.02"/>',
    search: '<circle cx="7.25" cy="7.25" r="4.25"/><path d="m10.5 10.5 2.75 2.75"/>',
    plus: '<path d="M8 3.5v9M3.5 8h9"/>',
    moon: '<path d="M12.9 9.7A5.1 5.1 0 1 1 6.3 3.1a4.1 4.1 0 0 0 6.6 6.6z"/>',
    sun: '<circle cx="8" cy="8" r="2.6"/><path d="M8 2v1.3M8 12.7V14M2 8h1.3M12.7 8H14M3.75 3.75l.9.9M11.35 11.35l.9.9M3.75 12.25l.9-.9M11.35 4.65l.9-.9"/>',
    down: '<path d="m4.75 6.25 3.25 3.25 3.25-3.25"/>',
    right: '<path d="m6.25 4.5 3.5 3.5-3.5 3.5"/>',
    left: '<path d="M12.5 8h-9M6.5 5l-3 3 3 3"/>',
    pause: '<path d="M6 4.25v7.5M10 4.25v7.5"/>',
    play: '<path d="M5.5 4.1v7.8L11.6 8z"/>',
    takeback: '<path d="M6.25 4.25 3.5 7l2.75 2.75"/><path d="M3.75 7h5.5a3.25 3.25 0 0 1 0 6.5H7.5"/>',
    handoff: '<path d="M3 8h9.25M9.5 5l3 3-3 3"/>',
    undo: '<path d="M2.75 4.25v3h3"/><path d="M3 7.1a5 5 0 1 1 .9 3.9"/>',
    more: '<circle cx="4" cy="8" r=".6" fill="currentColor"/><circle cx="8" cy="8" r=".6" fill="currentColor"/><circle cx="12" cy="8" r=".6" fill="currentColor"/>',
    copy: '<rect x="5.25" y="5.25" width="8.25" height="8.25" rx="1.5"/><path d="M10.75 5.25V3.75c0-.83-.67-1.5-1.5-1.5h-5.5c-.83 0-1.5.67-1.5 1.5v5.5c0 .83.67 1.5 1.5 1.5h1.5"/>',
    check: '<path d="m3.5 8.25 3 3 6-6.5"/>',
    x: '<path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/>',
    archive: '<rect x="2.25" y="3" width="11.5" height="3" rx="1"/><path d="M3.25 6v6c0 .55.45 1 1 1h7.5c.55 0 1-.45 1-1V6M6.5 9h3"/>',
    key: '<circle cx="5.25" cy="10.75" r="2.5"/><path d="m7.1 8.9 5.65-5.65M10.75 5.25l1.5 1.5"/>',
    filter: '<path d="M2.75 4h10.5M4.75 8h6.5M6.75 12h2.5"/>',
    branch: '<circle cx="5" cy="3.75" r="1.5"/><circle cx="5" cy="12.25" r="1.5"/><circle cx="11" cy="5.75" r="1.5"/><path d="M5 5.25v5.5M11 7.25c0 2.25-2.5 2.75-6 3.5"/>',
    pr: '<circle cx="4.5" cy="3.75" r="1.5"/><circle cx="4.5" cy="12.25" r="1.5"/><circle cx="11.5" cy="12.25" r="1.5"/><path d="M4.5 5.25v5.5M11.5 10.75V6.5c0-1-.75-1.75-1.75-1.75H7.5M9 3.25 7.5 4.75 9 6.25"/>',
    bookmark: '<path d="M4.75 2.75h6.5v10.5L8 10.9l-3.25 2.35z"/>',
    memory: '<path d="M3 3.25h7.25c1.1 0 2 .9 2 2v7.5H5c-1.1 0-2-.9-2-2z"/><path d="M3 10.75c0-1.1.9-2 2-2h7.25"/>',
    reply: '<path d="M6.25 4.25 3 7.5l3.25 3.25"/><path d="M3.25 7.5H9.5a3.5 3.5 0 0 1 3.5 3.5v.75"/>',
    trash: '<path d="M3 4.5h10M6.25 4.5V3.25h3.5V4.5M4.25 4.5l.6 8.1c.04.5.46.9.97.9h4.36c.5 0 .93-.4.97-.9l.6-8.1"/>',
    ext: '<path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.5 8.5M11.5 9.5v3c0 .55-.45 1-1 1h-6c-.55 0-1-.45-1-1v-6c0-.55.45-1 1-1h3"/>',
    terminal: '<path d="m3.5 5 3 3-3 3M8.5 11.5h4"/>',
    clock: '<circle cx="8" cy="8" r="5.75"/><path d="M8 5.1V8l2 1.4"/>',
    bolt: '<circle cx="8" cy="8" r="2"/>',
    sidebar: '<rect x="2.25" y="3" width="11.5" height="10" rx="2"/><path d="M6.25 3v10"/>',
    send: '<path d="M8 12.75v-9.5M4.25 7 8 3.25 11.75 7"/>',
  };
  J.icon = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 16 16" aria-hidden="true">${P[n] || ''}</svg>`;
  J.mark = (size = 20) =>
    `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true"><path d="M17.1 10a7.1 7.1 0 1 1-7.1-7.1" fill="none" stroke="var(--ink-1)" stroke-width="2.4" stroke-linecap="round"/><path d="M13.4 3.75a7.1 7.1 0 0 1 2.85 2.85" fill="none" stroke="var(--jade)" stroke-width="2.4" stroke-linecap="round"/><circle cx="10" cy="10" r="2.1" fill="var(--ink-1)"/></svg>`;

  /* ---------- state glyphs ---------- */
  const G = {
    claiming: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="1.5 2.25" stroke-linecap="round"/>',
    working: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="8" r="2.4" fill="currentColor"/>',
    quiet: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/>',
    waiting: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2.5a5.5 5.5 0 0 0 0 11z" fill="currentColor"/>',
    paused: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.6 6v4M9.4 6v4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
    expired: '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4.4 11.6 11.6 4.4" stroke="currentColor" stroke-width="1.5"/>',
    done: '<circle cx="8" cy="8" r="6.25" fill="currentColor"/><path d="m5.5 8.15 1.7 1.7 3.3-3.5" fill="none" stroke="var(--surface)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  };
  const LABEL = { claiming: 'Claiming', working: 'Working', quiet: 'Quiet', waiting: 'Waiting on you', paused: 'Paused', expired: 'Expired', done: 'Done' };
  J.glyph = (s) => `<svg viewBox="0 0 16 16" aria-hidden="true">${G[s]}</svg>`;
  J.renderStates = (root = document) => {
    $$('[data-st]', root).forEach((el) => {
      const s = el.dataset.st;
      el.className = `st st-${s} ${el.dataset.cls || ''}`;
      el.innerHTML = J.glyph(s) + (el.hasAttribute('data-bare') ? '' : `<span>${el.dataset.label || LABEL[s]}</span>`);
    });
  };

  /* ---------- lease rings (the one signature motion) ---------- */
  const fmt = (s) => (s >= 3600 ? Math.floor(s / 3600) + 'h' : s >= 60 ? Math.ceil(s / 60) + 'm' : Math.max(0, s) + 's');
  J.renderRings = (root = document) => {
    $$('[data-ring]', root).forEach((el) => {
      if (!el.querySelector('svg')) {
        el.classList.add('ring');
        el.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><circle class="trk" cx="10" cy="10" r="7.5"/><circle class="arc" cx="10" cy="10" r="7.5" pathLength="100"/></svg><span class="rl"></span>`;
      }
      paintRing(el);
    });
  };
  function paintRing(el) {
    const left = +el.dataset.ring, total = +(el.dataset.total || 1800);
    const pct = Math.max(0, Math.min(100, (left / total) * 100));
    el.querySelector('.arc').setAttribute('stroke-dasharray', `${pct} 100`);
    const lbl = el.querySelector('.rl');
    if (lbl) lbl.textContent = el.dataset.frozen ? el.dataset.frozen : fmt(left) + (el.dataset.suffix || '');
    const fz = !!el.dataset.frozen, amber = el.dataset.tone === 'amber';
    el.classList.toggle('off', fz && !amber);
    el.classList.toggle('warn', (fz && amber) || (!fz && pct < 20));
  }
  J.refill = (el) => {
    el.classList.add('refill');
    el.dataset.ring = el.dataset.total || 1800;
    paintRing(el);
    setTimeout(() => el.classList.remove('refill'), 450);
  };
  setInterval(() => {
    $$('[data-ring]').forEach((el) => {
      if (el.dataset.frozen) return;
      el.dataset.ring = Math.max(0, +el.dataset.ring - 1);
      paintRing(el);
    });
    $$('[data-ago]').forEach((el) => {
      const v = +el.dataset.ago + 1;
      el.dataset.ago = v;
      el.textContent = v < 5 ? 'just now' : v < 60 ? v + 's ago' : Math.floor(v / 60) + 'm ago';
    });
  }, 1000);
  // Simulated agent calls: a working run's lease refills (renewed on each call).
  setInterval(() => {
    const live = $$('[data-ring][data-live]').filter((e) => !e.dataset.frozen);
    if (!live.length) return;
    const el = live[Math.floor(Math.random() * live.length)];
    J.refill(el);
    const ago = el.dataset.live && document.getElementById(el.dataset.live);
    if (ago) ago.dataset.ago = 0;
  }, 9000);

  /* ---------- theme ---------- */
  J.setTheme = (t) => {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('jm-theme', t); } catch (e) {}
    $$('[data-theme-icon]').forEach((b) => (b.innerHTML = J.icon(t === 'dark' ? 'sun' : 'moon')));
    document.dispatchEvent(new CustomEvent('jade:theme', { detail: t }));
  };
  J.toggleTheme = () => J.setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

  /* ---------- toasts ---------- */
  let lastUndo = null;
  J.toast = (msg, opts = {}) => {
    let host = $('.toasts');
    if (!host) { host = document.createElement('div'); host.className = 'toasts'; document.body.appendChild(host); }
    const t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    t.innerHTML = `<span class="grow">${msg}</span>` + (opts.undo ? `<button class="btn sm">Undo <span class="kbd">Z</span></button>` : '');
    host.appendChild(t);
    const kill = () => t.remove();
    if (opts.undo) {
      lastUndo = () => { opts.undo(); kill(); lastUndo = null; };
      t.querySelector('button').onclick = lastUndo;
    }
    setTimeout(kill, opts.ms || 6000);
  };

  /* ---------- sidebar + tab bar ---------- */
  function buildSide(active) {
    const nav = (key, href, label, extra = '', hint = '') =>
      `<a class="nav" href="${href}" ${active === key ? 'aria-current="page"' : ''}>${J.icon(key)}<span>${label}</span>${extra || (hint ? `<span class="hint">${hint}</span>` : '')}</a>`;
    return `
      <button class="ws" data-toast="Workspace switcher (not mocked)">${J.mark(18)}<span>Sam's studio</span>${J.icon('down', 'chev')}</button>
      <button class="search" data-open="k">${J.icon('search')}<span>Search or ask</span><span class="kbd">⌘K</span></button>
      ${nav('now', 'now.html', 'Now', '', '<span class="kbd">G</span> <span class="kbd">N</span>')}
      ${nav('inbox', 'inbox.html', 'Inbox', '<span class="count amber">3</span>')}
      ${nav('agents', 'run.html', 'Agents', '<span class="live"><i></i>6</span>')}
      ${nav('tasks', 'now.html#today', 'My tasks', '<span class="count">5</span>')}
      <div class="grp"><span>Projects</span><button class="iconbtn" aria-label="New project" data-toast="New project (not mocked)">${J.icon('plus')}</button></div>
      <a class="nav" href="#" data-toast="Project pages are not mocked in this round"><span class="dot d-orbit" style="margin:0 4px"></span><span>Orbit</span><span class="count">9</span></a>
      <a class="nav" href="#" data-toast="Project pages are not mocked in this round"><span class="dot d-lumen" style="margin:0 4px"></span><span>Lumen</span><span class="count">6</span></a>
      <a class="nav" href="#" data-toast="Project pages are not mocked in this round"><span class="dot d-home" style="margin:0 4px"></span><span>Home</span><span class="count">4</span></a>
      <div class="side-foot">
        ${nav('settings', 'settings.html', 'Settings', '', '<span class="kbd">G</span> <span class="kbd">S</span>')}
        <a class="nav" href="#" data-toast="Help and the ? shortcut sheet (not mocked)">${J.icon('help')}<span>Help</span></a>
        <div class="me"><span class="avatar">S</span><span class="grow">Sam</span>
          <button class="iconbtn" data-open="j" aria-label="Ask Jade" title="Ask Jade  ⌘J">${J.mark(15)}</button>
          <button class="iconbtn" data-theme-icon aria-label="Toggle theme" title="Toggle theme"></button></div>
      </div>`;
  }
  function buildTabbar(active) {
    const t = (key, href, label, b = '') => `<a href="${href}" ${active === key ? 'aria-current="page"' : ''}>${J.icon(key)}${b}<span>${label}</span></a>`;
    return t('now', 'now.html', 'Now') + t('inbox', 'inbox.html', 'Inbox', '<span class="b">3</span>') + t('agents', 'run.html', 'Agents') + t('tasks', 'now.html#today', 'Tasks') +
      `<button data-open="j">${J.mark(20)}<span>Ask</span></button>`;
  }

  /* ---------- ⌘K ---------- */
  const CMDS = [
    { g: 'Go to', ic: 'now', t: 'Now', k: ['G', 'N'], href: 'now.html' },
    { g: 'Go to', ic: 'inbox', t: 'Inbox', k: ['G', 'I'], href: 'inbox.html' },
    { g: 'Go to', ic: 'agents', t: 'Agents · Claude Code on ORB-12', k: ['G', 'A'], href: 'run.html' },
    { g: 'Go to', ic: 'tasks', t: 'My tasks', k: ['G', 'M'], href: 'now.html#today' },
    { g: 'Go to', ic: 'settings', t: 'Settings', k: ['G', 'S'], href: 'settings.html' },
    { g: 'Actions', ic: 'plus', t: 'New task', k: ['C'], toast: 'New task (not mocked)' },
    { g: 'Actions', ic: 'mark', t: 'Ask Jade…', k: ['⌘', 'J'], fn: () => J.openAsk() },
    { g: 'Actions', ic: 'terminal', t: 'Connect an agent', href: 'settings.html#agents' },
    { g: 'Actions', ic: 'pause', t: 'Pause all agents', toast: 'All 4 agents paused. They stop after their current tool call.', undo: true },
    { g: 'Actions', ic: 'moon', t: 'Toggle light / dark', fn: () => J.toggleTheme() },
    { g: 'Actions', ic: 'trash', t: 'Open Trash', toast: 'Trash (not mocked)' },
    { g: 'Recent', ic: 'tasks', t: 'ORB-12 Move sign-in to passkeys', href: 'run.html' },
    { g: 'Recent', ic: 'tasks', t: 'LUM-8 Rate-limit the export endpoint', href: 'inbox.html' },
    { g: 'Recent', ic: 'tasks', t: 'HOM-4 Renew the car insurance', href: 'inbox.html' },
  ];
  let kSel = 0, kItems = [];
  function buildK() {
    const o = document.createElement('div');
    o.className = 'overlay';
    o.id = 'k';
    o.innerHTML = `<div class="k-scrim"></div><div class="k-box" role="dialog" aria-label="Command menu">
      <div class="k-in">${J.icon('search')}<input placeholder="Search, jump or run a command…" aria-label="Command"><span class="kbd">esc</span></div>
      <div class="k-list"></div>
      <div class="k-foot"><span><span class="kbd">↑</span><span class="kbd">↓</span> move</span><span><span class="kbd">↵</span> open</span><span style="margin-left:auto">Type <span class="kbd">?</span> to ask Jade</span></div></div>`;
    document.body.appendChild(o);
    o.querySelector('.k-scrim').onclick = closeK;
    const inp = o.querySelector('input');
    inp.addEventListener('input', () => { kSel = 0; renderK(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) { kSel = Math.min(kItems.length - 1, kSel + 1); paintK(); e.preventDefault(); }
      else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) { kSel = Math.max(0, kSel - 1); paintK(); e.preventDefault(); }
      else if (e.key === 'Enter') { e.preventDefault(); runK(kItems[kSel]); }
      else if (e.key === 'Tab') { e.preventDefault(); const v = inp.value.replace(/^\?\s*/, ''); closeK(); J.openAsk(v); }
    });
  }
  function renderK() {
    const o = $('#k'), q = o.querySelector('input').value.trim();
    const list = o.querySelector('.k-list');
    if (q.startsWith('?')) {
      const ask = q.slice(1).trim();
      kItems = [{ ic: 'mark', t: ask ? `Ask Jade: “${ask}”` : 'Ask Jade anything about your work', fn: () => J.openAsk(ask) }];
      list.innerHTML = `<div class="k-g">Ask Jade</div>` + kRow(kItems[0], 0);
    } else {
      kItems = CMDS.filter((c) => c.t.toLowerCase().includes(q.toLowerCase()));
      if (q && !kItems.length) kItems = [{ ic: 'mark', t: `Ask Jade: “${q}”`, g: 'Ask Jade', fn: () => J.openAsk(q) }];
      let html = '', g = '';
      kItems.forEach((c, i) => { if (c.g !== g) { g = c.g; html += `<div class="k-g">${g}</div>`; } html += kRow(c, i); });
      list.innerHTML = html;
    }
    $$('.k-i', list).forEach((b) => {
      b.onmousemove = () => { if (kSel !== +b.dataset.i) { kSel = +b.dataset.i; paintK(); } };
      b.onclick = () => runK(kItems[+b.dataset.i]);
    });
    paintK();
  }
  const kRow = (c, i) => `<button class="k-i" data-i="${i}">${c.ic === 'mark' ? J.mark(16) : J.icon(c.ic)}<span>${c.t}</span><span class="r">${(c.k || []).map((k) => `<span class="kbd">${k}</span>`).join('')}</span></button>`;
  function paintK() { $$('#k .k-i').forEach((b) => b.classList.toggle('on', +b.dataset.i === kSel)); const on = $('#k .k-i.on'); on && on.scrollIntoView({ block: 'nearest' }); }
  function runK(c) {
    if (!c) return;
    closeK();
    if (c.href) location.href = c.href;
    else if (c.fn) c.fn();
    else if (c.toast) J.toast(c.toast, c.undo ? { undo: () => J.toast('Agents resumed') } : {});
  }
  J.openK = () => { const o = $('#k'); o.classList.add('open'); const i = o.querySelector('input'); i.value = ''; kSel = 0; renderK(); i.focus(); };
  function closeK() { $('#k').classList.remove('open'); }

  /* ---------- ⌘J Ask Jade sheet ---------- */
  function buildAsk() {
    const a = document.createElement('div');
    a.className = 'ask';
    a.id = 'ask';
    a.innerHTML = `<div class="a-scrim"></div>
    <aside class="a-sheet" role="dialog" aria-label="Ask Jade">
      <div class="a-h">${J.mark(18)}<b>Ask Jade</b><span class="sp"></span><button class="btn btn-ghost sm" data-toast="History (not mocked)">History</button><button class="iconbtn" data-close-ask aria-label="Close">${J.icon('x')}</button></div>
      <div class="a-body">
        <div class="a-brief"><span class="eyebrow">Morning brief · Thu 10 Dec</span>
          Agents closed 3 tasks overnight. Cursor's claim on HOM-4 expired at 13:40 with a checkpoint at step 3 of 5. Claude Code is waiting on one answer for ORB-12.</div>
        <div class="msg you">Push everything in Lumen that's due this week to Friday, and if Claude goes quiet on ORB-12 for 15 minutes, hand it to Codex.</div>
        <div class="msg jade"><p>Done. Two due dates moved and one hand-off rule added. LUM-3 already lands on Friday, so I left it.</p>
          <div class="rcpt" id="rcpt">
            <div class="rcpt-h"><span>3 changes · 09:14</span><span class="sp"></span><button class="btn btn-ghost sm" id="rcpt-undo">${J.icon('undo')}Undo all</button></div>
            <div class="rcpt-r"><span class="id">LUM-8</span><span class="t-title">Rate-limit the export endpoint</span><span class="chg"><s>Wed</s>${J.icon('right')}Fri</span></div>
            <div class="rcpt-r"><span class="id">LUM-11</span><span class="t-title">Write the v2 changelog</span><span class="chg"><s>Thu</s>${J.icon('right')}Fri</span></div>
            <div class="rcpt-r"><span class="id">ORB-12</span><span class="t-title">Hand off to Codex after 15 min quiet</span><span class="chg">New rule</span></div>
          </div>
        </div>
      </div>
      <div class="a-foot">
        <div class="a-input"><textarea placeholder="Ask, or tell Jade what to change…" aria-label="Message"></textarea><button class="btn btn-primary sm" id="a-send" aria-label="Send">${J.icon('send')}</button></div>
        <div class="a-key">Uses the workspace Anthropic key · Changes get a receipt</div>
      </div>
    </aside>`;
    document.body.appendChild(a);
    a.querySelector('.a-scrim').onclick = J.closeAsk;
    a.querySelector('[data-close-ask]').onclick = J.closeAsk;
    const undo = a.querySelector('#rcpt-undo');
    undo.onclick = () => {
      const r = a.querySelector('#rcpt');
      const off = r.classList.toggle('undone');
      undo.innerHTML = off ? J.icon('takeback') + 'Redo' : J.icon('undo') + 'Undo all';
      r.querySelector('.rcpt-h span').textContent = off ? '3 changes undone · now' : '3 changes · 09:14';
    };
    const ta = a.querySelector('textarea');
    const send = () => {
      const v = ta.value.trim(); if (!v) return;
      const body = a.querySelector('.a-body');
      body.insertAdjacentHTML('beforeend', `<div class="msg you"></div><div class="msg jade"><p class="i2">This is a mockup, so Jade won't answer here. In the app the reply streams in, and any change shows up as a receipt like the one above.</p></div>`);
      body.lastElementChild.previousElementSibling.textContent = v;
      ta.value = ''; body.scrollTop = body.scrollHeight;
    };
    a.querySelector('#a-send').onclick = send;
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  }
  J.openAsk = (text) => {
    const a = $('#ask'); a.classList.add('open');
    const ta = a.querySelector('textarea'); if (text) ta.value = text;
    setTimeout(() => ta.focus(), 30);
  };
  J.closeAsk = () => $('#ask').classList.remove('open');

  /* ---------- list navigation (J/K, Enter) ---------- */
  J.listNav = (getItems, { onOpen, onSelect } = {}) => {
    let idx = -1;
    const items = () => (typeof getItems === 'function' ? getItems() : $$(getItems));
    const select = (i, scroll = true) => {
      const list = items(); if (!list.length) return;
      idx = Math.max(0, Math.min(list.length - 1, i));
      list.forEach((el, n) => el.classList.toggle('sel', n === idx));
      if (scroll) list[idx].scrollIntoView({ block: 'nearest' });
      onSelect && onSelect(list[idx], idx);
    };
    document.addEventListener('keydown', (e) => {
      if (typingIn(e) || overlayOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'j' || e.key === 'ArrowDown') { select(idx + 1); e.preventDefault(); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { select(idx < 0 ? 0 : idx - 1); e.preventDefault(); }
      else if (e.key === 'Enter' && idx >= 0) { const el = items()[idx]; el && (onOpen ? onOpen(el, idx) : el.click()); e.preventDefault(); }
    });
    return { select, get index() { return idx; }, set index(v) { idx = v; } };
  };
  const typingIn = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  const overlayOpen = () => $('#k.open') || $('#ask.open');
  J.typingIn = typingIn; J.overlayOpen = overlayOpen;

  /* ---------- boot ---------- */
  document.addEventListener('DOMContentLoaded', () => {
    const side = $('.side');
    if (side) side.innerHTML = buildSide(side.dataset.active);
    const tab = $('.tabbar');
    if (tab) tab.innerHTML = buildTabbar(tab.dataset.active);
    if ($('.app')) { buildK(); buildAsk(); }
    J.renderStates(); J.renderRings();
    $$('[data-icon]').forEach((el) => (el.innerHTML = J.icon(el.dataset.icon)));
    $$('[data-mark]').forEach((el) => (el.innerHTML = J.mark(+el.dataset.mark || 20)));
    J.setTheme(document.documentElement.dataset.theme || 'light');
    if (location.hash === '#ask' && $('#ask')) setTimeout(() => J.openAsk(), 60);

    document.addEventListener('click', (e) => {
      const t = e.target.closest('[data-toast]');
      if (t) { e.preventDefault(); J.toast(t.dataset.toast); }
      const o = e.target.closest('[data-open]');
      if (o) { e.preventDefault(); o.dataset.open === 'k' ? J.openK() : J.openAsk(); }
      if (e.target.closest('[data-theme-icon]')) J.toggleTheme();
      const c = e.target.closest('[data-copy]');
      if (c) {
        navigator.clipboard && navigator.clipboard.writeText(c.dataset.copy).catch(() => {});
        const old = c.innerHTML; c.innerHTML = J.icon('check') + '<span>Copied</span>';
        setTimeout(() => (c.innerHTML = old), 1400);
      }
    });

    let g = 0;
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k' && $('#k')) { e.preventDefault(); $('#k.open') ? closeK() : J.openK(); return; }
      if (mod && e.key.toLowerCase() === 'j' && $('#ask')) { e.preventDefault(); $('#ask.open') ? J.closeAsk() : J.openAsk(); return; }
      if (e.key === 'Escape') { if ($('#k.open')) return closeK(); if ($('#ask.open')) return J.closeAsk(); }
      if (typingIn(e) || overlayOpen() || mod || e.altKey) return;
      if (e.key === 'z' && lastUndo) { lastUndo(); return; }
      if (e.key === 'g') { g = Date.now(); return; }
      if (Date.now() - g < 1200) {
        const map = { n: 'now.html', i: 'inbox.html', a: 'run.html', m: 'now.html#today', s: 'settings.html' };
        if (map[e.key]) { location.href = map[e.key]; }
        g = 0;
      }
    });
  });
})();
