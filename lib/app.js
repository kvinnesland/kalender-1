import express from 'express';
import pg from 'pg';
import crypto from 'node:crypto';

const env = process.env;

// ---------- Konfig ----------
const DAYS_BACK = 3;    // dager bakover som vises i appen
const DAYS_AHEAD = 60;  // dager framover som vises i appen
const EDIT_BACK = 30;   // lengst tilbake man kan legge inn noe
const EDIT_AHEAD = 365; // lengst fram man kan legge inn noe
const SESSION_DAYS = 400; // "permanent" innlogging, fornyes mens appen er i bruk
const MAX_USERS = 5;
const SYNC_EVERY_MS = 30_000;
const SCOPES = 'openid email profile https://www.googleapis.com/auth/calendar.events';

// ALLOWED_EMAILS="a@gmail.com,b@bas.no" (maks 5)
const ALLOWED = new Set((env.ALLOWED_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
if (ALLOWED.size > MAX_USERS) console.warn(`ALLOWED_EMAILS har over ${MAX_USERS} adresser. Bare de ${MAX_USERS} første slipper inn.`);
const ALLOWED_LIST = [...ALLOWED].slice(0, MAX_USERS);
if (!ALLOWED_LIST.length) console.warn('ALLOWED_EMAILS er tom: ingen kan logge inn.');

// Serverless: én tilkobling per instans. Eget skjema holder tabellene adskilt fra andre apper i samme database.
const pool = new pg.Pool({
  connectionString: env.DATABASE_URL, max: 1, idleTimeoutMillis: 10000, connectionTimeoutMillis: 8000,
  options: '-c search_path=kalender,public',
});
const q = (text, params) => pool.query(text, params);

// ---------- Datoer (Europe/Oslo) ----------
const TZ = 'Europe/Oslo';
const osloToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date());
const addDays = (iso, n) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + n)).toISOString().slice(0, 10);
const osloParts = (isoDateTime) => {
  const s = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }).format(new Date(isoDateTime)); // "2026-12-25 14:30"
  return { day: s.slice(0, 10), time: s.slice(11, 16) };
};

// ---------- Database ----------
async function migrate() {
  await q(`CREATE SCHEMA IF NOT EXISTS kalender`);
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, google_sub TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      refresh_token TEXT, google_ok BOOLEAN NOT NULL DEFAULT false, last_sync TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, done BOOLEAN NOT NULL DEFAULT false,
      google_id TEXT, google_updated TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS events_user_day_idx ON events(user_id, day);
    CREATE UNIQUE INDEX IF NOT EXISTS events_google_idx ON events(user_id, google_id) WHERE google_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS lists (
      id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('shopping','checklist')), title TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE UNIQUE INDEX IF NOT EXISTS one_shopping_idx ON lists(user_id) WHERE kind='shopping';
    CREATE TABLE IF NOT EXISTS list_items (
      id SERIAL PRIMARY KEY, list_id INT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL, done BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
}
let readyP;
const ready = () => (readyP ||= migrate().catch((err) => { readyP = null; throw err; }));

// ---------- Hjelpere ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dayOk = (d) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || addDays(d, 0) !== d) return false;
  const t = osloToday();
  return d >= addDays(t, -EDIT_BACK) && d <= addDays(t, EDIT_AHEAD);
};

// Refresh-token lagres kryptert (AES-256-GCM) med nøkkel fra TOKEN_ENC_KEY.
const encKey = () => {
  if (!env.TOKEN_ENC_KEY) throw new Error('TOKEN_ENC_KEY er ikke satt');
  return crypto.createHash('sha256').update(env.TOKEN_ENC_KEY).digest();
};
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}
function decrypt(blob) {
  const [iv, tag, ct] = blob.split('.').map((s) => Buffer.from(s, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

const eventOut = (r) => ({ id: r.id, day: r.day, time: r.time, title: r.title, done: r.done, google: !!r.google_id });

// ---------- Google ----------
const origin = (req) => (env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const redirectUri = (req) => `${origin(req)}/api/auth/google/callback`;

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error_description || data.error || 'Google-feil'); e.code = data.error; throw e; }
  return data;
}

const accessCache = new Map(); // userId -> { token, exp } (per instans)
async function accessToken(user) {
  const c = accessCache.get(user.id);
  if (c && c.exp > Date.now() + 60_000) return c.token;
  if (!user.refresh_token || !user.google_ok) throw new Error('Google er ikke koblet til');
  try {
    const d = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(user.refresh_token) });
    accessCache.set(user.id, { token: d.access_token, exp: Date.now() + d.expires_in * 1000 });
    return d.access_token;
  } catch (err) {
    if (err.code === 'invalid_grant') { // trukket tilgang: be brukeren logge inn på nytt
      await q(`UPDATE users SET google_ok=false, refresh_token=NULL WHERE id=$1`, [user.id]);
      user.google_ok = false;
    }
    throw err;
  }
}

async function gcal(user, method, path, { query, body } = {}) {
  const url = new URL(`https://www.googleapis.com/calendar/v3/calendars/primary${path}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(user)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error?.message || `Google Kalender ${res.status}`); e.status = res.status; throw e;
  }
  return data;
}

function toGoogle(e) {
  if (!e.time) return { summary: e.title, start: { date: e.day }, end: { date: addDays(e.day, 1) } };
  const h = +e.time.slice(0, 2) + 1;
  const end = h > 23 ? '23:59' : `${String(h).padStart(2, '0')}${e.time.slice(2)}`;
  return {
    summary: e.title,
    start: { dateTime: `${e.day}T${e.time}:00`, timeZone: TZ },
    end: { dateTime: `${e.day}T${end}:00`, timeZone: TZ },
  };
}
function fromGoogle(g) {
  const title = clean(g.summary || '(uten tittel)', 120);
  if (g.start?.date) return { day: g.start.date, time: '', title };
  if (g.start?.dateTime) return { ...osloParts(g.start.dateTime), title };
  return null;
}

// Tovegs-synk mot primærkalenderen. Lokale endringer skyves med en gang; her hentes endringer fra Google
// (Google vinner), og lokale hendelser som ikke kom fram til Google skyves på nytt.
async function syncUser(user, force = false) {
  if (!user.google_ok) return { ok: false };
  if (!force && user.last_sync && Date.now() - new Date(user.last_sync).getTime() < SYNC_EVERY_MS) return { ok: true, skipped: true };
  const t = osloToday(), first = addDays(t, -DAYS_BACK), last = addDays(t, DAYS_AHEAD);

  for (const r of (await q(`SELECT * FROM events WHERE user_id=$1 AND google_id IS NULL AND day BETWEEN $2 AND $3`, [user.id, first, last])).rows) {
    const g = await gcal(user, 'POST', '/events', { body: toGoogle(r) });
    await q(`UPDATE events SET google_id=$1, google_updated=$2 WHERE id=$3`, [g.id, g.updated, r.id]);
  }

  const seen = new Set();
  let pageToken;
  do {
    const data = await gcal(user, 'GET', '/events', { query: {
      singleEvents: 'true', orderBy: 'startTime', maxResults: '250', showDeleted: 'false',
      timeMin: `${addDays(first, -1)}T00:00:00Z`, timeMax: `${addDays(last, 2)}T00:00:00Z`, ...(pageToken ? { pageToken } : {}),
    } });
    for (const g of data.items || []) {
      if (g.status === 'cancelled') continue;
      const e = fromGoogle(g);
      if (!e || e.day < first || e.day > last) continue;
      seen.add(g.id);
      await q(`INSERT INTO events(user_id,day,time,title,google_id,google_updated) VALUES($1,$2,$3,$4,$5,$6)
               ON CONFLICT (user_id, google_id) WHERE google_id IS NOT NULL DO UPDATE
               SET day=$2, time=$3, title=$4, google_updated=$6, updated_at=now()
               WHERE events.google_updated IS DISTINCT FROM $6`, [user.id, e.day, e.time, e.title, g.id, g.updated]);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  // Slettet i Google: fjern lokalt (bare innenfor vinduet vi har hentet)
  await q(`DELETE FROM events WHERE user_id=$1 AND google_id IS NOT NULL AND day BETWEEN $2 AND $3 AND NOT (google_id = ANY($4))`,
    [user.id, first, last, [...seen]]);
  await q(`UPDATE users SET last_sync=now() WHERE id=$1`, [user.id]);
  user.last_sync = new Date();
  return { ok: true };
}

// ---------- App ----------
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const o = req.get('origin');
    if (o) { try { if (new URL(o).host !== req.get('host')) return res.status(403).json({ error: 'Forbidden' }); } catch { return res.status(403).end(); } }
  }
  next();
});

app.get('/api/healthz', (req, res) => res.send('ok'));
app.use(wrap(async (req, res, next) => { await ready(); next(); }));

const cookieOpts = (req, maxAgeMs) => ({ httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge: maxAgeMs });
const getCookie = (req, name) => req.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];

async function auth(req, res, next) {
  const token = getCookie(req, 'cal_session');
  if (token) {
    const s = (await q(`SELECT s.token_hash, s.last_seen, u.* FROM sessions s JOIN users u ON u.id=s.user_id
                        WHERE s.token_hash=$1 AND s.expires_at > now()`, [sha(token)])).rows[0];
    if (s && ALLOWED.has(s.email)) {
      req.user = s; req.token = token;
      if (Date.now() - new Date(s.last_seen).getTime() > 86400_000) {
        await q(`UPDATE sessions SET last_seen=now(), expires_at=now() + interval '${SESSION_DAYS} days' WHERE token_hash=$1`, [s.token_hash]);
        res.cookie('cal_session', token, cookieOpts(req, SESSION_DAYS * 86400_000));
      }
      return next();
    }
    if (s) await q(`DELETE FROM sessions WHERE token_hash=$1`, [s.token_hash]); // fjernet fra tillatelseslisten
  }
  res.status(401).json({ error: 'Ikke innlogget' });
}

// ----- Innlogging med Google -----
app.get('/api/auth/google', wrap(async (req, res) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return res.status(500).send('Google-innlogging er ikke satt opp.');
  const state = crypto.randomBytes(24).toString('base64url');
  res.cookie('oauth_state', state, cookieOpts(req, 10 * 60_000));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  for (const [k, v] of Object.entries({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(req), response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  })) url.searchParams.set(k, v);
  res.redirect(url.toString());
}));

app.get('/api/auth/google/callback', wrap(async (req, res) => {
  const bad = (code) => res.redirect(`/?err=${code}`);
  const state = getCookie(req, 'oauth_state');
  res.clearCookie('oauth_state', { path: '/' });
  if (req.query.error) return bad('avbrutt');
  if (!state || state !== req.query.state || !req.query.code) return bad('feil');
  let d;
  try { d = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(req) }); }
  catch (err) { console.error('Google-token feilet:', err.message); return bad('feil'); }
  // id_token kom rett fra Googles token-endepunkt over TLS, så vi kan lese innholdet uten å verifisere signaturen.
  let p;
  try { p = JSON.parse(Buffer.from(d.id_token.split('.')[1], 'base64url').toString()); } catch { return bad('feil'); }
  const email = String(p.email || '').toLowerCase();
  if (p.aud !== env.GOOGLE_CLIENT_ID || !p.email_verified || !p.sub) return bad('feil');
  if (!ALLOWED_LIST.includes(email)) return bad('ikketilgang');
  const calendarOk = String(d.scope || '').includes('auth/calendar.events');
  const rt = d.refresh_token ? encrypt(d.refresh_token) : null;
  const u = (await q(
    `INSERT INTO users(google_sub,email,name,refresh_token,google_ok) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT (google_sub) DO UPDATE SET email=$2, name=$3,
       refresh_token=COALESCE($4, users.refresh_token), google_ok=($5 AND COALESCE($4, users.refresh_token) IS NOT NULL)
     RETURNING id`,
    [p.sub, email, clean(p.given_name || p.name || email.split('@')[0], 40), rt, calendarOk])).rows[0];
  accessCache.delete(u.id);
  const token = crypto.randomBytes(32).toString('base64url');
  await q(`INSERT INTO sessions(token_hash, user_id, expires_at) VALUES($1,$2, now() + interval '${SESSION_DAYS} days')`, [sha(token), u.id]);
  await q(`DELETE FROM sessions WHERE expires_at < now()`);
  res.cookie('cal_session', token, cookieOpts(req, SESSION_DAYS * 86400_000));
  res.redirect(calendarOk ? '/' : '/?err=kalender');
}));

app.post('/api/logout', wrap(auth), wrap(async (req, res) => {
  await q(`DELETE FROM sessions WHERE token_hash=$1`, [sha(req.token)]);
  res.clearCookie('cal_session', { path: '/' });
  res.json({ ok: true });
}));

app.get('/api/me', wrap(auth), (req, res) => {
  const t = osloToday();
  res.json({ name: req.user.name, email: req.user.email, google: req.user.google_ok, today: t, first: addDays(t, -DAYS_BACK), last: addDays(t, DAYS_AHEAD) });
});

// ----- Hendelser (rullerende vindu) -----
app.get('/api/events', wrap(auth), wrap(async (req, res) => {
  let warning = '';
  try { await syncUser(req.user, req.query.force === '1'); }
  catch (err) { console.error('Synk feilet:', err.message); warning = req.user.google_ok ? 'Kunne ikke synke med Google Kalender akkurat nå.' : 'Google Kalender er frakoblet. Logg inn på nytt.'; }
  const rows = (await q(`SELECT * FROM events WHERE user_id=$1 AND day >= $2 ORDER BY day, CASE WHEN time='' THEN 0 ELSE 1 END, time, id`,
    [req.user.id, addDays(osloToday(), -DAYS_BACK)])).rows;
  res.json({ events: rows.map(eventOut), warning });
}));

function parseEvent(b, partial = false) {
  const out = {};
  if (!partial || 'day' in b) { if (!dayOk(b.day)) return null; out.day = b.day; }
  if (!partial || 'title' in b) { out.title = clean(b.title, 120); if (!out.title) return null; }
  if (!partial || 'time' in b) { out.time = clean(b.time, 5); if (out.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(out.time)) return null; }
  if ('done' in b) out.done = !!b.done;
  return out;
}

// Skriver lokalt først, så til Google. Feiler Google, beholdes den lokale endringen og brukeren får en advarsel.
app.post('/api/events', wrap(auth), wrap(async (req, res) => {
  const e = parseEvent(req.body || {});
  if (!e) return res.status(400).json({ error: 'Ugyldig innhold' });
  let r = (await q(`INSERT INTO events(user_id,day,time,title,done) VALUES($1,$2,$3,$4,$5) RETURNING *`,
    [req.user.id, e.day, e.time, e.title, !!e.done])).rows[0];
  let warning = '';
  if (req.user.google_ok) {
    try {
      const g = await gcal(req.user, 'POST', '/events', { body: toGoogle(r) });
      r = (await q(`UPDATE events SET google_id=$1, google_updated=$2 WHERE id=$3 RETURNING *`, [g.id, g.updated, r.id])).rows[0];
    } catch (err) { console.error('Google-opprett feilet:', err.message); warning = 'Lagret, men ikke i Google Kalender ennå. Prøver igjen senere.'; }
  }
  res.status(201).json({ ...eventOut(r), warning });
}));

app.patch('/api/events/:id', wrap(auth), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const e = parseEvent(req.body || {}, true);
  if (!Number.isInteger(id) || !e || !Object.keys(e).length) return res.status(400).json({ error: 'Ugyldig innhold' });
  const cols = Object.keys(e);
  const sets = cols.map((c, i) => `${c}=$${i + 3}`).join(', ');
  let r = (await q(`UPDATE events SET ${sets}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [id, req.user.id, ...cols.map((c) => e[c])])).rows[0];
  if (!r) return res.status(404).json({ error: 'Finnes ikke' });
  let warning = '';
  if (r.google_id && cols.some((c) => c !== 'done')) {
    try {
      const g = await gcal(req.user, 'PATCH', `/events/${encodeURIComponent(r.google_id)}`, { body: toGoogle(r) });
      r = (await q(`UPDATE events SET google_updated=$1 WHERE id=$2 RETURNING *`, [g.updated, r.id])).rows[0];
    } catch (err) { console.error('Google-endring feilet:', err.message); warning = 'Endret her, men ikke i Google Kalender.'; }
  }
  res.json({ ...eventOut(r), warning });
}));

app.delete('/api/events/:id', wrap(auth), wrap(async (req, res) => {
  const r = (await q(`DELETE FROM events WHERE id=$1 AND user_id=$2 RETURNING *`, [Number(req.params.id), req.user.id])).rows[0];
  if (!r) return res.status(404).json({ error: 'Finnes ikke' });
  let warning = '';
  if (r.google_id) {
    try { await gcal(req.user, 'DELETE', `/events/${encodeURIComponent(r.google_id)}`); }
    catch (err) { if (err.status !== 404 && err.status !== 410) { console.error('Google-sletting feilet:', err.message); warning = 'Slettet her, men ikke i Google Kalender.'; } }
  }
  res.json({ ok: true, warning });
}));

// ----- Lister: handleliste (én per bruker) og sjekklister -----
async function listsFor(userId) {
  await q(`INSERT INTO lists(user_id,kind,title) VALUES($1,'shopping','Handleliste') ON CONFLICT DO NOTHING`, [userId]);
  const lists = (await q(`SELECT id,kind,title FROM lists WHERE user_id=$1 ORDER BY kind='shopping' DESC, id`, [userId])).rows;
  const items = (await q(`SELECT id,list_id,text,done FROM list_items WHERE user_id=$1 ORDER BY done, id`, [userId])).rows;
  return lists.map((l) => ({ ...l, items: items.filter((i) => i.list_id === l.id).map(({ id, text, done }) => ({ id, text, done })) }));
}
const ownList = async (userId, id) => (await q(`SELECT * FROM lists WHERE id=$1 AND user_id=$2`, [Number(id), userId])).rows[0];

app.get('/api/lists', wrap(auth), wrap(async (req, res) => res.json({ lists: await listsFor(req.user.id) })));

app.post('/api/lists', wrap(auth), wrap(async (req, res) => {
  const title = clean(req.body?.title, 80);
  if (!title) return res.status(400).json({ error: 'Ugyldig innhold' });
  if ((await q(`SELECT count(*)::int n FROM lists WHERE user_id=$1`, [req.user.id])).rows[0].n >= 50) return res.status(400).json({ error: 'For mange lister' });
  const r = (await q(`INSERT INTO lists(user_id,kind,title) VALUES($1,'checklist',$2) RETURNING id,kind,title`, [req.user.id, title])).rows[0];
  res.status(201).json({ ...r, items: [] });
}));

app.patch('/api/lists/:id', wrap(auth), wrap(async (req, res) => {
  const title = clean(req.body?.title, 80), l = await ownList(req.user.id, req.params.id);
  if (!l || l.kind === 'shopping') return res.status(404).json({ error: 'Finnes ikke' });
  if (!title) return res.status(400).json({ error: 'Ugyldig innhold' });
  await q(`UPDATE lists SET title=$1 WHERE id=$2`, [title, l.id]);
  res.json({ ok: true });
}));

app.delete('/api/lists/:id', wrap(auth), wrap(async (req, res) => {
  const l = await ownList(req.user.id, req.params.id);
  if (!l || l.kind === 'shopping') return res.status(404).json({ error: 'Finnes ikke' });
  await q(`DELETE FROM lists WHERE id=$1`, [l.id]);
  res.json({ ok: true });
}));

app.post('/api/lists/:id/items', wrap(auth), wrap(async (req, res) => {
  const l = await ownList(req.user.id, req.params.id), text = clean(req.body?.text, 200);
  if (!l) return res.status(404).json({ error: 'Finnes ikke' });
  if (!text) return res.status(400).json({ error: 'Ugyldig innhold' });
  if ((await q(`SELECT count(*)::int n FROM list_items WHERE list_id=$1`, [l.id])).rows[0].n >= 500) return res.status(400).json({ error: 'Listen er full' });
  const r = (await q(`INSERT INTO list_items(list_id,user_id,text) VALUES($1,$2,$3) RETURNING id,text,done`, [l.id, req.user.id, text])).rows[0];
  res.status(201).json(r);
}));

app.post('/api/lists/:id/clear-done', wrap(auth), wrap(async (req, res) => {
  const l = await ownList(req.user.id, req.params.id);
  if (!l) return res.status(404).json({ error: 'Finnes ikke' });
  await q(`DELETE FROM list_items WHERE list_id=$1 AND done`, [l.id]);
  res.json({ ok: true });
}));

app.patch('/api/items/:id', wrap(auth), wrap(async (req, res) => {
  const sets = [], vals = [Number(req.params.id), req.user.id];
  if ('done' in (req.body || {})) { vals.push(!!req.body.done); sets.push(`done=$${vals.length}`); }
  if ('text' in (req.body || {})) { const t = clean(req.body.text, 200); if (!t) return res.status(400).json({ error: 'Ugyldig innhold' }); vals.push(t); sets.push(`text=$${vals.length}`); }
  if (!sets.length) return res.status(400).json({ error: 'Ugyldig innhold' });
  const r = (await q(`UPDATE list_items SET ${sets.join(', ')} WHERE id=$1 AND user_id=$2 RETURNING id,text,done`, vals)).rows[0];
  if (!r) return res.status(404).json({ error: 'Finnes ikke' });
  res.json(r);
}));

app.delete('/api/items/:id', wrap(auth), wrap(async (req, res) => {
  const r = await q(`DELETE FROM list_items WHERE id=$1 AND user_id=$2`, [Number(req.params.id), req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Finnes ikke' });
  res.json({ ok: true });
}));

app.use((req, res) => res.status(404).json({ error: 'Ikke funnet' }));
app.use((err, req, res, next) => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'Noe gikk galt' });
});

export default app;
