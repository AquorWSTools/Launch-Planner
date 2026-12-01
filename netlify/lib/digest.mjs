// Works out who should hear what from the scheduled Slack check. Pure functions: data in, messages out.
// Dates are plain YYYY-MM-DD strings throughout, compared as text.

export const TEAM_DOMAIN = 'aquorwatersystems.com';
const emailOf = (key) => (key && !String(key).includes('@') ? key + '@' + TEAM_DOMAIN : String(key || '')).toLowerCase();
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(a + 'T12:00:00Z') - new Date(b + 'T12:00:00Z')) / 86400000);
const nice = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const cap1 = (k) => String(k || '').split('@')[0].replace(/^./, (c) => c.toUpperCase());
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const lateBy = (iso, today) => 'late by ' + plural(daysBetween(today, iso), 'day');

// One project, read the same way the dashboard reads it.
export function readProject(p) {
  const s = p.state || {};
  const defs = Array.isArray(s.customStages) ? s.customStages : [];
  const owners = s.stageOwners || {};
  const po = s.projectOwner || '';
  const done = (key, x) => !!((x && x.done) || (s.stageComplete || {})[key] || ((s.stageProgress || {})[key] || {}).ended);
  const stages = (Array.isArray(p.schedule) ? p.schedule : []).filter((x) => x && x.start && x.end).map((x) => ({
    key: x.key, label: String(((defs.find((d) => d && d.key === x.key) || {}).label) || x.key || 'Stage').trim(),
    start: x.start, end: x.end, done: done(x.key, x), owner: owners[x.key] || po,
  }));
  const ci = stages.findIndex((x) => !x.done);
  const tasks = (Array.isArray(s.customTasks) ? s.customTasks : []).filter((t) => t && t.id && !(s.doneTasks || {})[t.id]).map((t) => {
    const st = stages.find((x) => x.key === t.stage);
    // "owner" on a checklist task means whoever owns that task's stage.
    // Names that came pre-filled with the old starting checklist do not count as assignments. A project that has
    // been opened and saved since (todoAssignReset) no longer carries them; until then they are ignored here.
    // Tasks handed out through the "Assign to" pop-up have ids starting with "a" and always count.
    const given = s.todoAssignReset || /^a/.test(String(t.id)) ? (Array.isArray(t.assignees) ? t.assignees : []) : ['owner'];
    const who = given.map((a) => (a === 'owner' ? (st && st.owner) || '' : a)).filter(Boolean);
    return { text: String(t.text || ''), stage: st ? st.label : '', stageDone: !st || st.done, due: (s.taskDue || {})[t.id] || (st ? st.end : ''), who: [...new Set(who)] };
  });
  return { id: p.id, name: p.name || s.productName || 'Project', live: !p.archived && !s.isLaunched, launched: !!s.isLaunched, archived: !!p.archived,
    owner: po, stages, current: ci >= 0 ? stages[ci] : null, currentIndex: ci, tasks, launchDate: p.launchDate || (stages.length ? stages[stages.length - 1].end : '') };
}

// Things that became late since the last weekday run: due on or after `since` and before `today`.
// Returns { email: { mine: [lines], owned: [lines] } }.
export function lateNotices(projects, reminders, today, since) {
  const out = {};
  const add = (key, bucket, line) => { const e = emailOf(key); if (!e) return; (out[e] = out[e] || { mine: [], owned: [] })[bucket].push(line); };
  const fresh = (iso) => !!iso && iso >= since && iso < today;
  projects.map(readProject).filter((p) => p.live).forEach((p) => {
    const cur = p.current;
    if (cur && fresh(cur.end)) {
      const line = '*' + cur.label + '* on ' + p.name + ' was due ' + nice(cur.end);
      if (cur.owner) add(cur.owner, 'mine', line);
      if (p.owner && p.owner !== cur.owner) add(p.owner, 'owned', line + (cur.owner ? ' (stage owner: ' + cap1(cur.owner) + ')' : ' (no stage owner)'));
    }
    p.tasks.filter((t) => !t.stageDone && fresh(t.due)).forEach((t) => {
      const line = 'Task "' + t.text + '" on ' + p.name + (t.stage ? ' · ' + t.stage : '') + ' was due ' + nice(t.due);
      t.who.forEach((k) => add(k, 'mine', line));
      if (p.owner && !t.who.includes(p.owner)) add(p.owner, 'owned', line);
    });
  });
  reminders.filter((r) => r && !r.done && r.to && fresh(String(r.due || '').slice(0, 10))).forEach((r) => {
    add(r.to, 'mine', '"' + r.text + '"' + (r.projectName ? ' · ' + r.projectName : '') + ' was due ' + nice(String(r.due).slice(0, 10)));
  });
  return out;
}

// Monday summary for one person (email). Returns the message text, or '' when there is nothing to say.
export function weeklySummary(email, projects, reminders, today) {
  const mine = (key) => emailOf(key) === email;
  const ps = projects.map(readProject).filter((p) => p.live);
  const due = (iso) => (!iso ? '' : iso < today ? lateBy(iso, today) : iso === today ? 'due today' : 'due ' + nice(iso));
  const cap = (list, n) => list.slice(0, n).concat(list.length > n ? ['…and ' + (list.length - n) + ' more'] : []);

  const tasks = reminders.filter((r) => r && !r.done && String(r.to || '').toLowerCase() === email)
    .sort((a, b) => String(a.due || '').localeCompare(String(b.due || '')))
    .map((r) => '• ' + r.text + (r.projectName ? ' · ' + r.projectName : '') + (r.due ? ' — ' + due(String(r.due).slice(0, 10)) : ''));

  const now = [], soon = [];
  ps.forEach((p) => p.stages.forEach((x, i) => {
    if (x.done || !mine(x.owner) || p.currentIndex < 0) return;
    if (i === p.currentIndex) now.push({ sort: x.end, line: '• *' + x.label + '* on ' + p.name + ' — ' + due(x.end) });
    else if (x.start <= addDays(today, 14)) soon.push({ sort: x.start, line: '• *' + x.label + '* on ' + p.name + ' — ' + (x.start < today ? 'was expected ' + nice(x.start) + ', ' + lateBy(x.start, today) : 'starts ' + nice(x.start)) });
  }));
  const byDate = (a, b) => a.sort.localeCompare(b.sort);

  const owned = ps.filter((p) => mine(p.owner)).sort((a, b) => String(a.launchDate).localeCompare(String(b.launchDate))).map((p) => {
    const c = p.current;
    return '• *' + p.name + '* — ' + (c ? c.label + ', ' + (c.end < today ? lateBy(c.end, today) : 'on track') : 'ready to launch') + (p.launchDate ? ' · launch ' + nice(p.launchDate) : '');
  });

  const parts = [];
  if (tasks.length) parts.push('*Your tasks (' + tasks.length + ')*\n' + cap(tasks, 8).join('\n'));
  if (now.length) parts.push('*Stages with you now (' + now.length + ')*\n' + cap(now.sort(byDate).map((x) => x.line), 8).join('\n'));
  if (soon.length) parts.push('*Coming to you in the next two weeks (' + soon.length + ')*\n' + cap(soon.sort(byDate).map((x) => x.line), 8).join('\n'));
  if (owned.length) parts.push('*Projects you own (' + owned.length + ')*\n' + cap(owned, 10).join('\n'));
  return parts.join('\n\n');
}

export function lateMessage(n) {
  const parts = [];
  if (n.mine.length) parts.push('*Yours*\n' + n.mine.slice(0, 12).map((l) => '• ' + l).join('\n'));
  if (n.owned.length) parts.push('*On projects you own*\n' + n.owned.slice(0, 12).map((l) => '• ' + l).join('\n'));
  return parts.join('\n\n');
}

// Firestore's REST format -> plain values.
export function decode(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return decodeFields((v.mapValue || {}).fields);
  if ('arrayValue' in v) return ((v.arrayValue || {}).values || []).map(decode);
  return null;
}
export function decodeFields(fields) { const o = {}; Object.keys(fields || {}).forEach((k) => { o[k] = decode(fields[k]); }); return o; }
