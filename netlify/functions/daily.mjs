// Scheduled Slack check (runs on Netlify on weekday mornings; nobody has to have the planner open).
//
//   Every weekday: tells people about things that became late since the last run
//                  (a stage they own, a task assigned to them, one of their reminders, or work on a project they own).
//   Mondays also:  sends each person their weekly summary.
//
// Only people who switched the matching notice on in their Profile get a message.
//
// Needs these Netlify environment variables. Without them it does nothing:
//   SLACK_BOT_TOKEN           the Slack app's bot token (same one the other function uses)
//   FIREBASE_SERVICE_ACCOUNT  the full JSON of a Firebase service-account key, so it can read projects, profiles and reminders
// Optional:
//   TEAM_TIMEZONE             defaults to America/Los_Angeles; decides what "today" is
//   SITE_URL                  defaults to the GitHub Pages address; used for the link in each message

import { createSign } from 'node:crypto';
import { decodeFields, lateNotices, lateMessage, weeklySummary, TEAM_DOMAIN } from '../lib/digest.mjs';

// 16:00 UTC, Monday to Friday: 8am Pacific in winter, 9am in summer.
export const config = { schedule: '0 16 * * 1-5' };

const PROJECT_ID = 'launch-planner-ed4d7';

async function googleToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600 });
  const jwt = unsigned + '.' + createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString() });
  const data = await r.json();
  if (!data.access_token) throw new Error('Google sign-in for the service account failed: ' + (data.error_description || data.error || r.status));
  return data.access_token;
}

async function readCollection(token, name) {
  const docs = [];
  let page = '';
  do {
    const r = await fetch('https://firestore.googleapis.com/v1/projects/' + PROJECT_ID + '/databases/(default)/documents/' + name + '?pageSize=300' + (page ? '&pageToken=' + encodeURIComponent(page) : ''), { headers: { authorization: 'Bearer ' + token } });
    const data = await r.json();
    if (!r.ok) throw new Error('Could not read ' + name + ': ' + ((data.error && data.error.message) || r.status));
    (data.documents || []).forEach((d) => docs.push({ id: d.name.split('/').pop(), ...decodeFields(d.fields) }));
    page = data.nextPageToken || '';
  } while (page);
  return docs;
}

async function slack(method, params) {
  const r = await fetch('https://slack.com/api/' + method, { method: 'POST', headers: { authorization: 'Bearer ' + process.env.SLACK_BOT_TOKEN, 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: new URLSearchParams(params).toString() });
  const data = await r.json().catch(() => ({ ok: false, error: 'bad_response' }));
  if (!data.ok) throw new Error(method + ': ' + data.error);
  return data;
}
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function dm(email, heading, body, link) {
  const who = (await slack('users.lookupByEmail', { email })).user;
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: '*' + esc(heading) + '*' } },
    { type: 'section', text: { type: 'mrkdwn', text: esc(body).slice(0, 2900) } },
    ...(link ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: '<' + link + '|Open your dashboard> · change what you receive under Profile' }] }] : []),
  ];
  await slack('chat.postMessage', { channel: who.id, text: heading, blocks: JSON.stringify(blocks), unfurl_links: 'false' });
}

export default async () => {
  if (!process.env.SLACK_BOT_TOKEN || !process.env.FIREBASE_SERVICE_ACCOUNT) { console.log('Scheduled Slack check skipped: SLACK_BOT_TOKEN or FIREBASE_SERVICE_ACCOUNT is not set.'); return; }
  let sa; try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT); } catch (e) { console.error('FIREBASE_SERVICE_ACCOUNT is not valid JSON.'); return; }
  const tz = process.env.TEAM_TIMEZONE || 'America/Los_Angeles';
  const site = (process.env.SITE_URL || 'https://baileyndickey.github.io/Launch-Planner/').replace(/\/?$/, '/');
  const link = site + 'home.html';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(new Date());
  // The check before this one was yesterday, or Friday when today is Monday.
  const back = weekday === 'Mon' ? 3 : 1;
  const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - back);
  const since = d.toISOString().slice(0, 10);

  const token = await googleToken(sa);
  const [projects, profiles, reminders] = await Promise.all([readCollection(token, 'projects'), readCollection(token, 'profiles'), readCollection(token, 'reminders')]);
  const wants = (email, kind) => { const p = profiles.find((x) => String(x.id).toLowerCase() === email); return !!(p && p.notify && p.notify[kind]); };
  let sent = 0, failed = 0;
  const send = async (email, heading, body) => { try { await dm(email, heading, body, link); sent++; } catch (e) { failed++; console.error('Could not message ' + email + ': ' + e.message); } };

  const late = lateNotices(projects, reminders, today, since);
  for (const email of Object.keys(late)) {
    if (!email.endsWith('@' + TEAM_DOMAIN)) continue;
    const n = { mine: wants(email, 'late') ? late[email].mine : [], owned: wants(email, 'ownerLate') ? late[email].owned : [] };
    const body = lateMessage(n);
    if (body) await send(email, 'Now late in Launch Planner', body);
  }
  if (weekday === 'Mon') {
    for (const p of profiles) {
      const email = String(p.id).toLowerCase();
      if (!email.endsWith('@' + TEAM_DOMAIN) || !wants(email, 'weekly')) continue;
      const body = weeklySummary(email, projects, reminders, today);
      if (body) await send(email, 'Your week in Launch Planner', body);
    }
  }
  console.log('Scheduled Slack check done for ' + today + ' (' + weekday + '): ' + sent + ' sent, ' + failed + ' failed.');
};
