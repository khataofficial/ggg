// My Khata - backend
// Node 18+ · koi npm package nahi chahiye
//
//   node server.js        -> http://localhost:8080
//   npm test              -> automated tests
//
// Environment (sab optional):
//   PORT         8080
//   DATA_DIR     ./data           data.json yahan save hota hai
//   DEFAULT_CC   PK               agar IP location na mile to yeh country
//   GEO_URL      https://ipapi.co/{ip}/json/
//   TRUST_PROXY  0                1 sirf tab jab reverse proxy (Render, nginx...) ke peechhe ho

'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);
const DAY = 24 * 60 * 60 * 1000;

const LIMITS = {
  maxBody: 1_000_000,        // 1 MB
  maxProducts: 2000,
  authPerWindow: 30,         // register + login: ek IP par 15 minute mein
  authWindow: 15 * 60 * 1000,
  lockFails: 5,              // itni galat koshishon ke baad account lock
  lockMs: 15 * 60 * 1000,
  sessionMs: 90 * DAY
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};
const NOT_PUBLIC = new Set(['server.js', 'package.json', 'package-lock.json']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Helpers ----------

const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const num = v => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), 1e9) : 0;
};

// "pk001", "PK-1", " pk 001 " -> "PK 001"
function normUser(raw) {
  const m = String(raw ?? '').trim().toUpperCase().match(/^([A-Z]{2})[\s-]*(\d{1,4})$/);
  return m ? `${m[1]} ${m[2].padStart(3, '0')}` : null;
}

// Do points ke beech distance (km)
function km(a, b) {
  if ([a.lat, a.lng, b.lat, b.lng].some(v => v == null)) return null;
  const r = x => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 +
            Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

const isPrivateIp = ip => !ip || /^(::1$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd])/i.test(ip);

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > LIMITS.maxBody) {
        reject(new HttpError(413, 'Data bahut bada hai.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!size) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' ? v : {});
      } catch {
        reject(new HttpError(400, 'JSON galat hai.'));
      }
    });
    req.on('error', reject);
  });
}

async function verifyPassword(pw, user) {
  const h = await scrypt(pw, user.salt, 64);
  return crypto.timingSafeEqual(h, Buffer.from(user.pass, 'hex'));
}

// IP -> location (country, city, lat/lng). 24 ghante cache. Lookup fail ho to defaultCC.
function makeGeo({ url, defaultCC }) {
  const cache = new Map();
  const fallback = () => ({ cc: defaultCC, city: '', country: '', lat: null, lng: null });
  return async function geo(ip) {
    if (isPrivateIp(ip)) return fallback();
    const hit = cache.get(ip);
    if (hit && hit.until > Date.now()) return hit.value;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    try {
      const res = await fetch(url.replace('{ip}', encodeURIComponent(ip)), { signal: ctl.signal });
      const j = await res.json();
      if (j && j.country_code) {
        const value = {
          cc: j.country_code,
          city: j.city || '',
          country: j.country_name || '',
          lat: j.latitude ?? null,
          lng: j.longitude ?? null
        };
        cache.set(ip, { value, until: Date.now() + DAY });
        return value;
      }
    } catch {
      /* network ya limit ka masla: fallback use hoga, cache nahi hoga */
    } finally {
      clearTimeout(timer);
    }
    return fallback();
  };
}

// ---------- Data store: ek JSON file, atomic likhai (tmp file -> rename) ----------

class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 2, users: {}, counters: {}, sessions: {} };
    this.dirty = false;
    this.timer = null;
    this.chain = Promise.resolve();
  }

  load() {
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      /* pehli dafa: file abhi nahi hai */
    }
  }

  touch() {
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    this.chain = this.chain
      .then(async () => {
        if (!this.dirty) return;
        this.dirty = false;
        await fsp.mkdir(path.dirname(this.file), { recursive: true });
        const tmp = this.file + '.tmp';
        await fsp.writeFile(tmp, JSON.stringify(this.data));
        await fsp.rename(tmp, this.file);
      })
      .catch(err => console.error('Data save nahi hua:', err.message));
    return this.chain;
  }
}

// ---------- App ----------

function createApp(opts = {}) {
  const root = opts.root || __dirname;
  const store = new Store(opts.dbFile || path.join(root, 'data', 'data.json'));
  store.load();
  const d = store.data;
  const geo = opts.geo || makeGeo({
    url: opts.geoUrl || 'https://ipapi.co/{ip}/json/',
    defaultCC: opts.defaultCC || 'PK'
  });
  const trustProxy = !!opts.trustProxy;
  const hits = new Map();

  const clientIp = req => {
    const fwd = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    return (fwd || req.socket.remoteAddress || '').replace('::ffff:', '');
  };

  function allowAuth(ip) {
    const now = Date.now();
    const e = hits.get(ip);
    if (!e || e.reset < now) {
      hits.set(ip, { n: 1, reset: now + LIMITS.authWindow });
      return true;
    }
    e.n += 1;
    return e.n <= LIMITS.authPerWindow;
  }

  // Token browser ko jata hai, server par sirf uska hash rehta hai
  function issue(username) {
    const token = crypto.randomBytes(32).toString('hex');
    d.sessions[hashToken(token)] = { u: username, exp: Date.now() + LIMITS.sessionMs };
    store.touch();
    return token;
  }

  function authUser(req) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    if (!m) return null;
    const key = hashToken(m[1]);
    const s = d.sessions[key];
    if (!s) return null;
    if (s.exp < Date.now()) {
      delete d.sessions[key];
      store.touch();
      return null;
    }
    return d.users[s.u] || null;
  }

  // Public info: password, salt, lat/lng aur cost price kabhi bahar nahi jate
  const pub = u => ({
    username: u.username,
    shopName: u.shopName || u.username,
    city: u.city,
    country: u.country,
    products: u.products.length,
    updatedAt: u.updatedAt
  });

  async function api(req, res, url) {
    const p = url.pathname;
    const ip = clientIp(req);

    if (req.method === 'GET' && p === '/api/health') {
      return send(res, 200, { ok: true, shops: Object.keys(d.users).length, uptime: Math.round(process.uptime()) });
    }

    // Naya account. Username IP ke country code se khud banta hai: PK 001, PK 002 ...
    if (req.method === 'POST' && p === '/api/register') {
      if (!allowAuth(ip)) throw new HttpError(429, 'Bohat zyada koshish. Thodi dair baad try karein.');
      const b = await readJson(req);
      const pw = String(b.password ?? '');
      if (pw.length < 6 || pw.length > 200) throw new HttpError(400, 'Password 6 se 200 characters ka ho.');

      const g = await geo(ip);
      const n = (d.counters[g.cc] || 0) + 1;
      d.counters[g.cc] = n;
      const username = `${g.cc} ${String(n).padStart(3, '0')}`;
      const salt = crypto.randomBytes(16).toString('hex');
      d.users[username] = {
        username,
        salt,
        pass: (await scrypt(pw, salt, 64)).toString('hex'),
        shopName: '',
        products: [],
        updatedAt: 0,
        city: g.city,
        country: g.country,
        lat: g.lat,
        lng: g.lng,
        fails: 0,
        lockUntil: 0,
        createdAt: Date.now()
      };
      store.touch();
      return send(res, 201, { username, token: issue(username) });
    }

    if (req.method === 'POST' && p === '/api/login') {
      if (!allowAuth(ip)) throw new HttpError(429, 'Bohat zyada koshish. Thodi dair baad try karein.');
      const b = await readJson(req);
      const u = normUser(b.username);
      const user = u ? d.users[u] : null;
      if (user && user.lockUntil > Date.now()) {
        throw new HttpError(429, '5 galat koshishen. 15 minute baad dobara try karein.');
      }
      const ok = user && (await verifyPassword(String(b.password ?? ''), user));
      if (!ok) {
        if (user) {
          user.fails = (user.fails || 0) + 1;
          if (user.fails >= LIMITS.lockFails) {
            user.lockUntil = Date.now() + LIMITS.lockMs;
            user.fails = 0;
          }
          store.touch();
        }
        throw new HttpError(401, 'Username ya password galat hai.');
      }
      user.fails = 0;
      store.touch();
      return send(res, 200, { username: user.username, token: issue(user.username) });
    }

    if (req.method === 'GET' && p === '/api/me') {
      const user = authUser(req);
      if (!user) throw new HttpError(401, 'Pehle login karein.');
      return send(res, 200, {
        username: user.username,
        shopName: user.shopName,
        products: user.products.length,
        updatedAt: user.updatedAt
      });
    }

    // App se products sync (login ke baad). Sirf naam, stock aur bechne ka rate.
    if (req.method === 'PUT' && p === '/api/sync') {
      const user = authUser(req);
      if (!user) throw new HttpError(401, 'Pehle login karein.');
      const b = await readJson(req);
      const list = Array.isArray(b.products) ? b.products.slice(0, LIMITS.maxProducts) : [];
      user.shopName = str(b.shopName, 60);
      user.products = list
        .map(x => ({ name: str(x && x.name, 80), qty: num(x && x.qty), price: num(x && x.price) }))
        .filter(x => x.name);
      user.updatedAt = Date.now();
      store.touch();
      return send(res, 200, { ok: true, count: user.products.length, updatedAt: user.updatedAt });
    }

    // Customer page ke liye: ek shop ki products list
    const shop = /^\/api\/shop\/([^/]+)$/.exec(p);
    if (req.method === 'GET' && shop) {
      let raw;
      try {
        raw = decodeURIComponent(shop[1]);
      } catch {
        throw new HttpError(400, 'Username galat hai.');
      }
      const user = d.users[normUser(raw)];
      if (!user) throw new HttpError(404, 'Shop nahi mila.');
      return send(res, 200, { ...pub(user), products: user.products });
    }

    // Sab stores. Aap ke IP ke hisab se sab se kareeb upar.
    if (req.method === 'GET' && p === '/api/stores') {
      const me = await geo(ip);
      const stores = Object.values(d.users)
        .map(u => ({ ...pub(u), distanceKm: km(me, u) }))
        .sort((a, b) =>
          (a.distanceKm == null) - (b.distanceKm == null) ||
          (a.distanceKm || 0) - (b.distanceKm || 0) ||
          a.username.localeCompare(b.username));
      return send(res, 200, { you: { city: me.city, country: me.country }, total: stores.length, stores });
    }

    throw new HttpError(404, 'Ye route mojood nahi.');
  }

  // Frontend files (index.html, customer.html, login.html, script.js, css, icons).
  // Sirf project ki top-level files; server.js, package.json aur data kabhi nahi.
  function serveStatic(res, pathname) {
    let name;
    try {
      name = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    } catch {
      throw new HttpError(400, 'URL galat hai.');
    }
    const ext = path.extname(name).toLowerCase();
    const allowed = TYPES[ext] && !/[/\\]/.test(name) && !name.startsWith('.') && !NOT_PUBLIC.has(name);
    if (!allowed) throw new HttpError(404, 'Not found');
    fs.readFile(path.join(root, name), (err, buf) => {
      if (err) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[ext], 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method allowed nahi.');
      return serveStatic(res, url.pathname);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message });
      console.error(err);
      return send(res, 500, { error: 'Server mein masla hai.' });
    }
  });

  async function close() {
    await new Promise(resolve => {
      server.close(resolve);
      if (server.closeAllConnections) server.closeAllConnections();
    });
    await store.flush();
  }

  return { server, store, close };
}

module.exports = { createApp, normUser, km };

// ---------- Start ----------

if (require.main === module) {
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const app = createApp({
    dbFile: path.join(dataDir, 'data.json'),
    defaultCC: process.env.DEFAULT_CC || 'PK',
    geoUrl: process.env.GEO_URL,
    trustProxy: process.env.TRUST_PROXY === '1'
  });
  const port = Number(process.env.PORT) || 8080;
  app.server.listen(port, () => {
    console.log(`My Khata chal raha hai: http://localhost:${port}`);
    console.log(`Data folder: ${dataDir}`);
  });
  const shutdown = async () => {
    console.log('Band ho raha hai, data save ho raha hai...');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
