// Power menu for the console viewers' top bar (same actions and confirmation as the main page).
// POWER.init({ after: <element to put the menu after>, focus() }). Talks to /__power on the console proxy.
(function () {
  const ITEMS = [['on', 'Power on'], ['shutdown', 'Graceful shutdown'], ['restart', 'Graceful restart'], '-',
                 ['off', 'Force off', 1], ['reset', 'Force restart', 1], ['cycle', 'Power cycle', 1]];
  const CSS = `
  header h1 { margin:0 !important; }
  #pwr { position:relative; margin-right:auto; display:flex; align-items:center; gap:8px; }
  #pwr .pill { padding:2px 8px; border-radius:10px; font-size:12px; border:1px solid #2b3240; color:#8c95a8; }
  #pwr .pill.On { color:#16a34a; border-color:#16a34a; } #pwr .pill.Off { color:#d97706; border-color:#d97706; }
  #pwrMenu { position:absolute; top:36px; left:0; z-index:60; min-width:190px; padding:4px; background:#1b2029; border:1px solid #2b3240;
    border-radius:8px; box-shadow:0 8px 24px #0006; display:none; }
  #pwrMenu button { display:block; width:100%; height:32px; text-align:left; border:0; background:transparent; }
  #pwrMenu button:hover { background:#12151c; }
  #pwrMenu .danger { color:#dc2626; }
  #pwrMenu hr { border:0; border-top:1px solid #2b3240; margin:4px 0; }
  #pwrAsk { border:1px solid #2b3240; border-radius:10px; background:#1b2029; color:#e6e9ef; padding:20px; width:400px; }
  #pwrAsk::backdrop { background:rgba(0,0,0,.5); }
  #pwrAsk h3 { margin:0 0 8px; font-size:16px; } #pwrAsk p { margin:0; color:#8c95a8; }
  #pwrAsk .acts { display:flex; justify-content:flex-end; gap:8px; margin-top:14px; }
  #pwrAsk .yes { background:#2563eb; border-color:#2563eb; color:#fff; } #pwrAsk .yes.danger { background:#dc2626; border-color:#dc2626; }
  #pwrToast { position:fixed; bottom:20px; right:20px; z-index:70; padding:10px 16px; border-radius:8px; background:#1b2029;
    border:1px solid #2b3240; display:none; max-width:420px; }
  #pwrToast.bad { border-color:#dc2626; color:#dc2626; }`;

  window.POWER = {
    init(opt) {
      const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      const w = document.createElement('div'); w.id = 'pwr';
      w.innerHTML = '<span class="pill" id="pwrState">...</span><button id="pwrBtn">Power &#9662;</button><div id="pwrMenu"></div>';
      opt.after.insertAdjacentElement('afterend', w);
      const dlg = document.createElement('dialog'); dlg.id = 'pwrAsk';
      dlg.innerHTML = '<h3></h3><p></p><div class="acts"><button class="no">Cancel</button><button class="yes">Confirm</button></div>';
      document.body.appendChild(dlg);
      const toastEl = document.createElement('div'); toastEl.id = 'pwrToast'; document.body.appendChild(toastEl);
      const menu = w.querySelector('#pwrMenu'), pill = w.querySelector('#pwrState');
      const name = document.querySelector('header h1').textContent;
      const focus = () => opt.focus && opt.focus();

      const toast = (m, bad) => { toastEl.textContent = m; toastEl.className = bad ? 'bad' : ''; toastEl.style.display = 'block';
        clearTimeout(toast.t); toast.t = setTimeout(() => { toastEl.style.display = 'none'; }, 4000); };
      const show = p => { pill.textContent = p || '?'; pill.className = 'pill ' + (p || ''); };
      const call = async body => {
        const r = await fetch('/__power', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
                                               : { cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
        return j;
      };
      const refresh = () => call().then(j => show(j.power)).catch(() => show(null));
      refresh(); setInterval(refresh, 15000);

      const ask = (label, danger) => new Promise(res => {
        dlg.querySelector('h3').textContent = name;
        dlg.querySelector('p').textContent = `Power action "${label}" will be sent to this server. Continue?`;
        const yes = dlg.querySelector('.yes'); yes.textContent = label; yes.classList.toggle('danger', !!danger);
        const done = v => { dlg.close(); res(v); };
        yes.onclick = () => done(true); dlg.querySelector('.no').onclick = () => done(false);
        dlg.oncancel = () => res(false);
        dlg.showModal(); (danger ? dlg.querySelector('.no') : yes).focus();
      });

      menu.innerHTML = ITEMS.map(i => i === '-' ? '<hr>' :
        `<button data-v="${i[0]}"${i[2] ? ' class="danger"' : ''}>${i[1]}</button>`).join('');
      const close = () => { menu.style.display = 'none'; };
      w.querySelector('#pwrBtn').onclick = e => { e.stopPropagation(); menu.style.display = menu.style.display === 'block' ? 'none' : 'block'; };
      document.addEventListener('click', e => { if (!e.target.closest('#pwr')) close(); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
      menu.addEventListener('click', async e => {
        const b = e.target.closest('button[data-v]'); if (!b) return;
        close();
        const label = b.textContent, v = b.dataset.v;
        const ok = await ask(label, v !== 'on');
        if (ok) {
          try { await call({ action: v }); toast(`${label} sent`); setTimeout(refresh, 3000); setTimeout(refresh, 10000); }
          catch (err) { toast(err.message, true); }
        }
        focus();
      });
    },
  };
})();
