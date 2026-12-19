'use strict';
// Reports, automatic safety rules and moderator actions.
// Moderators work only with anonymous IDs. No email or real identity is stored, so there is nothing to reveal.
const { get, all, run, now, err, rl, config, kick, emit, getUser } = require('./core');

const FOREVER = 4102444800000; // year 2100
const REASONS = { harassment: 'Harassment or bullying', hate: 'Hate or discrimination', sexual: 'Sexual or inappropriate content', selfharm: 'Someone may be in danger', privacy: 'Sharing private information', spam: 'Spam or scam', other: 'Something else' };

// type -> [table, author column, text column, can be auto-hidden]
const TARGETS = {
  post: ['posts', 'author', 'body', true],
  comment: ['comments', 'author', 'body', true],
  room_msg: ['room_messages', 'author', 'body', true],
  compliment: ['compliments', 'author', 'body', true],
  poll: ['polls', 'author', 'question', true],
  room: ['rooms', 'created_by', 'name', true],
  dm: ['dm_messages', 'sender', 'body', false],
};

function getTarget(type, id) {
  const t = TARGETS[type];
  if (!t) return null;
  const row = get(`SELECT ${t[1]} AS author, ${t[2]} AS text FROM ${t[0]} WHERE id=?`, id);
  return row || null;
}

function setHidden(type, id, value) {
  const t = TARGETS[type];
  if (t) run(`UPDATE ${t[0]} SET hidden=? WHERE id=?`, value, id);
}

function dmEvidence(msgId, reporter) {
  const m = get('SELECT conv_id FROM dm_messages WHERE id=?', msgId);
  if (!m) return '[]';
  const rows = all('SELECT sender, body, created_at, deleted FROM dm_messages WHERE conv_id=? AND id<=? ORDER BY id DESC LIMIT 12', m.conv_id, msgId).reverse();
  return JSON.stringify(rows.map((r) => ({ who: r.sender === reporter ? 'reporter' : 'other', text: r.deleted ? '[deleted by sender]' : r.body, t: r.created_at })));
}

// Create a report. For random chats the caller supplies who and what (the chat lives only in memory).
function createReport(reporter, type, targetId, reason, extra = {}) {
  rl(reporter + ':report', 20, 86400000, 'You have sent a lot of reports today. A moderator will review them.');
  if (!REASONS[reason]) reason = 'other';
  let targetUser = extra.targetUser, evidence = extra.evidence;
  if (type !== 'random' && type !== 'user') {
    const t = getTarget(type, targetId);
    if (!t) throw err(404, 'That content is no longer available');
    targetUser = t.author;
    evidence = type === 'dm' ? dmEvidence(targetId, reporter) : t.text;
  }
  if (type === 'user') evidence = evidence || '';
  if (!targetUser) throw err(400, 'Nothing to report');
  if (targetUser === reporter) throw err(400, "You can't report yourself");
  targetId = String(targetId);
  if (get("SELECT 1 FROM reports WHERE reporter=? AND type=? AND target_id=? AND status='open'", reporter, type, targetId)) return { ok: true, already: true };
  run('INSERT INTO reports(reporter,type,target_id,target_user,reason,evidence,created_at) VALUES(?,?,?,?,?,?,?)', reporter, type, targetId, targetUser, reason, evidence || '', now());

  // Rule 1: several different students report the same item -> hide it until a moderator reviews it.
  const t = TARGETS[type];
  if (t && t[3]) {
    const n = get("SELECT COUNT(DISTINCT reporter) AS n FROM reports WHERE type=? AND target_id=? AND status='open'", type, targetId).n;
    if (n >= config.autoHideAt) run(`UPDATE ${t[0]} SET hidden=1 WHERE id=? AND hidden=0`, targetId);
  }
  // Rule 2: several different students report the same person within a day -> short automatic pause for review.
  const people = get('SELECT COUNT(DISTINCT reporter) AS n FROM reports WHERE target_user=? AND created_at>?', targetUser, now() - 86400000).n;
  const u = getUser(targetUser);
  if (u && people >= config.autoSuspendAt && u.role !== 'admin' && u.banned_until < now()) {
    sanction(targetUser, now() + 86400000, 'Paused for 24 hours after several reports. A moderator will review.', null, 'auto_pause');
  }
  return { ok: true };
}

function sanction(uid, until, reason, adminId, action) {
  run('UPDATE users SET banned_until=?, ban_reason=? WHERE id=?', until, reason || '', uid);
  log(adminId, action || (until >= FOREVER ? 'ban' : 'suspend'), uid, reason || '');
  kick(uid, 'suspended', { until, reason: reason || '' });
}
function unban(uid, adminId) {
  run('UPDATE users SET banned_until=0, ban_reason=NULL WHERE id=?', uid);
  log(adminId, 'unban', uid, '');
}
function log(adminId, action, target, detail) {
  run('INSERT INTO admin_log(admin_id,action,target,detail,created_at) VALUES(?,?,?,?,?)', adminId || 'system', action, String(target || ''), String(detail || '').slice(0, 300), now());
}

// action: dismiss | remove | warn | suspend | ban
function resolveReport(reportId, adminId, action, days) {
  const r = get('SELECT * FROM reports WHERE id=?', reportId);
  if (!r) throw err(404, 'Report not found');
  const t = TARGETS[r.type];
  const same = "type=? AND target_id=? AND status='open'";
  if (action === 'dismiss') {
    if (t && t[3]) run(`UPDATE ${t[0]} SET hidden=0 WHERE id=? AND hidden=1`, r.target_id);
  } else if (['remove', 'suspend', 'ban'].includes(action)) {
    if (t) setHidden(r.type, r.target_id, 2);
  }
  if (action === 'warn') emit(r.target_user, 'notice', { text: 'A moderator reviewed a report about your activity. Please keep Campus Unfiltered kind and respectful.' });
  if (action === 'suspend') sanction(r.target_user, now() + Math.max(1, Math.min(90, +days || 1)) * 86400000, 'Suspended by a moderator for breaking community rules.', adminId);
  if (action === 'ban') sanction(r.target_user, FOREVER, 'Removed from the community by a moderator.', adminId);
  run(`UPDATE reports SET status='resolved', resolution=?, resolved_by=?, resolved_at=? WHERE ${same}`, action, adminId, now(), r.type, r.target_id);
  run("UPDATE reports SET status='resolved', resolution=?, resolved_by=?, resolved_at=? WHERE id=?", action, adminId, now(), reportId);
  log(adminId, 'report_' + action, r.target_user, `${r.type}#${r.target_id}`);
  return { ok: true };
}

module.exports = { createReport, resolveReport, sanction, unban, log, setHidden, getTarget, REASONS, FOREVER, TARGETS };
