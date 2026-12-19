'use strict';
// Shared building blocks: config, database, router, live streams, helpers.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const PROD = process.env.NODE_ENV === 'production';
const list = (v, d = '') => (v ?? d).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

let SECRET = process.env.SECRET;
if (!SECRET) {
  const f = path.join(DATA_DIR, 'secret.key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  SECRET = fs.readFileSync(f, 'utf8').trim();
}

const config = {
  port: +process.env.PORT || 3000,
  prod: PROD,
  collegeName: process.env.COLLEGE_NAME || 'Our Medical College',
  domains: list(process.env.COLLEGE_DOMAINS, 'demo.edu'),
  adminEmails: list(process.env.ADMIN_EMAILS, PROD ? '' : 'admin@demo.edu'),
  showCode: process.env.DEV_SHOW_CODE ? process.env.DEV_SHOW_CODE === '1' : !PROD,
  resendKey: process.env.RESEND_API_KEY || '',
  mailFrom: process.env.MAIL_FROM || '',
  blockedWords: list(process.env.BLOCKED_WORDS),
  dmDays: +process.env.DM_RETENTION_DAYS || 30,
  roomDays: +process.env.ROOM_RETENTION_DAYS || 14,
  autoHideAt: 3, // distinct reporters before content is hidden pending review
  autoSuspendAt: 4, // distinct reporters on one user in 24h before an automatic 24h pause
};

// ---------- database ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'campus.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, avatar TEXT, role TEXT DEFAULT 'student',
  gender TEXT DEFAULT 'hidden', year INTEGER, created_at INTEGER, last_seen INTEGER DEFAULT 0,
  banned_until INTEGER DEFAULT 0, ban_reason TEXT, name_changed_at INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0);
-- Only a one-way hash of the email is stored. It lets a returning student sign in and lets bans stick.
CREATE TABLE IF NOT EXISTS email_links(email_hash TEXT PRIMARY KEY, user_id TEXT);
CREATE TABLE IF NOT EXISTS otps(email_hash TEXT PRIMARY KEY, code_hash TEXT, expires INTEGER, attempts INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT, created_at INTEGER, expires INTEGER);
CREATE TABLE IF NOT EXISTS blocks(blocker TEXT, blocked TEXT, created_at INTEGER, PRIMARY KEY(blocker, blocked));
CREATE TABLE IF NOT EXISTS reports(
  id INTEGER PRIMARY KEY AUTOINCREMENT, reporter TEXT, type TEXT, target_id TEXT, target_user TEXT, reason TEXT,
  evidence TEXT, status TEXT DEFAULT 'open', resolution TEXT, resolved_by TEXT, created_at INTEGER, resolved_at INTEGER);
CREATE INDEX IF NOT EXISTS ix_reports_target ON reports(type, target_id, status);
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT, body TEXT, tag TEXT, created_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS post_reactions(post_id INTEGER, user_id TEXT, emoji TEXT, PRIMARY KEY(post_id, user_id));
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, parent_id INTEGER, author TEXT, body TEXT, created_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_comments_post ON comments(post_id);
CREATE TABLE IF NOT EXISTS compliments(id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT, to_label TEXT, body TEXT, created_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS compliment_likes(cid INTEGER, user_id TEXT, PRIMARY KEY(cid, user_id));
CREATE TABLE IF NOT EXISTS polls(id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT, question TEXT, created_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS poll_options(id INTEGER PRIMARY KEY AUTOINCREMENT, poll_id INTEGER, text TEXT);
CREATE TABLE IF NOT EXISTS poll_votes(poll_id INTEGER, user_id TEXT, option_id INTEGER, PRIMARY KEY(poll_id, user_id));
CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, name TEXT, description TEXT, emoji TEXT, builtin INTEGER DEFAULT 0, created_by TEXT, created_at INTEGER, sort INTEGER DEFAULT 100, note TEXT, hidden INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS room_messages(id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT, author TEXT, body TEXT, created_at INTEGER, hidden INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_roommsg ON room_messages(room_id, id);
CREATE TABLE IF NOT EXISTS convs(id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT, b TEXT, created_at INTEGER, last_at INTEGER, read_a INTEGER DEFAULT 0, read_b INTEGER DEFAULT 0, UNIQUE(a, b));
CREATE TABLE IF NOT EXISTS dm_messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conv_id INTEGER, sender TEXT, body TEXT, created_at INTEGER, deleted INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_dm ON dm_messages(conv_id, id);
CREATE TABLE IF NOT EXISTS dm_reactions(msg_id INTEGER, user_id TEXT, emoji TEXT, PRIMARY KEY(msg_id, user_id));
CREATE TABLE IF NOT EXISTS admin_log(id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id TEXT, action TEXT, target TEXT, detail TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS stats_daily(day TEXT, key TEXT, n INTEGER DEFAULT 0, PRIMARY KEY(day, key));
`);

const stmtCache = new Map();
const st = (sql) => {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
};
const get = (sql, ...p) => st(sql).get(...p);
const all = (sql, ...p) => st(sql).all(...p);
const run = (sql, ...p) => st(sql).run(...p);
const tx = (fn) => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};

// ---------- small helpers ----------
const now = () => Date.now();
const rid = (n = 10) => crypto.randomBytes(n).toString('hex').slice(0, n);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest();
const hmacHex = (s) => hmac(s).toString('hex');
const day = (t = now()) => new Date(t).toISOString().slice(0, 10);
const bump = (key, n = 1) => run('INSERT INTO stats_daily(day,key,n) VALUES(?,?,?) ON CONFLICT(day,key) DO UPDATE SET n=n+?', day(), key, n, n);

class HttpError extends Error {
  constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; }
}
const err = (status, msg, extra) => new HttpError(status, msg, extra);

// ---------- anonymous names, avatars ----------
const ADJ = ['Silent', 'Gentle', 'Curious', 'Sleepy', 'Brave', 'Cosmic', 'Mellow', 'Witty', 'Quiet', 'Sunny', 'Midnight', 'Cozy', 'Lucky', 'Dreamy', 'Swift', 'Calm', 'Hidden', 'Golden', 'Misty', 'Velvet', 'Kind', 'Wandering', 'Lunar', 'Spicy'];
const ANI = [['Otter', '🦦'], ['Fox', '🦊'], ['Panda', '🐼'], ['Owl', '🦉'], ['Koala', '🐨'], ['Dolphin', '🐬'], ['Falcon', '🦅'], ['Tiger', '🐯'], ['Penguin', '🐧'], ['Rabbit', '🐰'], ['Whale', '🐳'], ['Lynx', '🐱'], ['Raven', '🐦'], ['Turtle', '🐢'], ['Wolf', '🐺'], ['Hedgehog', '🦔'], ['Moth', '🦋'], ['Seal', '🦭'], ['Llama', '🦙'], ['Octopus', '🐙'], ['Sloth', '🦥'], ['Peacock', '🦚'], ['Frog', '🐸'], ['Bee', '🐝']];
function randomName() {
  const a = ADJ[crypto.randomInt(ADJ.length)], b = ANI[crypto.randomInt(ANI.length)][0];
  return a + b + crypto.randomInt(10, 100);
}
function randomAvatar() {
  return ANI[crypto.randomInt(ANI.length)][1] + ',' + crypto.randomInt(0, 360);
}
// A throw-away identity that is stable inside one scope (one post, one chat) but cannot be linked across scopes.
function aliasFor(uid, scope) {
  const h = hmac('alias:' + scope + ':' + uid);
  const ani = ANI[h[1] % ANI.length];
  return { name: ADJ[h[0] % ADJ.length] + ' ' + ani[0], avatar: ani[1] + ',' + Math.floor((h[2] * 360) / 256) };
}
const pubUser = (u) => ({ id: u.id, name: u.name, avatar: u.avatar });
const getUser = (id) => get('SELECT * FROM users WHERE id=?', id);

// ---------- text checks ----------
const PII = [
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/, 'email addresses'],
  [/https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|io|me|link|ly|xyz|app)\b/i, 'links'],
  [/(^|\s)@[a-z0-9_.]{3,}/i, 'social handles'],
];
function hasPII(text) {
  for (const [re, label] of PII) if (re.test(text)) return label;
  const compact = text.replace(/(?<=\d)[\s\-.()]+(?=\d)/g, '');
  if (/\d{9,}/.test(compact)) return 'phone numbers';
  return null;
}
const spamMem = new Map();
function checkText(raw, { max = 500, pii = true, what = 'Message', uid = null } = {}) {
  if (typeof raw !== 'string') throw err(400, `${what} is empty`);
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b-\u200f\u202a-\u202e]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw err(400, `${what} is empty`);
  if (text.length > max) throw err(400, `${what} is too long (max ${max} characters)`);
  if (/(.)\1{14,}/.test(text)) throw err(400, 'Please avoid spammy repeated characters');
  if (pii) {
    const p = hasPII(text);
    if (p) throw err(400, `For everyone's privacy, ${p} can't be shared here. Use Messages if you both agree.`);
  }
  if (config.blockedWords.length) {
    const low = text.toLowerCase();
    for (const w of config.blockedWords) if (new RegExp(`(^|\\W)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`).test(low)) throw err(400, 'That was blocked by the community filter. Please keep it kind.');
  }
  if (uid) {
    const m = spamMem.get(uid), t = now();
    if (m && m.text === text && t - m.t < 30000) { m.n++; m.t = t; if (m.n >= 3) throw err(429, "Please don't repeat the same message"); } else spamMem.set(uid, { text, n: 1, t });
  }
  return text;
}
function cleanName(raw) {
  const n = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z0-9_ ]{3,20}$/.test(n)) throw err(400, 'Use 3-20 letters, numbers, spaces or underscores');
  if (/admin|moderator|staff|official|campus|unfiltered/i.test(n)) throw err(400, 'That name is reserved');
  if (hasPII(n)) throw err(400, "Names can't contain contact details");
  return n;
}

// ---------- rate limiting ----------
const rlMap = new Map();
function rlSoft(key, max, ms) {
  const t = now();
  const a = (rlMap.get(key) || []).filter((x) => t - x < ms);
  if (a.length >= max) { rlMap.set(key, a); return false; }
  a.push(t); rlMap.set(key, a); return true;
}
function rl(key, max, ms, msg = 'Slow down a little 🙂') {
  if (!rlSoft(key, max, ms)) throw err(429, msg);
}
setInterval(() => {
  const t = now();
  for (const [k, a] of rlMap) if (!a.length || t - a[a.length - 1] > 86400000) rlMap.delete(k);
  for (const [k, m] of spamMem) if (t - m.t > 60000) spamMem.delete(k);
}, 600000).unref();

// ---------- router ----------
const routes = [];
const RAW = Symbol('raw'); // handler wrote the response itself
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/gi, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, opts });
}

// ---------- live connections (Server-Sent Events) ----------
const streams = new Map(); // userId -> Set(res)
const hooks = { offline: [] };
const isOnline = (uid) => (streams.get(uid)?.size || 0) > 0;
const onlineCount = () => streams.size;
function emit(uid, type, data) {
  const set = streams.get(uid);
  if (!set) return;
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) { try { res.write(payload); } catch { /* connection gone */ } }
}
function broadcast(type, data) { for (const uid of streams.keys()) emit(uid, type, data); }
function addStream(uid, res) {
  if (!streams.has(uid)) streams.set(uid, new Set());
  streams.get(uid).add(res);
}
function removeStream(uid, res) {
  const set = streams.get(uid);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) {
    streams.delete(uid);
    setTimeout(() => { if (!isOnline(uid)) for (const fn of hooks.offline) { try { fn(uid); } catch (e) { console.error(e); } } }, 15000).unref();
  }
}
function kick(uid, type, data) {
  emit(uid, type, data);
  const set = streams.get(uid);
  if (set) for (const res of set) { try { res.end(); } catch { /* ignore */ } }
}

const isBlocked = (a, b) => !!get('SELECT 1 FROM blocks WHERE (blocker=? AND blocked=?) OR (blocker=? AND blocked=?)', a, b, b, a);
const blockedSql = (col, uidParamCount = 2) => `${col} NOT IN (SELECT blocked FROM blocks WHERE blocker=?) AND ${col} NOT IN (SELECT blocker FROM blocks WHERE blocked=?)`;

module.exports = {
  ROOT, DATA_DIR, config, db, get, all, run, tx, now, rid, sha, hmacHex, day, bump, HttpError, err,
  randomName, randomAvatar, aliasFor, pubUser, getUser, hasPII, checkText, cleanName, rl, rlSoft,
  routes, route, RAW, streams, hooks, isOnline, onlineCount, emit, broadcast, addStream, removeStream, kick,
  isBlocked, blockedSql, SECRET,
};
