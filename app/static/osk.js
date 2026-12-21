// On-screen keyboard (US English) shared by both console viewers.
// OSK.init({ stage, send(code, keysym, down), focus() }) builds a floating, draggable keyboard inside `stage`
// (so it stays visible in full screen) and returns { toggle(), tap(code) }.
// Keys are named by KeyboardEvent.code; the Dell page uses the keysym, the HPE page uses the code.
(function () {
  const X = { Escape: 0xff1b, Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Delete: 0xffff, Insert: 0xff63,
    Home: 0xff50, End: 0xff57, PageUp: 0xff55, PageDown: 0xff56, ArrowLeft: 0xff51, ArrowUp: 0xff52,
    ArrowRight: 0xff53, ArrowDown: 0xff54, PrintScreen: 0xff61, ScrollLock: 0xff14, Pause: 0xff13,
    ContextMenu: 0xff67, CapsLock: 0xffe5, ShiftLeft: 0xffe1, ShiftRight: 0xffe2, ControlLeft: 0xffe3,
    ControlRight: 0xffe4, AltLeft: 0xffe9, AltRight: 0xffea, MetaLeft: 0xffeb, MetaRight: 0xffec, Space: 0x20 };
  for (let i = 1; i <= 12; i++) X['F' + i] = 0xffbd + i;

  // printable keys: code -> [normal, shifted]
  const P = { Backquote: '`~', Minus: '-_', Equal: '=+', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|',
    Semicolon: ';:', Quote: '\'"', Comma: ',<', Period: '.>', Slash: '/?' };
  '1234567890'.split('').forEach((d, i) => { P['Digit' + d] = d + '!@#$%^&*()'[i]; });
  'abcdefghijklmnopqrstuvwxyz'.split('').forEach(c => { P['Key' + c.toUpperCase()] = c + c.toUpperCase(); });

  const MODS = { ShiftLeft: 'shift', ShiftRight: 'shift', ControlLeft: 'ctrl', ControlRight: 'ctrl',
    AltLeft: 'alt', AltRight: 'alt', MetaLeft: 'win', MetaRight: 'win' };

  // rows: [code, label, width] ; '' = gap
  const k = (c, l, w) => [c, l, w || 1];
  const F = n => k('F' + n, 'F' + n);
  const ch = c => k(c, null);
  const ROWS = [
    [k('Escape', 'Esc'), '', F(1), F(2), F(3), F(4), '', F(5), F(6), F(7), F(8), '', F(9), F(10), F(11), F(12), '|',
      k('PrintScreen', 'PrtSc'), k('ScrollLock', 'ScrLk'), k('Pause', 'Pause')],
    [ch('Backquote'), ...'1234567890'.split('').map(d => ch('Digit' + d)), ch('Minus'), ch('Equal'), k('Backspace', '\u232B Back', 2), '|',
      k('Insert', 'Ins'), k('Home', 'Home'), k('PageUp', 'PgUp')],
    [k('Tab', 'Tab', 1.5), ...'QWERTYUIOP'.split('').map(c => ch('Key' + c)), ch('BracketLeft'), ch('BracketRight'), k('Backslash', null, 1.5), '|',
      k('Delete', 'Del'), k('End', 'End'), k('PageDown', 'PgDn')],
    [k('CapsLock', 'Caps', 1.75), ...'ASDFGHJKL'.split('').map(c => ch('Key' + c)), ch('Semicolon'), ch('Quote'), k('Enter', 'Enter', 2.25), '|',
      'sp', 'sp', 'sp'],
    [k('ShiftLeft', 'Shift', 2.25), ...'ZXCVBNM'.split('').map(c => ch('Key' + c)), ch('Comma'), ch('Period'), ch('Slash'), k('ShiftRight', 'Shift', 2.75), '|',
      'sp', k('ArrowUp', '\u2191'), 'sp'],
    [k('ControlLeft', 'Ctrl', 1.25), k('MetaLeft', 'Win', 1.25), k('AltLeft', 'Alt', 1.25), k('Space', '', 6.25),
      k('AltRight', 'Alt', 1.25), k('MetaRight', 'Win', 1.25), k('ContextMenu', 'Menu', 1.25), k('ControlRight', 'Ctrl', 1.25), '|',
      k('ArrowLeft', '\u2190'), k('ArrowDown', '\u2193'), k('ArrowRight', '\u2192')],
  ];

  const CSS = `
  #osk { position:absolute; z-index:50; left:50%; bottom:16px; transform:translateX(-50%); user-select:none;
    background:#1b2029f2; border:1px solid #2b3240; border-radius:10px; box-shadow:0 10px 30px #0008; font:12px system-ui,sans-serif; color:#e6e9ef; }
  #osk[hidden] { display:none; }
  #osk .bar { display:flex; align-items:center; gap:8px; padding:6px 10px; cursor:move; border-bottom:1px solid #2b3240; color:#8c95a8; }
  #osk .bar span { margin-right:auto; }
  #osk .bar button { height:22px; width:26px; padding:0; border-radius:5px; cursor:pointer; color:#e6e9ef; background:transparent; border:1px solid #2b3240; }
  #osk .keys { padding:8px; display:flex; flex-direction:column; gap:4px; }
  #osk .row { display:flex; gap:4px; }
  #osk .blk { display:flex; gap:4px; } #osk .gap { flex:1; } #osk .sep { width:10px; }
  #osk .key { height:34px; min-width:0; padding:0 4px; border-radius:5px; border:1px solid #2b3240; background:#232a36; color:#e6e9ef;
    font:inherit; cursor:pointer; display:flex; align-items:center; justify-content:center; white-space:nowrap; }
  #osk .key:hover { border-color:#2563eb; }
  #osk .key.down { background:#2563eb; border-color:#2563eb; }
  #osk .key.on { background:#1e3a8a; border-color:#2563eb; }
  #osk .sp { visibility:hidden; }
  #oskPaste { border:1px solid #2b3240; border-radius:10px; background:#1b2029; color:#e6e9ef; padding:20px; width:560px; font:14px system-ui,sans-serif; }
  #oskPaste::backdrop { background:rgba(0,0,0,.5); }
  #oskPaste h3 { margin:0 0 6px; font-size:16px; } #oskPaste p { margin:0 0 10px; color:#8c95a8; font-size:12px; }
  #oskPaste textarea { width:100%; height:180px; resize:vertical; box-sizing:border-box; padding:8px; border-radius:6px; border:1px solid #2b3240;
    background:#12151c; color:#e6e9ef; font:13px ui-monospace,monospace; }
  #oskPaste .acts { display:flex; align-items:center; justify-content:flex-end; gap:8px; margin-top:12px; }
  #oskPaste .acts span { margin-right:auto; color:#8c95a8; font-size:12px; }
  #oskPaste button { height:32px; padding:0 12px; font:inherit; color:#e6e9ef; background:#1b2029; border:1px solid #2b3240; border-radius:6px; cursor:pointer; }
  #oskPaste .go { background:#2563eb; border-color:#2563eb; color:#fff; } #oskPaste button:disabled { opacity:.5; cursor:default; }`;

  window.OSK = {
    init(opt) {
      const U = 36;   // width of one key unit, px
      const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      const box = document.createElement('div'); box.id = 'osk'; box.hidden = true;
      box.innerHTML = '<div class="bar"><span>Keyboard (EN)</span><button title="Close">&#x2715;</button></div><div class="keys"></div>';
      opt.stage.appendChild(box);
      const keysEl = box.querySelector('.keys');
      const latched = { shift: false, ctrl: false, alt: false, win: false };
      const latchCode = { shift: 'ShiftLeft', ctrl: 'ControlLeft', alt: 'AltLeft', win: 'MetaLeft' };
      let caps = false;
      const btns = [];

      const send = (code, down, shifted) => {
        let ks = X[code];
        if (ks === undefined && P[code]) ks = P[code][shifted ? 1 : 0].charCodeAt(0);
        if (ks !== undefined) opt.send(code, ks, down);
      };
      const label = (code, l) => {
        if (l !== null) return l;
        const p = P[code], letter = code.startsWith('Key');
        if (letter) return (latched.shift !== caps) ? p[1] : p[0];
        return latched.shift ? p[1] : `<span style="color:#8c95a8;margin-right:3px">${p[1]}</span>${p[0]}`;
      };
      const refresh = () => btns.forEach(([b, code, l]) => {
        b.innerHTML = label(code, l);
        b.classList.toggle('on', (MODS[code] && latched[MODS[code]]) || (code === 'CapsLock' && caps));
      });

      // press one key with the latched modifiers, then release everything
      function tap(code) {
        const mods = Object.keys(latched).filter(m => latched[m]);
        const shifted = latched.shift !== (caps && code.startsWith('Key'));
        mods.forEach(m => send(latchCode[m], true));
        send(code, true, shifted); send(code, false, shifted);
        mods.reverse().forEach(m => send(latchCode[m], false));
        if (code === 'CapsLock') caps = !caps;
        Object.keys(latched).forEach(m => { latched[m] = false; });
        refresh(); opt.focus();
      }

      ROWS.forEach(row => {
        // each row = main block (always 15 units wide, so every row lines up) + separator + nav block (3 keys)
        const r = document.createElement('div'); r.className = 'row';
        const blk = w => { const d = document.createElement('div'); d.className = 'blk'; d.style.width = (U * w + 4 * (w - 1)) + 'px'; r.appendChild(d); return d; };
        let cur = blk(15);
        row.forEach(item => {
          if (item === '') { const g = document.createElement('div'); g.className = 'gap'; cur.appendChild(g); return; }
          if (item === '|') { const g = document.createElement('div'); g.className = 'sep'; r.appendChild(g); cur = blk(3); return; }
          const b = document.createElement('button'); b.className = 'key';
          if (item === 'sp') { b.classList.add('sp'); b.style.width = U + 'px'; cur.appendChild(b); return; }
          const [code, l, w] = item;
          b.style.width = (U * w + 4 * (w - 1)) + 'px';
          b.addEventListener('mousedown', e => e.preventDefault());   // keep focus on the console
          b.addEventListener('pointerdown', () => b.classList.add('down'));
          ['pointerup', 'pointerleave'].forEach(t => b.addEventListener(t, () => b.classList.remove('down')));
          b.addEventListener('click', () => {
            const m = MODS[code];
            if (m) { latched[m] = !latched[m]; refresh(); opt.focus(); } else tap(code);
          });
          btns.push([b, code, l]); cur.appendChild(b);
        });
        keysEl.appendChild(r);
      });
      refresh();

      // drag by the title bar, kept inside the stage
      const bar = box.querySelector('.bar');
      bar.querySelector('button').onclick = () => { box.hidden = true; opt.focus(); };
      bar.addEventListener('mousedown', e => e.preventDefault());
      bar.addEventListener('pointerdown', e => {
        if (e.target.tagName === 'BUTTON') return;
        const sr = opt.stage.getBoundingClientRect(), br = box.getBoundingClientRect();
        const dx = e.clientX - br.left, dy = e.clientY - br.top;
        bar.setPointerCapture(e.pointerId);
        const move = ev => {
          const x = Math.max(0, Math.min(sr.width - br.width, ev.clientX - sr.left - dx));
          const y = Math.max(0, Math.min(sr.height - br.height, ev.clientY - sr.top - dy));
          Object.assign(box.style, { left: x + 'px', top: y + 'px', bottom: 'auto', transform: 'none' });
        };
        const up = () => { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); };
        bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up);
      });

      // ---- paste: type a text into the console as key presses (US layout, ASCII only) ----
      const CHAR = { ' ': ['Space', false], '\n': ['Enter', false], '\t': ['Tab', false] };
      Object.keys(P).forEach(c => { CHAR[P[c][0]] = [c, false]; CHAR[P[c][1]] = [c, true]; });
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      let typing = null;   // { stop: bool } while a text is being typed
      async function typeText(text, progress) {
        const job = typing = { stop: false };
        const chars = Array.from(text.replace(/\r\n?/g, '\n'));
        let skipped = 0;
        for (let i = 0; i < chars.length && !job.stop; i++) {
          const m = CHAR[chars[i]];
          if (!m) { skipped++; continue; }
          const [code, sh] = m;
          const shifted = code.startsWith('Key') ? sh !== caps : sh;   // Caps Lock (as set from this keyboard) flips letters
          if (shifted) send('ShiftLeft', true);
          send(code, true, shifted); send(code, false, shifted);
          if (shifted) send('ShiftLeft', false);
          progress && progress(i + 1, chars.length);
          await sleep(code === 'Enter' ? 60 : 15);
        }
        typing = null;
        return { skipped, stopped: job.stop };
      }

      const pd = document.createElement('dialog'); pd.id = 'oskPaste';
      pd.innerHTML = '<h3>Paste text into the console</h3><p>The text is typed as key presses (English keyboard layout, ASCII characters only).</p>' +
        '<textarea spellcheck="false" placeholder="Type or paste text here"></textarea>' +
        '<div class="acts"><span></span><button class="no">Cancel</button><button class="go">Type it</button></div>';
      opt.stage.appendChild(pd);   // inside the stage, so it also shows in full screen
      const ta = pd.querySelector('textarea'), info = pd.querySelector('.acts span'), go = pd.querySelector('.go');
      ta.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) go.click(); });
      ta.addEventListener('keyup', e => e.stopPropagation());
      pd.querySelector('.no').onclick = () => { if (typing) typing.stop = true; pd.close(); opt.focus(); };
      pd.oncancel = () => { if (typing) typing.stop = true; opt.focus(); };
      go.onclick = async () => {
        if (!ta.value || typing) return;
        go.disabled = true; ta.disabled = true;
        const r = await typeText(ta.value, (n, t) => { info.textContent = `Typing ${n} / ${t}`; });
        go.disabled = false; ta.disabled = false;
        if (r.stopped) { info.textContent = 'Stopped'; return; }
        info.textContent = '';
        pd.close(); opt.focus();
        if (r.skipped && opt.notice) opt.notice(`${r.skipped} character(s) skipped (not on an English keyboard)`);
      };
      async function paste() {
        info.textContent = ''; ta.value = '';
        pd.showModal(); ta.focus();
        try { const t = await navigator.clipboard.readText(); if (t && !ta.value) { ta.value = t; ta.select(); } } catch (e) { /* no clipboard permission: type or paste by hand */ }
      }

      // every open starts at the default spot (centered at the bottom of the console area), so a window
      // resize or a drag never leaves it out of sight; a resize while it is open does the same
      const place = () => Object.assign(box.style, { left: '', top: '', bottom: '', transform: '' });
      addEventListener('resize', () => { if (!box.hidden) place(); });
      document.addEventListener('fullscreenchange', () => { if (!box.hidden) place(); });

      return { toggle() { if (box.hidden) place(); box.hidden = !box.hidden; opt.focus(); }, tap, typeText, paste };
    },
  };
})();
