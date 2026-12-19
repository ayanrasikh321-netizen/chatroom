# Campus Unfiltered

An anonymous, mobile-first social platform for the students of one medical college:
random 1-to-1 chat, confession wall, 14 chat rooms (plus custom rooms), anonymous compliments,
private messages, polls, and a moderator dashboard.

Built with plain Node.js and SQLite. **No npm packages to install.** Needs Node.js 22.13 or newer.

## Try it on your computer (2 minutes)
1. Install Node.js (nodejs.org, version 22 or newer).
2. In this folder run: `node server.js`
3. Open http://localhost:3000
4. Sign up with any `@demo.edu` address. In test mode the 6-digit code is shown on the screen.
   `admin@demo.edu` is the test moderator. Open the site in two browser windows to try random chat.

## Put it online for your college
The app needs a host that runs Node.js and has a **disk that keeps files** (the database is one file).
Options: a small VPS (about $5/month), Render with a persistent disk, Railway with a volume, or Fly.io with a volume.
Free hosts that erase files on restart will lose all accounts and posts.

1. Upload this folder to the host (or to GitHub and connect it).
2. Start command: `node server.js`. Node version 22 or newer.
3. Add the settings from `.env.example` as environment variables. The important ones:
   - `NODE_ENV=production` (turns off the on-screen test codes)
   - `COLLEGE_DOMAINS` (your college email domain)
   - `ADMIN_EMAILS` (who becomes a moderator)
   - `SECRET` (long random text, never change it later)
   - `DATA_DIR` (a folder on the persistent disk)
   - `RESEND_API_KEY` and `MAIL_FROM` (so verification emails are really sent)
4. Use HTTPS (every host above gives it for free). Visit your address and sign in.

**No college email addresses?** Many colleges don't give students email. Tell me and I will add
another way to verify, such as one-time invite codes handed out by the college office.

## How privacy works
- Your email is never stored. Only an unreadable fingerprint (HMAC), used to sign back in and to keep bans in place.
- Every student gets a random name and avatar. Confessions and comments show a different throw-away name per post.
- Gender and year are optional, private, and used only for random-chat filters.
- Random chats live only in memory. If someone is reported, the last 40 messages are copied to the report.
- Private messages are deleted after `DM_RETENTION_DAYS` (30). Room messages after `ROOM_RETENTION_DAYS` (14).
  Resolved report evidence is erased after 30 days.
- Moderators see anonymous names only. There is no screen or API that shows who someone is, because it isn't stored.
- Contact details, links and handles are blocked in random chat, rooms, confessions and compliments.
  They are allowed in private messages (both people chose to talk).

## Safety rules built in
- Report on every post, comment, room message, compliment, poll, room, private message and random chat. Block everywhere.
- 3 different reporters on one item hides it until a moderator reviews it.
- 4 different reporters on one person within 24 hours pauses them for 24 hours pending review.
- Rate limits on every action, repeated-message detection, optional word filter (`BLOCKED_WORDS`).
- Moderator actions: dismiss, remove, warn, suspend (1 to 90 days), permanent ban. All saved in an audit log.
- Max 3 new rooms per person per day. Mental Wellness room shows a safety note. Edit the wording in `lib/rooms.js`.

## Before you launch (important)
- Get written permission from your college administration and agree who the moderators are.
- Add a way for students to reach the moderators, and decide how fast reports are reviewed (ideally under 24 hours).
- Anonymous apps attract abuse. Recruit at least 3 trusted moderators. Check the Reports tab daily.
- If students may be at risk of self-harm, write down your response plan. Add your local helpline to the Mental Wellness note.
- Check your local laws on privacy, student data and online harassment. This software is a tool, not legal advice.

## Not included yet (honest list)
- Image sharing (needs a moderation service for images).
- Push notifications when the app is closed.
- The Next.js / PostgreSQL / Redis stack from the original plan. This version runs as one server, which is
  fine for a few thousand students. If it grows, the same features can move to that stack.
- Year rooms are open to everyone (year is self-declared and private, so it can't be checked).

## Files
- `server.js` starts everything. `lib/` holds the features: `auth.js` (sign in), `random.js` (matching), `rooms.js` (rooms and private messages), `social.js` (confessions, compliments, polls), `moderation.js` and `admin.js` (safety).
- `public/` is the phone interface.
- `test/e2e.mjs` runs 75 checks with several simulated students: `node test/e2e.mjs`.
