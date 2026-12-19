// Confession wall, anonymous compliments and polls.
import { h, api, toast, sheet, confirmSheet, avatar, ago, reportSheet, listen, go, state } from './ui.js';

const EMOJIS = ['❤️', '😂', '😮', '😢', '🔥', '👏'];

function menu(items) {
  const close = sheet('', h('div', { class: 'choices' }, items.map(([label, fn, danger]) =>
    h('button', { class: 'choice' + (danger ? ' danger' : ''), onclick: () => { close(); fn(); } }, label))));
}

// ---------- confessions ----------
export function postCard(p, { onRemove } = {}) {
  const card = h('article', { class: 'card post' });
  const draw = () => {
    card.replaceChildren(
      h('div', { class: 'row' },
        avatar(p.who.avatar, 38),
        h('div', { class: 'grow' }, h('b', {}, p.who.name), h('div', { class: 'muted xs' }, ago(p.t), ' · anonymous')),
        h('span', { class: 'chip tag' }, p.tag),
        h('button', { class: 'link', 'aria-label': 'More', onclick: () => menu(p.mine
          ? [['Delete my post', async () => { if (await confirmSheet('Delete post?', 'This removes it and its comments.', 'Delete', true)) { await api(`/posts/${p.id}/delete`, 'POST'); card.remove(); onRemove?.(); } }, true]]
          : [['Report this post', () => reportSheet({ submit: (r) => api('/report', 'POST', { type: 'post', id: p.id, reason: r }) })]]) }, '•••')),
      h('p', { class: 'body' }, p.text),
      h('div', { class: 'reacts' },
        EMOJIS.map((e) => h('button', { class: 'react' + (p.my === e ? ' on' : ''), onclick: async () => {
          try { Object.assign(p, (await api(`/posts/${p.id}/react`, 'POST', { emoji: p.my === e ? null : e })).post); draw(); } catch (er) { toast(er.message, 'err'); }
        } }, e, p.reactions[e] ? ' ' + p.reactions[e] : '')),
        h('button', { class: 'react com', onclick: () => openComments(p, draw) }, '💬 ', p.comments || 'Comment')));
  };
  draw();
  return card;
}

function openComments(p, redraw) {
  let comments = [], replyTo = null;
  const list = h('div', { class: 'clist' });
  const hint = h('div', { class: 'muted xs hidden' });
  const input = h('textarea', { rows: 2, maxlength: 500, placeholder: 'Write an anonymous comment…' });
  const draw = () => {
    list.replaceChildren(...(comments.length ? [] : [h('div', { class: 'empty' }, 'No comments yet. Be the first to be kind.')]));
    const top = comments.filter((c) => !c.parent);
    for (const c of top) {
      list.append(commentRow(c, false));
      for (const r of comments.filter((x) => x.parent === c.id)) list.append(commentRow(r, true));
    }
  };
  const commentRow = (c, reply) => h('div', { class: 'comment' + (reply ? ' reply' : '') },
    avatar(c.who.avatar, 30),
    h('div', { class: 'bub' },
      h('div', { class: 'muted xs' }, h('b', { style: 'color:var(--text)' }, c.who.name), c.op ? h('span', { class: 'op' }, 'OP') : null, ' · ', ago(c.t)),
      h('p', {}, c.text),
      h('div', {},
        h('button', { class: 'link', onclick: () => { replyTo = c; hint.textContent = `Replying to ${c.who.name}`; hint.classList.remove('hidden'); input.focus(); } }, 'Reply'),
        c.mine
          ? h('button', { class: 'link', onclick: async () => { await api(`/comments/${c.id}/delete`, 'POST'); comments = comments.filter((x) => x.id !== c.id && x.parent !== c.id); p.comments = comments.length; draw(); redraw(); } }, 'Delete')
          : h('button', { class: 'link', onclick: () => reportSheet({ submit: (r) => api('/report', 'POST', { type: 'comment', id: c.id, reason: r }) }) }, 'Report'))));
  const send = h('button', { class: 'btn primary wide', onclick: async () => {
    const text = input.value.trim();
    if (!text) return;
    send.disabled = true;
    try {
      const r = await api(`/posts/${p.id}/comments`, 'POST', { text, parent: replyTo?.id });
      comments.push(r.comment); input.value = ''; replyTo = null; hint.classList.add('hidden');
      p.comments = comments.length; draw(); redraw(); list.scrollTop = list.scrollHeight;
    } catch (e) { toast(e.message, 'err'); }
    send.disabled = false;
  } }, 'Comment anonymously');
  sheet('Comments', h('div', {}, list, hint, input, h('div', { style: 'height:8px' }), send));
  api(`/posts/${p.id}/comments`).then((r) => { comments = r.comments; draw(); }).catch((e) => toast(e.message, 'err'));
}

export async function confessions(root) {
  const TAGS = ['Confession', 'Feelings', 'Relationships', 'Funny', 'Question', 'Opinion', 'College'];
  let tag = 'Confession', sort = 'new', offset = 0;
  const list = h('div', { class: 'stack' });
  const more = h('button', { class: 'btn ghost wide hidden', onclick: () => load(false) }, 'Load more');
  const ta = h('textarea', { rows: 3, maxlength: 2000, placeholder: "What's on your mind? Nobody will know it's you." });
  const cnt = h('span', { class: 'cnt' }, '0 / 2000');
  ta.addEventListener('input', () => { cnt.textContent = `${ta.value.length} / 2000`; });
  const chips = h('div', { class: 'chips' }, TAGS.map((t) => h('button', { class: 'chip' + (t === tag ? ' on' : ''), onclick: (e) => { tag = t; [...chips.children].forEach((c) => c.classList.toggle('on', c === e.target)); } }, t)));
  const post = h('button', { class: 'btn primary', onclick: async () => {
    if (!ta.value.trim()) return;
    post.disabled = true;
    try { const r = await api('/posts', 'POST', { text: ta.value, tag }); ta.value = ''; cnt.textContent = '0 / 2000'; list.querySelector('.empty')?.remove(); list.prepend(postCard(r.post)); toast('Posted anonymously ✨'); } catch (e) { toast(e.message, 'err'); }
    post.disabled = false;
  } }, 'Post anonymously');
  const seg = h('div', { class: 'seg' }, [['new', 'Latest'], ['top', 'Top this week']].map(([k, l]) => h('button', { class: k === sort ? 'on' : '', onclick: (e) => { sort = k; [...seg.children].forEach((c) => c.classList.toggle('on', c === e.target)); load(true); } }, l)));
  async function load(reset) {
    if (reset) { offset = 0; list.replaceChildren(); }
    const r = await api(`/posts?sort=${sort}&offset=${offset}`);
    offset += r.posts.length;
    if (reset && !r.posts.length) list.append(h('div', { class: 'empty' }, h('b', {}, 'Nothing here yet'), 'Share the first confession.'));
    r.posts.forEach((p) => list.append(postCard(p)));
    more.classList.toggle('hidden', r.posts.length < 15);
  }
  root.append(
    h('div', { class: 'card composer-card' }, ta, chips, h('div', { class: 'row' }, cnt, h('div', { class: 'grow' }), post)),
    h('div', { style: 'height:12px' }), seg, h('div', { style: 'height:12px' }), list, h('div', { style: 'height:12px' }), more);
  await load(true);
  const off = listen('post_new', (d) => { if (d.by !== state.me.id) toast('New posts available. Pull Latest to refresh.', '', () => load(true)); });
  return off;
}

// ---------- compliments ----------
function compCard(c) {
  const card = h('article', { class: 'card comp' });
  const draw = () => card.replaceChildren(
    h('div', { class: 'row' }, h('span', { class: 'chip tag' }, '💌 For: ' + c.to), h('div', { class: 'grow' }), h('span', { class: 'muted xs' }, ago(c.t))),
    h('p', { class: 'q' }, c.text),
    h('div', { class: 'row' },
      h('button', { class: 'react' + (c.liked ? ' on' : ''), onclick: async () => { Object.assign(c, (await api(`/compliments/${c.id}/like`, 'POST')).compliment); draw(); } }, '💜 ', c.likes || 'Spread the love'),
      h('div', { class: 'grow' }),
      c.mine
        ? h('button', { class: 'link', onclick: async () => { await api(`/compliments/${c.id}/delete`, 'POST'); card.remove(); } }, 'Delete')
        : h('button', { class: 'link', onclick: () => reportSheet({ submit: (r) => api('/report', 'POST', { type: 'compliment', id: c.id, reason: r }) }) }, 'Report')));
  draw();
  return card;
}

export async function compliments(root) {
  const first = await api('/compliments');
  let to = first.to[0];
  const list = h('div', { class: 'stack' }, first.compliments.map(compCard));
  if (!first.compliments.length) list.append(h('div', { class: 'empty' }, h('b', {}, 'Be the first to brighten someone’s day'), 'Your compliment will be anonymous.'));
  const ta = h('textarea', { rows: 3, maxlength: 300, placeholder: 'e.g. Someone in my batch always helps during practicals. Thank you!' });
  const sel = h('select', { onchange: (e) => { to = e.target.value; } }, first.to.map((t) => h('option', {}, t)));
  const btn = h('button', { class: 'btn primary', onclick: async () => {
    if (!ta.value.trim()) return;
    btn.disabled = true;
    try { const r = await api('/compliments', 'POST', { text: ta.value, to }); ta.value = ''; list.querySelector('.empty')?.remove(); list.prepend(compCard(r.compliment)); toast('Sent anonymously 💜'); } catch (e) { toast(e.message, 'err'); }
    btn.disabled = false;
  } }, 'Send anonymously');
  root.append(
    h('h2', { class: 'h2' }, 'Compliments 💌'),
    h('p', { class: 'muted sm', style: 'margin:4px 0 12px' }, 'Make someone smile. Never use names, roll numbers or contact details, and keep it kind and respectful. Anything that could identify or pressure a person will be blocked or removed.'),
    h('div', { class: 'card' }, h('div', { class: 'field', style: 'margin-top:0' }, h('label', {}, 'This is for'), sel), h('div', { class: 'field' }, ta), h('div', { style: 'height:10px' }), btn),
    h('div', { style: 'height:12px' }), list);
}

// ---------- polls ----------
export function pollCard(p) {
  const card = h('article', { class: 'card' });
  const draw = () => {
    const voted = !!p.my;
    card.replaceChildren(
      h('div', { class: 'row' }, h('b', { class: 'grow' }, p.question),
        p.mine ? h('button', { class: 'link', onclick: async () => { await api(`/polls/${p.id}/delete`, 'POST'); card.remove(); } }, 'Delete')
          : h('button', { class: 'link', onclick: () => reportSheet({ submit: (r) => api('/report', 'POST', { type: 'poll', id: p.id, reason: r }) }) }, 'Report')),
      p.options.map((o) => {
        const pct = p.total ? Math.round((o.votes / p.total) * 100) : 0;
        return h('button', { class: 'opt' + (p.my === o.id ? ' mine' : ''), onclick: async () => {
          if (voted) return;
          try { Object.assign(p, (await api(`/polls/${p.id}/vote`, 'POST', { optionId: o.id })).poll); draw(); } catch (e) { toast(e.message, 'err'); }
        } }, voted ? h('div', { class: 'bar', style: `width:${pct}%` }) : null, h('span', {}, h('span', {}, o.text, p.my === o.id ? ' ✓' : ''), voted ? h('b', {}, pct + '%') : null));
      }),
      h('div', { class: 'muted xs', style: 'margin-top:8px' }, p.total + (p.total === 1 ? ' vote' : ' votes'), voted ? '' : ' · vote to see results', ' · ', ago(p.t)));
  };
  draw();
  return card;
}

export async function polls(root) {
  const r = await api('/polls');
  const list = h('div', { class: 'stack' }, r.polls.map(pollCard));
  if (!r.polls.length) list.append(h('div', { class: 'empty' }, h('b', {}, 'No polls yet'), 'Ask the community something.'));
  const q = h('input', { placeholder: 'Ask something… e.g. Which subject is the hardest?', maxlength: 200 });
  const opts = h('div', {});
  const addOpt = () => { if (opts.children.length < 6) opts.append(h('input', { placeholder: `Option ${opts.children.length + 1}`, maxlength: 80, style: 'margin-top:8px' })); };
  addOpt(); addOpt();
  const form = h('div', { class: 'card hidden' },
    q, opts,
    h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'btn ghost sm', onclick: addOpt }, '+ Add option'), h('div', { class: 'grow' }),
      h('button', { class: 'btn primary sm', onclick: async () => {
        try { const res = await api('/polls', 'POST', { question: q.value, options: [...opts.children].map((i) => i.value) }); list.querySelector('.empty')?.remove(); list.prepend(pollCard(res.poll)); form.classList.add('hidden'); q.value = ''; [...opts.children].forEach((i) => { i.value = ''; }); toast('Poll created'); } catch (e) { toast(e.message, 'err'); }
      } }, 'Create poll')));
  root.append(h('div', { class: 'row' }, h('h2', { class: 'h2 grow' }, 'Polls 📊'), h('button', { class: 'btn primary sm', onclick: () => form.classList.toggle('hidden') }, '+ New poll')),
    h('p', { class: 'muted sm', style: 'margin:4px 0 12px' }, 'Votes are anonymous. Nobody can see who voted for what.'), form, h('div', { style: 'height:12px' }), list);
}

export { go };
