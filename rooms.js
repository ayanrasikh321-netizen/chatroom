'use strict';
// Public chat rooms and private (anonymous) one-to-one messages.
const C = require('./core');
const { get, all, run, now, err, route, rl, rlSoft, emit, isOnline, isBlocked, checkText, pubUser, getUser, bump, blockedSql } = C;
const { cleanName } = C;

const BUILTIN = [
  ['general', '💬', 'General Discussions', 'Anything and everything'],
  ['boys-girls', '🧑‍🤝‍🧑', 'Boys & Girls', 'Talk openly, respectfully'],
  ['relationships', '💘', 'Relationships & Dating', 'Advice, stories, feelings'],
  ['crushes', '💌', 'Crush Confessions', 'Say it here, no names'],
  ['college-life', '🎓', 'College Life', 'Hostel, canteen, events'],
  ['year-1', '1️⃣', 'First Year Students', 'Anatomy, physiology and survival tips'],
  ['year-2', '2️⃣', 'Second Year Students', 'Pathology, pharmacology and more'],
  ['year-3', '3️⃣', 'Third Year Students', 'Community medicine, forensic and more'],
  ['year-4', '4️⃣', 'Fourth Year Students', 'Clinical years, ward life'],
  ['year-5', '5️⃣', 'Fifth Year Students', 'Finals, internship, what comes next'],
  ['study', '📚', 'Study & Academics', 'Notes, resources, exam help'],
  ['wellness', '🌿', 'Mental Wellness', 'Stress, burnout, support. Be gentle.', 'This is a peer-support space, not professional care. If you or a friend feels unsafe, please talk to someone you trust or your local emergency services right away.'],
  ['late-night', '🌙', 'Late Night Talks', 'For the night owls'],
  ['random', '🎲', 'Random Conversations', 'Off-topic, memes, anything'],
];
BUILTIN.forEach((r, i) => {
  run('INSERT INTO rooms(id,name,description,emoji,builtin,created_at,sort,note) VALUES(?,?,?,?,1,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, emoji=excluded.emoji, note=excluded.note, sort=excluded.sort', r[0], r[2], r[3], r[1], now(), i, r[4] || null);
});

const members = new Map(); // roomId -> Set(uid)
const myRoom = new Map(); // uid -> Set(roomId)
const memberCount = (rid) => [...(members.get(rid) || [])].filter(isOnline).length;

function leaveRoom(uid, rid) {
  members.get(rid)?.delete(uid);
  myRoom.get(uid)?.delete(rid);
}
C.hooks.offline.push((uid) => { for (const rid of [...(myRoom.get(uid) || [])]) leaveRoom(uid, rid); });

const roomRow = (id) => get('SELECT * FROM rooms WHERE id=? AND hidden=0', id) || (() => { throw err(404, 'Room not found'); })();
const roomView = (r) => ({ id: r.id, name: r.name, description: r.description, emoji: r.emoji, builtin: !!r.builtin, note: r.note, online: memberCount(r.id) });

route('GET', '/api/rooms', () => ({
  rooms: all('SELECT * FROM rooms WHERE hidden=0 ORDER BY sort, created_at DESC').map(roomView),
}));

route('POST', '/api/rooms', ({ user, body }) => {
  rl(user.id + ':newroom', 3, 86400000, 'You can create up to 3 rooms per day');
  const name = cleanName(String(body.name || '').replace(/[^A-Za-z0-9_ ]/g, '')).slice(0, 30);
  const description = checkText(body.description || 'A new room', { max: 100, what: 'Description', uid: user.id });
  const emoji = [...String(body.emoji || '💬')][0] || '💬';
  const id = 'c-' + C.rid(8);
  run('INSERT INTO rooms(id,name,description,emoji,builtin,created_by,created_at) VALUES(?,?,?,?,0,?,?)', id, name, description, emoji, user.id, now());
  return { room: roomView(get('SELECT * FROM rooms WHERE id=?', id)) };
});

route('POST', '/api/rooms/:id/enter', ({ user, params }) => {
  const r = roomRow(params.id);
  if (!members.has(r.id)) members.set(r.id, new Set());
  members.get(r.id).add(user.id);
  if (!myRoom.has(user.id)) myRoom.set(user.id, new Set());
  myRoom.get(user.id).add(r.id);
  for (const u of members.get(r.id)) emit(u, 'room_presence', { room: r.id, online: memberCount(r.id) });
  return { room: roomView(r) };
});
route('POST', '/api/rooms/:id/leave', ({ user, params }) => {
  leaveRoom(user.id, params.id);
  for (const u of members.get(params.id) || []) emit(u, 'room_presence', { room: params.id, online: memberCount(params.id) });
  return { ok: true };
});

const roomMsgView = (m, uid) => ({ id: m.id, text: m.body, t: m.created_at, mine: m.author === uid, user: { id: m.author, name: m.name, avatar: m.avatar } });

route('GET', '/api/rooms/:id/messages', ({ user, params, query }) => {
  const r = roomRow(params.id);
  const before = +query.before || 9e15;
  const rows = all(`SELECT m.*, u.name, u.avatar FROM room_messages m JOIN users u ON u.id=m.author WHERE m.room_id=? AND m.hidden=0 AND m.id<? AND ${blockedSql('m.author')} ORDER BY m.id DESC LIMIT 50`, r.id, before, user.id, user.id);
  return { messages: rows.reverse().map((m) => roomMsgView(m, user.id)), online: memberCount(r.id) };
});

route('POST', '/api/rooms/:id/send', ({ user, params, body }) => {
  const r = roomRow(params.id);
  rl(user.id + ':rm', 20, 60000, 'You are sending messages too fast');
  const text = checkText(body.text, { max: 600, uid: user.id });
  const info = run('INSERT INTO room_messages(room_id,author,body,created_at) VALUES(?,?,?,?)', r.id, user.id, text, now());
  bump('room_msgs');
  const m = { id: Number(info.lastInsertRowid), body: text, created_at: now(), author: user.id, name: user.name, avatar: user.avatar };
  for (const uid of members.get(r.id) || []) {
    if (uid === user.id || isBlocked(uid, user.id)) continue;
    emit(uid, 'room_msg', { room: r.id, msg: roomMsgView(m, uid) });
  }
  return { msg: roomMsgView(m, user.id) };
});

// ---------- private messages ----------
const pair = (x, y) => (x < y ? [x, y] : [y, x]);
function getOrCreateConv(x, y) {
  const [a, b] = pair(x, y);
  let c = get('SELECT * FROM convs WHERE a=? AND b=?', a, b);
  if (!c) {
    run('INSERT INTO convs(a,b,created_at,last_at) VALUES(?,?,?,?)', a, b, now(), now());
    c = get('SELECT * FROM convs WHERE a=? AND b=?', a, b);
  }
  return c;
}
function myConv(uid, id) {
  const c = get('SELECT * FROM convs WHERE id=? AND (a=? OR b=?)', +id, uid, uid);
  if (!c) throw err(404, 'Conversation not found');
  return c;
}
const partnerOf = (c, uid) => (c.a === uid ? c.b : c.a);
const readCol = (c, uid) => (c.a === uid ? 'read_a' : 'read_b');
const unreadOf = (c, uid) => get('SELECT COUNT(*) AS n FROM dm_messages WHERE conv_id=? AND sender!=? AND deleted=0 AND hidden=0 AND id>?', c.id, uid, c[readCol(c, uid)]).n;

function dmView(m, uid) {
  const removed = m.deleted || m.hidden;
  const reacts = {};
  for (const r of all('SELECT emoji, COUNT(*) AS n FROM dm_reactions WHERE msg_id=? GROUP BY emoji', m.id)) reacts[r.emoji] = r.n;
  return {
    id: m.id, text: removed ? '' : m.body, t: m.created_at, mine: m.sender === uid,
    removed: m.deleted ? 'deleted' : m.hidden ? 'moderated' : '', reactions: reacts,
    my: get('SELECT emoji FROM dm_reactions WHERE msg_id=? AND user_id=?', m.id, uid)?.emoji || null,
  };
}

route('GET', '/api/dm', ({ user }) => {
  const convs = all('SELECT * FROM convs WHERE (a=? OR b=?) ORDER BY last_at DESC', user.id, user.id);
  const out = [];
  for (const c of convs) {
    const pid = partnerOf(c, user.id);
    const p = getUser(pid);
    if (!p || p.deleted || isBlocked(user.id, pid)) continue;
    const last = get('SELECT * FROM dm_messages WHERE conv_id=? AND hidden=0 ORDER BY id DESC LIMIT 1', c.id);
    out.push({ id: c.id, partner: { ...pubUser(p), online: isOnline(pid) }, last: last ? { text: last.deleted ? 'Message deleted' : last.body, t: last.created_at, mine: last.sender === user.id } : null, unread: unreadOf(c, user.id), t: c.last_at });
  }
  return { convs: out };
});

route('POST', '/api/dm/start', ({ user, body }) => {
  const t = getUser(String(body.userId || ''));
  if (!t || t.id === user.id || t.deleted || t.banned_until > now()) throw err(400, 'You cannot message this user');
  if (isBlocked(user.id, t.id)) throw err(403, 'You cannot message this user');
  const [a, b] = pair(user.id, t.id);
  const existing = get('SELECT * FROM convs WHERE a=? AND b=?', a, b);
  if (existing) return { conv: existing.id };
  rl(user.id + ':newdm', 10, 86400000, 'You can start up to 10 new conversations per day');
  return { conv: getOrCreateConv(user.id, t.id).id };
});

route('GET', '/api/dm/:id', ({ user, params, query }) => {
  const c = myConv(user.id, params.id);
  const pid = partnerOf(c, user.id), p = getUser(pid);
  const before = +query.before || 9e15;
  const rows = all('SELECT * FROM dm_messages WHERE conv_id=? AND id<? ORDER BY id DESC LIMIT 60', c.id, before).reverse();
  return {
    conv: { id: c.id, partner: { ...pubUser(p), online: isOnline(pid) }, blocked: isBlocked(user.id, pid) },
    messages: rows.map((m) => dmView(m, user.id)),
    retentionDays: C.config.dmDays,
  };
});

route('POST', '/api/dm/:id/send', ({ user, params, body }) => {
  const c = myConv(user.id, params.id);
  const pid = partnerOf(c, user.id);
  if (isBlocked(user.id, pid)) throw err(403, 'You cannot message this user');
  rl(user.id + ':dm', 40, 60000, 'You are sending messages too fast');
  // Contact details are allowed in private messages: both people chose to talk.
  const text = checkText(body.text, { max: 1000, pii: false, uid: user.id });
  const info = run('INSERT INTO dm_messages(conv_id,sender,body,created_at) VALUES(?,?,?,?)', c.id, user.id, text, now());
  run('UPDATE convs SET last_at=? WHERE id=?', now(), c.id);
  run(`UPDATE convs SET ${readCol(c, user.id)}=? WHERE id=?`, Number(info.lastInsertRowid), c.id);
  bump('dm_msgs');
  const m = get('SELECT * FROM dm_messages WHERE id=?', Number(info.lastInsertRowid));
  emit(pid, 'dm', { conv: c.id, msg: dmView(m, pid), from: pubUser(user) });
  emit(user.id, 'dm_sync', { conv: c.id, msg: dmView(m, user.id) });
  return { msg: dmView(m, user.id) };
});

route('POST', '/api/dm/:id/typing', ({ user, params, body }) => {
  const c = myConv(user.id, params.id);
  if (rlSoft(user.id + ':dmtype', 30, 30000)) emit(partnerOf(c, user.id), 'dm_typing', { conv: c.id, on: !!body.on });
  return { ok: true };
});

route('POST', '/api/dm/:id/read', ({ user, params }) => {
  const c = myConv(user.id, params.id);
  const last = get('SELECT MAX(id) AS m FROM dm_messages WHERE conv_id=?', c.id).m || 0;
  run(`UPDATE convs SET ${readCol(c, user.id)}=? WHERE id=?`, last, c.id);
  emit(user.id, 'dm_read', { conv: c.id });
  return { ok: true };
});

route('POST', '/api/dm/:id/react', ({ user, params, body }) => {
  const c = myConv(user.id, params.id);
  const m = get('SELECT * FROM dm_messages WHERE id=? AND conv_id=?', +body.msgId, c.id);
  if (!m || m.deleted || m.hidden) throw err(404, 'Message not found');
  if (!['❤️', '😂', '😮', '😢', '👍', '🔥'].includes(body.emoji)) { run('DELETE FROM dm_reactions WHERE msg_id=? AND user_id=?', m.id, user.id); } else {
    rl(user.id + ':dmreact', 60, 60000);
    run('INSERT INTO dm_reactions(msg_id,user_id,emoji) VALUES(?,?,?) ON CONFLICT(msg_id,user_id) DO UPDATE SET emoji=excluded.emoji', m.id, user.id, body.emoji);
  }
  for (const uid of [c.a, c.b]) emit(uid, 'dm_update', { conv: c.id, msg: dmView(m, uid) });
  return { ok: true };
});

route('POST', '/api/dm/:id/delete', ({ user, params, body }) => {
  const c = myConv(user.id, params.id);
  const m = get('SELECT * FROM dm_messages WHERE id=? AND conv_id=? AND sender=?', +body.msgId, c.id, user.id);
  if (!m) throw err(404, 'Message not found');
  // Deleting removes the words for both people. A copy already sent to moderators in a report is kept for review.
  run("UPDATE dm_messages SET deleted=1, body='' WHERE id=?", m.id);
  const nm = get('SELECT * FROM dm_messages WHERE id=?', m.id);
  for (const uid of [c.a, c.b]) emit(uid, 'dm_update', { conv: c.id, msg: dmView(nm, uid) });
  return { ok: true };
});

route('POST', '/api/dm/:id/clear', ({ user, params }) => {
  const c = myConv(user.id, params.id);
  run('DELETE FROM dm_reactions WHERE msg_id IN (SELECT id FROM dm_messages WHERE conv_id=?)', c.id);
  run('DELETE FROM dm_messages WHERE conv_id=?', c.id);
  run('DELETE FROM convs WHERE id=?', c.id);
  emit(partnerOf(c, user.id), 'dm_gone', { conv: c.id });
  return { ok: true };
});

module.exports = { getOrCreateConv };
