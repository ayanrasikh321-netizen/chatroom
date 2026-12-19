'use strict';
// College verification, sessions, profile and safety endpoints.
const crypto = require('crypto');
const C = require('./core');
const { config, get, all, run, now, err, route, rl, hmacHex, sha } = C;
const M = require('./moderation');

const SESSION_MS = 30 * 86400000;
const normEmail = (e) => String(e || '').trim().toLowerCase();
const domainOk = (email) => {
  const d = email.split('@')[1] || '';
  return config.domains.some((x) => d === x || d.endsWith('.' + x));
};

async function sendCode(email, code) {
  if (config.resendKey && config.mailFrom) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.resendKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.mailFrom, to: [email], subject: 'Your Campus Unfiltered code', text: `Your verification code is ${code}. It expires in 10 minutes.\n\nIf you did not ask for this, ignore this email.` }),
    });
    if (!r.ok) { console.error('Email send failed', r.status, await r.text()); throw err(502, 'Could not send the email right now. Try again later.'); }
    return;
  }
  if (!config.showCode) throw err(500, 'Email sending is not set up yet. Ask the platform admin.');
  console.log(`[dev] verification code for ${email}: ${code}`);
}

route('GET', '/api/config', () => ({ college: config.collegeName, domains: config.domains, devCodes: config.showCode }), { auth: false });

route('POST', '/api/auth/request', async ({ body, ip }) => {
  const email = normEmail(body.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw err(400, 'Enter a valid email address');
  if (!domainOk(email)) throw err(400, `Only college emails can join (${config.domains.map((d) => '@' + d).join(', ')})`);
  rl('otp-ip:' + ip, 10, 3600000, 'Too many attempts. Try again in an hour.');
  const eh = hmacHex('email:' + email);
  rl('otp-email:' + eh, 5, 3600000, 'Too many codes requested. Try again in an hour.');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  run('INSERT INTO otps(email_hash,code_hash,expires,attempts) VALUES(?,?,?,0) ON CONFLICT(email_hash) DO UPDATE SET code_hash=excluded.code_hash, expires=excluded.expires, attempts=0', eh, hmacHex('code:' + eh + ':' + code), now() + 600000);
  await sendCode(email, code);
  return { ok: true, devCode: config.showCode ? code : undefined };
}, { auth: false });

route('POST', '/api/auth/verify', ({ body, ip, res, req }) => {
  const email = normEmail(body.email), code = String(body.code || '').trim();
  const eh = hmacHex('email:' + email);
  rl('verify-ip:' + ip, 30, 3600000, 'Too many attempts. Try again later.');
  const o = get('SELECT * FROM otps WHERE email_hash=?', eh);
  if (!o || o.expires < now()) throw err(400, 'That code expired. Request a new one.');
  if (o.attempts >= 5) { run('DELETE FROM otps WHERE email_hash=?', eh); throw err(400, 'Too many wrong tries. Request a new code.'); }
  const given = Buffer.from(hmacHex('code:' + eh + ':' + code)), want = Buffer.from(o.code_hash);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    run('UPDATE otps SET attempts=attempts+1 WHERE email_hash=?', eh);
    throw err(400, 'Wrong code. Check and try again.');
  }
  run('DELETE FROM otps WHERE email_hash=?', eh);

  const isAdmin = config.adminEmails.includes(email);
  let link = get('SELECT user_id FROM email_links WHERE email_hash=?', eh);
  let user = link && C.getUser(link.user_id);
  let isNew = false;
  if (!user || user.deleted) {
    isNew = true;
    let name;
    for (let i = 0; i < 20; i++) { name = C.randomName(); if (!get('SELECT 1 FROM users WHERE name=?', name)) break; }
    const id = C.rid(12);
    run('INSERT INTO users(id,name,avatar,role,created_at,last_seen) VALUES(?,?,?,?,?,?)', id, name, C.randomAvatar(), isAdmin ? 'admin' : 'student', now(), now());
    run('INSERT INTO email_links(email_hash,user_id) VALUES(?,?) ON CONFLICT(email_hash) DO UPDATE SET user_id=excluded.user_id', eh, id);
    user = C.getUser(id);
  } else if (isAdmin && user.role !== 'admin') {
    run("UPDATE users SET role='admin' WHERE id=?", user.id);
    user.role = 'admin';
  }
  if (user.banned_until > now()) throw err(403, user.ban_reason || 'This account is suspended.', { code: 'suspended', until: user.banned_until });

  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token_hash,user_id,created_at,expires) VALUES(?,?,?,?)', sha(token), user.id, now(), now() + SESSION_MS);
  const secure = config.prod || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure}`);
  return { ok: true, isNew, me: meShape(user) };
}, { auth: false });

route('POST', '/api/auth/logout', ({ req, res }) => {
  const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (m) run('DELETE FROM sessions WHERE token_hash=?', sha(m[1]));
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  return { ok: true };
}, { auth: false });

function meShape(u) {
  return { id: u.id, name: u.name, avatar: u.avatar, gender: u.gender, year: u.year, role: u.role };
}

route('GET', '/api/me', ({ user }) => ({ me: meShape(user), college: config.collegeName }));

// Gender and year are optional, private, and used only for matching preferences. They are never shown to anyone.
route('POST', '/api/me/profile', ({ user, body }) => {
  const gender = ['male', 'female', 'hidden'].includes(body.gender) ? body.gender : 'hidden';
  const year = [1, 2, 3, 4, 5].includes(+body.year) ? +body.year : null;
  run('UPDATE users SET gender=?, year=? WHERE id=?', gender, year, user.id);
  return { ok: true, me: meShape(C.getUser(user.id)) };
});

route('POST', '/api/me/name', ({ user, body }) => {
  rl(user.id + ':name', 5, 3600000, 'You can change your name a few times per hour');
  let name;
  if (body.random) {
    for (let i = 0; i < 20; i++) { name = C.randomName(); if (!get('SELECT 1 FROM users WHERE name=?', name)) break; }
  } else name = C.cleanName(body.name);
  const taken = get('SELECT id FROM users WHERE name=?', name);
  if (taken && taken.id !== user.id) throw err(409, 'That name is already taken');
  run('UPDATE users SET name=?, name_changed_at=? WHERE id=?', name, now(), user.id);
  return { ok: true, me: meShape(C.getUser(user.id)) };
});

route('POST', '/api/me/avatar', ({ user }) => {
  run('UPDATE users SET avatar=? WHERE id=?', C.randomAvatar(), user.id);
  return { ok: true, me: meShape(C.getUser(user.id)) };
});

route('POST', '/api/me/delete', ({ user, res }) => {
  if (user.role === 'admin') throw err(400, 'Admins cannot delete their account here');
  const id = user.id;
  for (const [t, c] of [['posts', 'author'], ['comments', 'author'], ['room_messages', 'author'], ['compliments', 'author'], ['polls', 'author'], ['dm_messages', 'sender'], ['post_reactions', 'user_id'], ['poll_votes', 'user_id'], ['compliment_likes', 'user_id'], ['dm_reactions', 'user_id'], ['sessions', 'user_id'], ['blocks', 'blocker']]) run(`DELETE FROM ${t} WHERE ${c}=?`, id);
  run('DELETE FROM convs WHERE a=? OR b=?', id, id);
  run('DELETE FROM email_links WHERE user_id=?', id);
  run("UPDATE users SET deleted=1, name='deleted_'||id, gender='hidden', year=NULL WHERE id=?", id);
  C.kick(id, 'bye', {});
  res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  return { ok: true };
});

// ---------- blocking and reporting ----------
route('GET', '/api/blocks', ({ user }) => ({
  blocks: all('SELECT u.id, u.name, u.avatar FROM blocks b JOIN users u ON u.id=b.blocked WHERE b.blocker=?', user.id),
}));
route('POST', '/api/block', ({ user, body }) => {
  const t = C.getUser(String(body.userId || ''));
  if (!t || t.id === user.id) throw err(400, 'Cannot block that user');
  run('INSERT OR IGNORE INTO blocks(blocker,blocked,created_at) VALUES(?,?,?)', user.id, t.id, now());
  require('./random').afterBlock(user.id, t.id);
  return { ok: true };
});
route('POST', '/api/unblock', ({ user, body }) => {
  run('DELETE FROM blocks WHERE blocker=? AND blocked=?', user.id, String(body.userId || ''));
  return { ok: true };
});
route('GET', '/api/report/reasons', () => ({ reasons: M.REASONS }));
route('POST', '/api/report', ({ user, body }) => {
  const type = String(body.type || '');
  if (type === 'random') throw err(400, 'Use the chat report button');
  if (type === 'user') {
    const t = C.getUser(String(body.id || ''));
    if (!t) throw err(404, 'User not found');
    return M.createReport(user.id, 'user', t.id, body.reason, { targetUser: t.id, evidence: 'Reported from a chat room' });
  }
  return M.createReport(user.id, type, body.id, body.reason);
});

module.exports = { meShape };
