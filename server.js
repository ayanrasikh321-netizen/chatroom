'use strict';
// Campus Unfiltered - anonymous social platform for one college.
// No npm packages needed. Requires Node.js 22.13 or newer.
const http = require('http');
const fs = require('fs');
const path = require('path');
const C = require('./lib/core');
const { config, routes, get, run, now, sha, HttpError, RAW } = C;

require('./lib/auth');
require('./lib/random');
require('./lib/rooms');
require('./lib/social');
require('./lib/admin');

const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function securityHeaders(res) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.prod) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
}

const send = (res, status, data) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 32768) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(b && typeof b === 'object' ? b : {}); } catch { reject(new HttpError(400, 'Invalid request')); }
    });
    req.on('error', reject);
  });
}

function sessionUser(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = get('SELECT * FROM sessions WHERE token_hash=? AND expires>?', sha(m[1]), now());
  if (!s) return null;
  const u = C.getUser(s.user_id);
  if (!u || u.deleted) return null;
  if (now() - u.last_seen > 60000) { run('UPDATE users SET last_seen=? WHERE id=?', now(), u.id); u.last_seen = now(); }
  return u;
}

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  return (config.prod && xf ? String(xf).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
}

async function handleApi(req, res, url) {
  const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
  if (!r) throw new HttpError(404, 'Not found');
  const m = r.re.exec(url.pathname);
  const params = {};
  r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
  let body = {};
  if (req.method !== 'GET') {
    if (!/application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Unsupported request');
    body = await readBody(req);
  }
  let user = null;
  if (r.opts.auth !== false) {
    user = sessionUser(req);
    if (!user) throw new HttpError(401, 'Please sign in');
    if (user.banned_until > now()) throw new HttpError(403, user.ban_reason || 'This account is suspended.', { code: 'suspended', until: user.banned_until });
    if (r.opts.admin && user.role !== 'admin') throw new HttpError(403, 'Moderators only');
  }
  const out = await r.handler({ req, res, url, user, params, query: Object.fromEntries(url.searchParams), body, ip: clientIp(req) });
  if (out === RAW || res.headersSent) return;
  send(res, 200, out ?? { ok: true });
}

// Live updates: one long-lived connection per open tab.
C.route('GET', '/api/stream', ({ req, res, user }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\nevent: hello\ndata: {}\n\n');
  C.addStream(user.id, res);
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 25000);
  const sendOnline = () => { try { res.write(`event: online\ndata: ${JSON.stringify({ n: C.onlineCount() })}\n\n`); } catch { /* closed */ } };
  sendOnline();
  const oi = setInterval(sendOnline, 20000);
  req.on('close', () => { clearInterval(ping); clearInterval(oi); C.removeStream(user.id, res); });
  return RAW;
});

function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
    else { res.writeHead(405); res.end(); }
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return send(res, e.status, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    send(res, 500, { error: 'Something went wrong on our side' });
  }
});
server.keepAliveTimeout = 65000;

if (require.main === module) {
  server.listen(config.port, () => {
    console.log(`Campus Unfiltered running on http://localhost:${config.port}`);
    console.log(`College: ${config.collegeName} | allowed email domains: ${config.domains.join(', ')}`);
    if (config.showCode) console.log('Dev mode: verification codes are shown on screen and in this console. Do not use this setting in production.');
    if (!config.prod) console.log('Moderator login (dev): admin@demo.edu');
  });
}
module.exports = server;
