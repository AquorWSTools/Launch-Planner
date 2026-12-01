// Launch Planner -> Slack bridge (runs on Netlify, not in the browser).
//
// The planner pages call this with the signed-in person's Firebase ID token. It checks the token,
// then talks to Slack with the bot token, which lives only in Netlify's environment variables:
//   SLACK_BOT_TOKEN   the app's "Bot User OAuth Token" (xoxb-...)
//   SLACK_CHANNEL_ID  the team channel that shared timelines are posted to (C...)
//
// Actions (POST JSON { action, ... }):
//   "ping"   -> reports whether the two variables are set (no Slack call)
//   "dm"     -> direct-messages a teammate, found by their sign-in email
//   "post"   -> posts a readable list (the to-do list) as a message to the team channel or one teammate
//   "share"  -> uploads an export file (picture, CSV or Word plan) to the team channel, or to one teammate, with a comment

const PROJECT_ID = 'launch-planner-ed4d7';
const TEAM_DOMAIN = 'aquorwatersystems.com';
const ALLOWED_ORIGINS = [/^https:\/\/baileyndickey\.github\.io$/, /^https:\/\/[a-z0-9-]+\.netlify\.app$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

let jwksCache = { at: 0, keys: [] };

function cors(req) {
  const origin = req.headers.get('origin') || '';
  const ok = ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    'Access-Control-Allow-Origin': ok ? origin : 'https://baileyndickey.github.io',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}
function reply(req, status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(req) } });
}
class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

const b64urlBytes = (s) => Uint8Array.from(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
const b64urlJson = (s) => JSON.parse(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));

// Check the Firebase ID token: signed by Google for this project, not expired, and a team email.
async function verifyCaller(req) {
  const m = /^Bearer (.+)$/.exec(req.headers.get('authorization') || '');
  if (!m) throw new Refused(401, 'Not signed in.');
  const parts = m[1].split('.');
  if (parts.length !== 3) throw new Refused(401, 'Sign-in could not be read.');
  let header, claims;
  try { header = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); } catch (e) { throw new Refused(401, 'Sign-in could not be read.'); }
  if (header.alg !== 'RS256' || !header.kid) throw new Refused(401, 'Sign-in is not valid.');
  if (Date.now() - jwksCache.at > 3600e3 || !jwksCache.keys.some((k) => k.kid === header.kid)) {
    const r = await fetch(JWKS_URL);
    if (!r.ok) throw new Refused(503, 'Could not check sign-in right now.');
    jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Refused(401, 'Sign-in is not valid.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  const now = Math.floor(Date.now() / 1000);
  if (!good || claims.aud !== PROJECT_ID || claims.iss !== 'https://securetoken.google.com/' + PROJECT_ID || !claims.sub || !(claims.exp > now)) throw new Refused(401, 'Sign-in has expired. Reload the page and try again.');
  const email = String(claims.email || '').toLowerCase();
  if (!email.endsWith('@' + TEAM_DOMAIN)) throw new Refused(403, 'Only team accounts can send to Slack.');
  return email;
}

async function slack(method, params) {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Refused(500, 'Slack is not set up yet: SLACK_BOT_TOKEN is missing in Netlify.');
  const r = await fetch('https://slack.com/api/' + method, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: new URLSearchParams(params).toString(),
  });
  const data = await r.json().catch(() => ({ ok: false, error: 'bad_response' }));
  if (!data.ok) throw new Refused(502, slackProblem(method, data.error));
  return data;
}
// Slack's error codes, in words a person can act on.
function slackProblem(method, code) {
  const known = {
    users_not_found: 'Slack has no account with that email address.',
    channel_not_found: 'Slack could not find that channel or conversation. Check SLACK_CHANNEL_ID and that the app was invited to the channel.',
    not_in_channel: 'The Slack app is not in the channel yet. Type /invite @the-app-name in the channel.',
    missing_scope: 'The Slack app is missing a permission (needed: chat:write, files:write, users:read.email, im:write). Add it and reinstall the app.',
    invalid_auth: 'The Slack token in Netlify is not valid.',
    not_authed: 'The Slack token in Netlify is not valid.',
    account_inactive: 'The Slack token in Netlify has been revoked.',
  };
  return known[code] || 'Slack refused (' + method + ': ' + (code || 'unknown') + ').';
}
// Slack treats & < > specially in message text.
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => { const t = String(s == null ? '' : s).trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const safeLink = (u) => (/^https:\/\/[^\s<>|]+$/.test(String(u || '')) ? String(u) : '');

async function sendDm(caller, body) {
  const to = String(body.toEmail || '').trim().toLowerCase();
  if (!to.endsWith('@' + TEAM_DOMAIN)) throw new Refused(400, 'Reminders can only go to team email addresses.');
  const text = clip(body.text, 500);
  if (!text) throw new Refused(400, 'There is nothing to send.');
  const who = (await slack('users.lookupByEmail', { email: to })).user;
  const fromName = clip(body.fromName, 60) || caller.split('@')[0];
  const link = safeLink(body.link);
  // The bold first line, e.g. "New task from Bailey". {from} is filled in here so the name cannot be faked.
  const heading = (clip(body.heading, 80) || 'Reminder from {from}').replace('{from}', fromName);
  const details = [body.project && '*Project:* ' + esc(clip(body.project, 120)), body.stage && '*Stage:* ' + esc(clip(body.stage, 80)), body.due && '*Due:* ' + esc(clip(body.due, 40))].filter(Boolean);
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: ':bell: *' + esc(heading) + '*\n' + esc(text) } },
    ...(details.length ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: details.join('   ·   ') }] }] : []),
    ...(link ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: '<' + link + '|Open in Launch Planner>' }] }] : []),
  ];
  // Passing a member id as the channel opens the direct message with the app.
  await slack('chat.postMessage', { channel: who.id, text: esc(heading) + ': ' + esc(text), blocks: JSON.stringify(blocks), unfurl_links: 'false' });
  return { ok: true };
}

// Export files the planner may send: pictures, spreadsheets (CSV), PDFs, text briefs and the Word launch plan.
const FILE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'text/csv': 'csv', 'application/msword': 'doc', 'text/plain': 'txt', 'application/pdf': 'pdf' };

async function shareFile(caller, body) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/=]+)$/i.exec(String(body.file || body.image || ''));
  const ext = m && FILE_TYPES[m[1].toLowerCase()];
  if (!ext) throw new Refused(400, 'That kind of file cannot be sent to Slack.');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Refused(413, 'The file is too large to send.');
  // Where it goes: one teammate (a direct message from the app) or the team channel.
  let channel = process.env.SLACK_CHANNEL_ID;
  const to = String(body.toEmail || '').trim().toLowerCase();
  if (to) {
    if (!to.endsWith('@' + TEAM_DOMAIN)) throw new Refused(400, 'Files can only go to team email addresses.');
    const who = (await slack('users.lookupByEmail', { email: to })).user;
    channel = (await slack('conversations.open', { users: who.id })).channel.id;
  } else if (!channel) throw new Refused(500, 'Slack is not set up yet: SLACK_CHANNEL_ID is missing in Netlify.');
  const filename = (clip(body.filename, 80).replace(/[^\w\- .]+/g, '') || 'export').replace(/\.[a-z0-9]{2,5}$/i, '') + '.' + ext;
  const title = clip(body.title, 120) || filename;
  const fromName = clip(body.fromName, 60) || caller.split('@')[0];
  const link = safeLink(body.link);
  const comment = [esc(clip(body.comment, 600)), '_Sent by ' + esc(fromName) + ' from Launch Planner_' + (link ? ' · <' + link + '|Open project>' : '')].filter(Boolean).join('\n');
  const up = await slack('files.getUploadURLExternal', { filename, length: String(bytes.length) });
  const put = await fetch(up.upload_url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes });
  if (!put.ok) throw new Refused(502, 'Slack did not accept the file.');
  await slack('files.completeUploadExternal', { files: JSON.stringify([{ id: up.file_id, title }]), channel_id: channel, initial_comment: comment });
  return { ok: true };
}

// A readable list posted as a message (the to-do list): a title, then one block per group with its lines.
// The page sends plain text and flags; all Slack formatting is added here.
async function postList(caller, body) {
  let channel = process.env.SLACK_CHANNEL_ID;
  const to = String(body.toEmail || '').trim().toLowerCase();
  if (to) {
    if (!to.endsWith('@' + TEAM_DOMAIN)) throw new Refused(400, 'Messages can only go to team email addresses.');
    channel = (await slack('users.lookupByEmail', { email: to })).user.id;
  } else if (!channel) throw new Refused(500, 'Slack is not set up yet: SLACK_CHANNEL_ID is missing in Netlify.');
  const title = clip(body.title, 150);
  const sections = (Array.isArray(body.sections) ? body.sections : []).slice(0, 30);
  if (!title || !sections.length) throw new Refused(400, 'There is nothing to post.');
  const fromName = clip(body.fromName, 60) || caller.split('@')[0];
  const link = safeLink(body.link);
  const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: '*' + esc(title) + '*' + (body.summary ? '\n' + esc(clip(body.summary, 200)) : '') } }];
  const comment = clip(body.comment, 600);
  if (comment) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: esc(comment) } });
  for (const sec of sections) {
    const lines = (Array.isArray(sec.lines) ? sec.lines : []).slice(0, 60).map((l) => {
      const text = esc(clip(l.text, 200)), note = l.note ? ' — _' + esc(clip(l.note, 80)) + '_' : '';
      return l.done ? '☑ ~' + text + '~' : '☐ ' + text + note;
    });
    let text = '*' + esc(clip(sec.heading, 120)) + '*' + (sec.sub ? '  ·  ' + esc(clip(sec.sub, 120)) : '');
    // Slack allows about 3000 characters in one block, so a long group continues in the next one.
    for (const line of lines.length ? lines : ['_No tasks_']) {
      if (text.length + line.length + 1 > 2800) { blocks.push({ type: 'section', text: { type: 'mrkdwn', text } }); text = line; }
      else text += '\n' + line;
    }
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text } });
  }
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '_Posted by ' + esc(fromName) + ' from Launch Planner_' + (link ? ' · <' + link + '|Open project>' : '') }] });
  await slack('chat.postMessage', { channel, text: esc(title), blocks: JSON.stringify(blocks.slice(0, 49)), unfurl_links: 'false' });
  return { ok: true };
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { ok: false, error: 'Use POST.' });
  try {
    const caller = await verifyCaller(req);
    let body;
    try { body = await req.json(); } catch (e) { throw new Refused(400, 'The request could not be read.'); }
    if (body.action === 'ping') return reply(req, 200, { ok: true, tokenSet: !!process.env.SLACK_BOT_TOKEN, channelSet: !!process.env.SLACK_CHANNEL_ID });
    if (body.action === 'dm') return reply(req, 200, await sendDm(caller, body));
    if (body.action === 'share') return reply(req, 200, await shareFile(caller, body));
    if (body.action === 'post') return reply(req, 200, await postList(caller, body));
    throw new Refused(400, 'Unknown action.');
  } catch (e) {
    if (e instanceof Refused) return reply(req, e.status, { ok: false, error: e.message });
    console.error(e);
    return reply(req, 500, { ok: false, error: 'Something went wrong sending to Slack.' });
  }
};
