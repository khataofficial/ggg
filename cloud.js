
// My Khata - Login-free local mode, WhatsApp share, PWA
// script.js loads after this file.

(function () {
  const ls = localStorage;

  const p = (new URLSearchParams(location.search).get('p') || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 12);

  const sfx = p ? '-' + p : '';
  const KEY = 'khata-data' + sfx;
  const K = n => 'kh_' + n + sfx;

  let booted = false;

  function emit() {
    try {
      window.dispatchEvent(new Event('khata-sync'));
    } catch (e) {}
  }

  function boot() {
    if (booted) return;
    booted = true;

    const s = document.createElement('script');
    s.src = 'script.js';
    s.onerror = () => {
      booted = false;
      console.error('My Khata: script.js load nahi hui.');
    };

    document.body.appendChild(s);
  }

  // ---------- Cloud share sync (login hone par) ----------
  // Sirf naam, stock aur bechne ka rate bheja jata hai. Cost price kabhi nahi jata.
  let syncT = null;

  function queueSync() {
    const tok = ls.getItem('kh_token');
    if (!tok) return;
    clearTimeout(syncT);
    syncT = setTimeout(async () => {
      const d = read();
      if (!d || !d.shop) return;
      const products = (d.inventory || []).map(x => ({ name: x.name, qty: x.qty, price: x.sellRate }));
      try {
        await fetch('api/sync', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ shopName: d.shop.shopName || d.shop.ownerName || '', products })
        });
      } catch (e) {}
    }, 1500);
  }

  // ---------- Local data helpers ----------

  function read() {
    try {
      return JSON.parse(ls.getItem(KEY));
    } catch (e) {
      return null;
    }
  }

  // ---------- Local lock password (opens locked customers) ----------
  // Saved only on this device (hashed). No login, no server.

  async function hash(pw) {
    const d = new TextEncoder().encode('kh:' + pw);
    try {
      if (window.crypto && crypto.subtle) {
        const h = await crypto.subtle.digest('SHA-256', d);
        return Array.from(new Uint8Array(h))
          .map(x => x.toString(16).padStart(2, '0')).join('');
      }
    } catch (e) {}
    let x = 5381;
    for (const ch of d) x = ((x << 5) + x + ch) >>> 0;
    return 'f' + x;
  }

  const api = {
    email: '',
    guest: false,

    syncOn() { return false; },

    status() {
      return { state: 'local', label: 'Data isi device par save hai' };
    },

    push() { emit(); queueSync(); },

    hasPw() { return !!ls.getItem(K('lockpw')); },

    // true = correct, false = wrong, null = password not set yet
    async verifyPw(pw) {
      const saved = ls.getItem(K('lockpw'));
      if (!saved) return null;
      return (await hash(String(pw || ''))) === saved;
    },

    async changePw(newPw, curPw) {
      const saved = ls.getItem(K('lockpw'));
      if (saved && (await hash(String(curPw || ''))) !== saved) {
        return { ok: false, msg: 'Current password galat hai.' };
      }
      if (!newPw || String(newPw).length < 4) {
        return { ok: false, msg: 'Password kam az kam 4 characters ka ho.' };
      }
      ls.setItem(K('lockpw'), await hash(String(newPw)));
      return { ok: true, msg: 'Lock password save ho gaya.' };
    },

    // ---------- WhatsApp sharing ----------

    wa(c, bal, shop) {
      let ph = (c.phone || '').replace(/\D/g, '');

      if (ph.startsWith('0')) {
        ph = '92' + ph.slice(1);
      }

      const R = n =>
        'Rs ' + Math.round(n).toLocaleString('en-US');

      const D = ms =>
        new Date(ms).toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric'
        });

      const E = (c.entries || [])
        .slice()
        .sort((a, b) => a.time - b.time);

      let paid = 0;
      let credit = 0;

      const L = E.map(x => {
        if (x.type === 'item') {
          credit += x.total;

          return D(x.time) + ': ' +
            x.item + ' ' +
            x.qty + ' x ' +
            R(x.rate) + ' = ' +
            R(x.total);
        }

        paid += x.amount;

        return D(x.time) +
          ': Payment mili ' +
          R(x.amount);
      });

      const head =
        'Assalam o Alaikum ' + c.name + ',\n' +
        shop + ' ka poora hisab:\n' +
        '-----------------\n';

      const foot =
        '-----------------\n' +
        'Kul udhaar: ' + R(credit) + '\n' +
        'Payment mili: ' + R(paid) + '\n' +
        '*Baqaya: ' + R(bal) + '*';

      let lines = L;
      let note = '';

      const build = () =>
        head +
        note +
        lines.join('\n') +
        (lines.length ? '\n' : '') +
        foot;

      while (
        lines.length > 1 &&
        encodeURIComponent(build()).length > 6500
      ) {
        lines = lines.slice(1);

        note =
          '(Purani ' +
          (L.length - lines.length) +
          ' entries chhodi gayi, baqaya poora sahi hai)\n';
      }

      if (!ph) {
        alert('Customer ka phone number mojood nahi hai.');
        return;
      }

      window.open(
        'https://wa.me/' + ph + '?text=' +
        encodeURIComponent(build()),
        '_blank'
      );
    }
  };

  window.__ks = api;

  // ---------- Online/offline status ----------

  window.addEventListener('online', emit);
  window.addEventListener('offline', emit);

  // ---------- PWA: service worker and install ----------

  function pill(txt, fn) {
    const old = document.getElementById('kh-pill');
    if (old) old.remove();

    const b = document.createElement('div');
    b.id = 'kh-pill';

    b.style.cssText =
      'position:fixed;right:14px;' +
      'bottom:calc(14px + env(safe-area-inset-bottom,0px));' +
      'z-index:9997;background:#111;color:#fff;' +
      'border-radius:999px;padding:10px 14px;' +
      'font:600 13px Inter,sans-serif;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.3);' +
      'display:flex;gap:10px;align-items:center;max-width:90vw';

    b.innerHTML =
      '<span style="cursor:pointer"></span>' +
      '<span style="opacity:.6;cursor:pointer">✕</span>';

    b.firstChild.textContent = txt;

    b.firstChild.onclick = () => {
      if (fn) fn();
      b.remove();
    };

    b.lastChild.onclick = () => b.remove();

    document.body.appendChild(b);
  }

  const standalone =
    matchMedia('(display-mode: standalone)').matches ||
    navigator.standalone;

  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller;

    navigator.serviceWorker
      .register('service-worker.js')
      .catch(() => {});

    navigator.serviceWorker.addEventListener(
      'controllerchange',
      () => {
        if (had) {
          pill(
            '🔄 Naya version tayyar — Refresh karein',
            () => location.reload()
          );
        }
      }
    );
  }

  let dip = null;

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    dip = e;

    if (!standalone && !ls.getItem('kh_noinst')) {
      setTimeout(() => {
        pill('📲 App install karein', async () => {
          if (!dip) return;

          dip.prompt();
          await dip.userChoice;
          dip = null;
        });
      }, 4000);
    }
  });

  window.addEventListener('appinstalled', () => {
    const p2 = document.getElementById('kh-pill');
    if (p2) p2.remove();
  });

  if (
    !standalone &&
    /iphone|ipad|ipod/i.test(navigator.userAgent) &&
    !ls.getItem('kh_ios')
  ) {
    setTimeout(() => {
      pill(
        '📲 Install: Share ⬆️ → Add to Home Screen',
        () => ls.setItem('kh_ios', '1')
      );
    }, 5000);
  }

  // ---------- Start app directly: no login ----------

  async function start() {
    boot();
    emit();
  }

  start();

})();
