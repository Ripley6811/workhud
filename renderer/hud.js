/* eslint-env browser */
// The HUD renderer. It never touches the network and never sees a token: it just
// draws whatever the main process broadcasts, and reports UI intent back.

let state = null;
let cfg = null;

// Ids seen in the previous poll, so genuinely new arrivals can be highlighted.
let seenIds = { gmail: new Set(), slack: new Set() };
let firstPaint = true;

// Hover-peek: hovering the bar previews the dashboard and leaving it closes
// again, without touching the saved mode. The main process owns the detection,
// because the bar is a drag region and drag regions never deliver mouse events
// to the page.
let peeking = false;
// Stable nodes for the memory panel. It updates every 5 seconds, and rebuilding
// its DOM that often is what made numbers flash in and out of existence.
let memoryDom = null;
// Whether the rail is what opened the window, so closing it can undo that.
let railOpened = false;

const $ = (id) => document.getElementById(id);

/* --------------------------------------------------------------- helpers */

function bytes(n) {
  if (!n && n !== 0) return '--';
  const tb = n / 1024 ** 4;
  if (tb >= 1) return `${tb.toFixed(tb >= 10 ? 0 : 1)} TB`;
  const gb = n / 1024 ** 3;
  if (gb >= 100) return `${gb.toFixed(0)} GB`;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

// Disks are expressed as headroom: the meters read as fuel gauges that empty as
// you run out, and the colour follows how little is left.
function freeColour(freePct) {
  return freePct < 0.1 ? 'var(--bad)' : freePct < 0.25 ? 'var(--warn)' : 'var(--ok)';
}

// Memory is shown as how full it is. Red starts at the alert limit from
// Settings, amber a little before it.
function usedColour(usedPct) {
  const limit = (cfg && cfg.memoryAlertPct) || 88;
  return usedPct * 100 > limit ? 'var(--bad)' : usedPct * 100 > limit - 10 ? 'var(--warn)' : 'var(--ok)';
}

function pct(fraction) {
  return `${Math.round(fraction * 100)}%`;
}

function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text; // textContent, never innerHTML: this is remote data
  return n;
}

function show(node, on) { node.hidden = !on; }

/* ------------------------------------------------------------------- bar */

// The bar is wide, so the newest item rides along beside the count.
function setPreview(id, item, textOf) {
  const node = $(id);
  node.replaceChildren();
  if (!item) return;
  node.appendChild(el('span', 'who', `${item.from}: `));
  node.appendChild(document.createTextNode(textOf(item)));
}

// A dot pulses while there is something unseen, and stops the moment you
// hover the window - same as a phone's app-icon badge clearing when opened.
// It resumes only when the count genuinely goes up again, not just because
// you looked away; looking away is not "new mail arrived".
const unreadTrack = { gmail: { ack: false, last: 0 }, slack: { ack: false, last: 0 } };
function shouldPulseNew(key, ok, count) {
  const t = unreadTrack[key];
  if (count > t.last) t.ack = false;
  t.last = count;
  return !!(ok && count > 0 && !t.ack);
}
function acknowledgeUnread() {
  unreadTrack.gmail.ack = true;
  unreadTrack.slack.ack = true;
  // Looking at the window also ends a cell's "new message" pulse early.
  cellPulse.gmail.until = 0;
  cellPulse.slack.until = 0;
}

// The whole mail or Slack cell pulses for a set number of minutes (Settings)
// after the count goes up. The first reading after launch only primes the
// tracker, so opening the app with old unread mail does not set it off.
const cellPulse = {
  gmail: { primed: false, last: 0, until: 0 },
  slack: { primed: false, last: 0, until: 0 },
};
function noteArrivals(key, ok, count, minutes) {
  const t = cellPulse[key];
  if (!ok) return;
  if (t.primed && count > t.last && minutes > 0) t.until = Date.now() + minutes * 60000;
  t.primed = true;
  t.last = count;
}
function cellPulsing(key) {
  return Date.now() < cellPulse[key].until;
}

// The next meeting that has a real start time: all-day events never count
// down, so they never pulse or beep.
function nextTimedEvent() {
  const upcoming = (state && state.calendar && state.calendar.upcoming) || [];
  return upcoming.find((ev) => !ev.allDay && ev.startMs > Date.now()) || null;
}

// Meeting beep: a short double beep, repeated, starting a set number of
// minutes before a meeting (Settings). It stops when you click the calendar
// cell or when the meeting starts. Made with Web Audio, so there is no sound
// file to ship and nothing for the page's content policy to block.
const BEEP_EVERY_MS = 2000;
let audioCtx = null;
let ringingFor = null;   // id of the meeting currently beeping
let silencedFor = null;  // id of the meeting you clicked to silence
let lastBeepAt = 0;

function beep() {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    for (const offset of [0, 0.2]) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      // A quick fade in and out, so each beep starts and ends without a click.
      gain.gain.setValueAtTime(0.0001, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.3, t + offset + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.14);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t + offset);
      osc.stop(t + offset + 0.15);
    }
  } catch (e) { /* no audio device: the red pulse still shows */ }
}

// Memory siren: a rising and falling tone while a heavy app is growing fast.
// Off unless switched on in Settings. Clicking the memory rail silences it until
// the alert is over.
const SIREN_EVERY_MS = 2000;
let sirenOn = false;
let sirenSilenced = false;
let lastSirenAt = 0;

function soundSiren(now) {
  const a = (state.memory && state.memory.alert) || { level: 0 };
  if (!a.level) sirenSilenced = false;
  sirenOn = a.level === 2 && !!cfg.memorySiren && !a.quiet && !sirenSilenced;
  if (!sirenOn || now - lastSirenAt < SIREN_EVERY_MS - 100) return;
  lastSirenAt = now;
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(600, t);
    osc.frequency.linearRampToValueAtTime(1200, t + 0.7);
    osc.frequency.linearRampToValueAtTime(600, t + 1.4);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.05);
    gain.gain.setValueAtTime(0.25, t + 1.3);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t);
    osc.stop(t + 1.45);
  } catch (e) { /* no audio device: the pulse still shows */ }
}

// The time-driven parts of the bar: the pulsing cells and the meeting beep.
// These run on their own one-second tick so they start and stop on time, not
// up to 20 seconds late.
function paintAlerts() {
  if (!state || !cfg) return;
  const now = Date.now();
  const c = state.calendar || {};
  const ev = cfg.showCalendar && c.ok ? nextTimedEvent() : null;
  const leadMs = (cfg.meetingPulseMinutes || 0) * 60000;
  const meetingSoon = !!(ev && leadMs > 0 && ev.startMs - now <= leadMs);
  const seg = $('seg-calendar');
  seg.classList.toggle('pulse-meeting', meetingSoon);

  const beepMs = (cfg.meetingBeepMinutes || 0) * 60000;
  const ring = !!(ev && beepMs > 0 && ev.startMs - now <= beepMs && silencedFor !== ev.id);
  ringingFor = ring ? ev.id : null;
  if (ring && now - lastBeepAt >= BEEP_EVERY_MS) {
    lastBeepAt = now;
    beep();
  }
  // While ringing the cell stops being a drag handle, so a click reaches it.
  seg.classList.toggle('ringing', ring);
  seg.title = ring ? 'Meeting starting - click to silence' : (seg.dataset.baseTitle || '');
  soundSiren(now);
  $('seg-gmail').classList.toggle('pulse-new', cfg.showGmail && cellPulsing('gmail'));
  $('seg-slack').classList.toggle('pulse-new', cfg.showSlack && cellPulsing('slack'));
}

function paintBar() {
  if (!state || !cfg) return;

  const g = state.gmail || {};
  show($('seg-gmail'), cfg.showGmail);
  $('gmail-count').textContent = g.ok ? String(g.count) : '--';
  $('gmail-count').classList.toggle('alert', !!(g.ok && g.count));
  const gmailPulse = shouldPulseNew('gmail', g.ok, g.count);
  noteArrivals('gmail', g.ok, g.count, cfg.mailPulseMinutes);
  $('gmail-dot').className = `dot${g.needsSetup ? ' setup' : g.error ? ' err' : gmailPulse ? ' new' : ''}`;
  $('seg-gmail').title = g.needsSetup ? 'Not connected - open Settings' : g.error || `Inbox: ${g.account || ''}`;
  setPreview('gmail-preview', (g.items || [])[0], (it) => it.subject);

  const c = state.calendar || {};
  show($('seg-calendar'), cfg.showCalendar);
  const upcoming = c.upcoming || [];
  const next = upcoming[0] || null;
  const parts = countdownParts(c, next);
  const calCount = $('cal-bar-count');
  calCount.className = 'count';
  if (parts.now) calCount.classList.add('alert');
  calCount.textContent = parts.count;
  $('cal-bar-unit').textContent = parts.unit;
  $('cal-bar-dot').className = `dot${c.needsSetup || c.needsReconsent ? ' setup' : c.error ? ' err' : parts.now ? ' now' : ''}`;
  $('seg-calendar').dataset.baseTitle = c.needsSetup ? 'Not connected - open Settings'
    : c.needsReconsent ? 'Sign in with Google again to grant Calendar access'
    : c.error || (next ? next.title : 'No upcoming events');
  $('seg-calendar').title = $('seg-calendar').dataset.baseTitle;

  const s = state.slack || {};
  show($('seg-slack'), cfg.showSlack);
  $('slack-count').textContent = s.ok ? String(s.count) : '--';
  $('slack-count').classList.toggle('alert', !!(s.ok && s.count));
  const slackPulse = shouldPulseNew('slack', s.ok, s.count);
  noteArrivals('slack', s.ok, s.count, cfg.slackPulseMinutes);
  $('slack-dot').className = `dot${s.needsSetup ? ' setup' : s.error ? ' err' : slackPulse ? ' new' : ''}`;
  $('seg-slack').title = s.needsSetup ? 'Not connected - open Settings' : s.error || `Slack: ${s.account || ''}`;
  setPreview('slack-preview', (s.items || [])[0], (it) => it.text);

  show($('rail'), cfg.showMemory);
  paintMemory(state.memory || {});
  paintAlerts();

  const st = $('status');
  st.classList.toggle('busy', !!state.polling);
  st.classList.toggle('paused', !state.polling && !!state.paused);
  const stamp = ago(state.lastPoll);
  st.textContent = state.polling ? 'refreshing'
    : state.paused === 'locked' ? 'paused while locked'
    : state.paused ? 'paused'
    : !state.lastPoll ? ''
    : stamp === 'now' ? 'just now' : `${stamp} ago`;
  st.title = state.paused && state.lastPoll ? `Last checked ${ago(state.lastPoll)} ago` : '';

  // The pause button shows what pressing it will do: two bars to pause, a
  // play arrow to resume. Paused by the lock screen counts as syncing here,
  // since unlocking resumes it on its own.
  const pb = $('btn-pause');
  const manual = !!cfg.syncPaused;
  pb.classList.toggle('paused', manual);
  pb.textContent = manual ? '\u25B6' : '\u275A\u275A';
  pb.title = manual ? 'Syncing is paused - click to resume' : 'Pause syncing';
}

function paintMemory(m) {
  const usedFrac = m.total ? (m.used || 0) / m.total : 0;
  $('mem-pct').textContent = m.total ? pct(usedFrac) : '--';
  $('mem-detail').textContent = m.total ? `${bytes(m.used)} of ${bytes(m.total)}` : 'memory';
  const fill = $('mem-fill');
  // The meter fills with what is used, so it grows as memory fills. Which axis
  // it grows along depends on the layout, so CSS reads this rather than a
  // hard-coded height.
  fill.style.setProperty('--share', `${Math.min(100, usedFrac * 100)}%`);
  fill.style.background = usedColour(usedFrac);

  const alert = m.alert || { level: 0 };
  $('rail').classList.toggle('alert-slow', alert.level === 1);
  $('rail').classList.toggle('alert-fast', alert.level === 2);
  $('btn-force-quit').classList.toggle('alert', alert.level > 0);

  const lines = [];
  if (alert.level === 2) lines.push(`${alert.cause.name} is growing fast: ${bytes(alert.cause.bytes)}`, '');
  if (alert.level === 1) lines.push(`Almost full. Biggest app: ${alert.cause.name}, ${bytes(alert.cause.bytes)}`, '');
  if (m.total) {
    lines.push(`Memory: ${bytes(m.used)} used of ${bytes(m.total)} (${pct(usedFrac)})`);
    lines.push(sirenOn ? 'Click to silence the siren' : 'Click to expand');
    const heaviest = (m.processes || []).slice(0, 4);
    if (heaviest.length) {
      lines.push('');
      lines.push('Heaviest:');
      for (const p of heaviest) lines.push(`  ${p.name}  ${bytes(p.bytes)}`);
    }
  } else {
    lines.push('Memory');
  }
  $('rail').title = lines.join('\n');
}

/* --------------------------------------------------------------- columns */

function emptyBlock(title, detail, actionLabel, onAction) {
  const box = el('div', 'empty');
  box.appendChild(el('b', null, title));
  if (detail) box.appendChild(el('div', 'err-text', detail));
  if (actionLabel) {
    const b = el('button', 'ghost', actionLabel);
    b.addEventListener('click', onAction);
    box.appendChild(b);
  }
  return box;
}

function messageRow({ who, what, sub, when, tag, url, fresh }) {
  const row = el('div', `row${fresh ? ' fresh' : ''}`);
  row.appendChild(el('span', 'who', who));
  const w = el('span', 'what', what);
  if (sub) w.appendChild(el('span', 'sub', sub));
  row.appendChild(w);
  if (tag) row.appendChild(el('span', 'tag', tag));
  row.appendChild(el('span', 'when', when));
  if (url) row.addEventListener('click', () => window.hud.openExternal(url));
  return row;
}

function paintGmailColumn() {
  const g = state.gmail || {};
  const body = $('gmail-body');
  body.replaceChildren();

  const count = $('gmail-col-count');
  show(count, !!(g.ok && g.count));
  count.textContent = String(g.count || 0);
  $('gmail-meta').textContent = g.ok ? (g.account || '') : '';

  if (!cfg.showGmail) return body.appendChild(emptyBlock('Email is switched off', 'Turn it back on in Settings.'));
  if (g.needsSetup) {
    return body.appendChild(emptyBlock('Gmail not connected',
      'Sign in with Google in Settings.', 'Open Settings', () => window.hud.openSettings()));
  }
  if (g.error) return body.appendChild(emptyBlock('Could not reach Gmail', g.error, 'Retry', () => window.hud.pollNow()));
  if (!g.items || !g.items.length) return body.appendChild(emptyBlock('Inbox zero', 'Nothing unread.'));

  const next = new Set();
  for (const it of g.items) {
    next.add(it.id);
    body.appendChild(messageRow({
      who: it.from, what: it.subject, sub: it.snippet, when: ago(it.ts), url: it.url,
      fresh: !firstPaint && !seenIds.gmail.has(it.id),
    }));
  }
  seenIds.gmail = next;
  return undefined;
}

function paintSlackColumn() {
  const s = state.slack || {};
  const body = $('slack-body');
  body.replaceChildren();

  const count = $('slack-col-count');
  show(count, !!(s.ok && s.count));
  count.textContent = String(s.count || 0);
  $('slack-meta').textContent = s.ok ? (s.account || '') : '';
  show($('slack-mark'), !!(s.ok && s.items && s.items.length));

  if (!cfg.showSlack) return body.appendChild(emptyBlock('Slack is switched off', 'Turn it back on in Settings.'));
  if (s.needsSetup) {
    return body.appendChild(emptyBlock('Slack not connected',
      'Paste a Slack user token in Settings.', 'Open Settings', () => window.hud.openSettings()));
  }
  if (s.error) return body.appendChild(emptyBlock('Could not reach Slack', s.error, 'Retry', () => window.hud.pollNow()));
  if (!s.items || !s.items.length) return body.appendChild(emptyBlock('All caught up', 'No new messages since you last looked.'));

  const next = new Set();
  for (const it of s.items) {
    const key = `${it.channel}:${it.ts}`;
    next.add(key);
    body.appendChild(messageRow({
      who: it.from, what: it.text, when: ago(it.tsMs), url: it.url,
      tag: it.where === 'DM' ? '' : it.where,
      fresh: !firstPaint && !seenIds.slack.has(key),
    }));
  }
  seenIds.slack = next;
  return undefined;
}

// A labelled gauge: name and share on top, bar, then the amounts. RAM and each
// disk get the same row, but RAM fills with what is used and disks with what is
// free.
function gaugeRow(name) {
  const row = el('div', 'disk');
  const top = el('div', 'top');
  top.appendChild(el('span', 'who', name));
  const share = el('span', 'pct', '--');
  top.appendChild(share);
  row.appendChild(top);
  const bar = el('span', 'bar');
  const fill = el('i');
  bar.appendChild(fill);
  row.appendChild(bar);
  const sub = el('div', 'sub', '');
  row.appendChild(sub);
  return { row, fill, share, sub };
}

// The row's own label says what it is, so it needs no section heading above it.
function paintGauge(g, free, total) {
  const frac = total ? free / total : 0;
  g.fill.style.width = `${Math.round(frac * 100)}%`;
  g.fill.style.background = freeColour(frac);
  g.share.textContent = `${pct(frac)} free`;
  g.share.style.color = freeColour(frac);
  g.sub.textContent = `${bytes(free)} of ${bytes(total)}`;
  return frac;
}

function paintUsedGauge(g, used, total) {
  const frac = total ? used / total : 0;
  g.fill.style.width = `${Math.round(frac * 100)}%`;
  g.fill.style.background = usedColour(frac);
  g.share.textContent = `${pct(frac)} used`;
  g.share.style.color = usedColour(frac);
  g.sub.textContent = `${bytes(used)} of ${bytes(total)}`;
  return frac;
}

// Opens the macOS Force Quit window, from the bomb on the bar or the button in
// the memory panel. If macOS will not allow it, the panel says what to do.
let forceQuitNote = '';
async function openForceQuit() {
  const r = await window.hud.forceQuit();
  forceQuitNote = r.ok ? ''
    : r.needsPermission ? 'Allow WorkHUD under System Settings > Privacy & Security > Accessibility, then try again.'
    : `macOS did not allow it, so each app now has its own Quit button. (${r.error})`;
  if (forceQuitNote) await openAppList(); // the bar has no room for a message
  if (cfg.showMemoryColumn) paintMemoryColumn();
}

function forceQuitRow() {
  const row = el('div', 'force-quit');
  const b = el('button', 'ghost', 'Open Force Quit');
  b.addEventListener('click', openForceQuit);
  row.appendChild(b);
  const note = el('div', 'note');
  row.appendChild(note);
  return { row, note };
}

function buildMemoryDom(body) {
  body.replaceChildren();

  // Disks first, then RAM and its own process breakdown - the two RAM
  // sections sit adjacent this way, rather than with Disks wedged between.
  const diskHead = el('div', 'section', 'Disks');
  const disks = el('div');
  body.appendChild(diskHead);
  body.appendChild(disks);

  const ram = gaugeRow('RAM');
  body.appendChild(ram.row);

  const procHead = el('div', 'section', 'RAM by app');
  const procs = el('div');
  body.appendChild(procHead);
  body.appendChild(procs);
  const forceQuit = forceQuitRow();
  show(forceQuit.row, !!window.hud.isMac);
  body.appendChild(forceQuit.row);

  return { ram, disks, diskHead, procs, procHead, forceQuit, diskKey: null, diskRows: [], procKey: null, procRows: [] };
}

function paintMemoryColumn() {
  const m = state.memory || {};
  const body = $('memory-body');
  if (!memoryDom || !body.contains(memoryDom.procs)) memoryDom = buildMemoryDom(body);


  const ramFrac = paintUsedGauge(memoryDom.ram, m.used || 0, m.total || 0);
  memoryDom.ram.row.title = `RAM - ${bytes(m.used)} used of ${bytes(m.total)} (${pct(ramFrac)} used)`;
  $('memory-meta').textContent = '';
  memoryDom.forceQuit.note.textContent = forceQuitNote;
  show(memoryDom.forceQuit.note, !!forceQuitNote);

  const disks = cfg.showDisks ? (m.disks || []) : [];
  show(memoryDom.diskHead, disks.length > 0);

  // Rows are rebuilt only when the set of drives changes. This panel repaints
  // every five seconds, and rebuilding its DOM that often is what made the
  // figures flash in and out of view.
  const diskKey = disks.map((d) => d.name).join('|');
  if (diskKey !== memoryDom.diskKey) {
    memoryDom.diskKey = diskKey;
    memoryDom.diskRows = [];
    memoryDom.disks.replaceChildren();
    for (const d of disks) {
      const g = gaugeRow(d.name);
      memoryDom.disks.appendChild(g.row);
      memoryDom.diskRows.push(g);
    }
  }
  disks.forEach((d, i) => {
    const g = memoryDom.diskRows[i];
    if (!g) return;
    const frac = paintGauge(g, d.free, d.total);
    g.row.title = `${d.name} - ${bytes(d.free)} free of ${bytes(d.total)} (${pct(frac)} free)`;
  });

  const procs = m.processes || [];
  show(memoryDom.procHead, procs.length > 0);
  const quit = (p) => !!(cfg.showQuitButtons && p.canQuit);
  const procKey = procs.map((p) => `${p.name}:${quit(p)}`).join('|');
  if (procKey !== memoryDom.procKey) {
    memoryDom.procKey = procKey;
    memoryDom.procRows = [];
    memoryDom.procs.replaceChildren();
    for (const p of procs) {
      const row = el('div', 'proc');
      row.appendChild(el('span', 'who', p.name));
      const size = el('span', 'when', '--');
      row.appendChild(size);
      if (quit(p)) {
        const b = el('button', 'ghost', 'Quit');
        b.addEventListener('click', async () => {
          const r = await window.hud.quitApp(p.name);
          b.title = r.ok ? '' : r.error;
          b.classList.toggle('err-text', !r.ok);
        });
        row.appendChild(b);
      }
      memoryDom.procs.appendChild(row);
      memoryDom.procRows.push({ row, size });
    }
  }
  procs.forEach((p, i) => {
    const r = memoryDom.procRows[i];
    if (!r) return;
    r.size.textContent = bytes(p.bytes);
    // Over the limit is a steady colour; it flashes only during an alert.
    r.row.classList.toggle('over', !!p.over);
    r.row.classList.toggle('flash', !!(p.over && m.alert && m.alert.level));
  });
}

function fmtTime(ms) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function fmtWhen(ev) {
  if (!ev) return '';
  if (ev.allDay) return 'All day';
  return `${fmtTime(ev.startMs)} - ${fmtTime(ev.endMs)}`;
}

function paintEventPanel(idx, ev, on) {
  const panel = $(`cal-ev-${idx}`);
  show(panel, on);
  if (!on) return;
  $(`cal-ev-${idx}-label`).textContent = idx === 0 ? 'Next' : 'Then';
  panel.classList.toggle('empty', !ev);
  $(`cal-ev-${idx}-title`).textContent = ev ? ev.title : 'Nothing scheduled';
  $(`cal-ev-${idx}-when`).textContent = fmtWhen(ev);
}

// Shared by the compact bar segment and the dashboard column's big countdown,
// so the two can never disagree about how long until the next meeting.
function countdownParts(c, next) {
  if (c.needsSetup || c.needsReconsent) return { count: '--', unit: c.needsReconsent ? 'reconnect' : 'not connected' };
  if (c.error) return { count: '--', unit: 'error' };
  if (!next) return { count: '--', unit: 'no events' };

  const now = Date.now();
  if (now >= next.startMs && now < next.endMs) return { count: 'NOW', unit: 'in progress', now: true };

  const mins = Math.max(0, Math.round((next.startMs - now) / 60000));
  if (mins < 60) return { count: String(mins), unit: mins === 1 ? 'minute' : 'minutes', soon: mins <= 5 };
  if (mins < 60 * 24) return { count: String(Math.round(mins / 60)), unit: 'hours' };
  return { count: String(Math.round(mins / 60 / 24)), unit: 'days' };
}

function paintCalendarColumn() {
  const c = state.calendar || {};
  const upcoming = c.upcoming || [];
  const next = upcoming[0] || null;
  const parts = countdownParts(c, next);
  const countEl = $('cal-count');
  const unitEl = $('cal-unit');
  countEl.className = 'cal-count';
  if (parts.now) countEl.classList.add('now');
  if (parts.soon) countEl.classList.add('soon');
  countEl.textContent = parts.count;
  unitEl.textContent = parts.unit;

  const panelCount = cfg.calendarPanelCount || 2;
  for (let i = 0; i < 4; i++) paintEventPanel(i, upcoming[i] || null, i < panelCount);
}

function paintDash() {
  if (!cfg.expanded && !peeking) return;
  paintGmailColumn();
  paintSlackColumn();
  if (cfg.showCalendar) paintCalendarColumn();
  if (cfg.showMemoryColumn) paintMemoryColumn();
}

/* ----------------------------------------------------------------- modes */

function applyMode() {
  const on = !!(cfg.expanded || peeking);
  document.body.classList.toggle('expanded', on);
  document.body.classList.toggle('vertical', !!cfg.vertical);
  show($('dash'), on);
  show($('col-gmail'), cfg.showGmail);
  show($('col-calendar'), cfg.showCalendar);
  show($('col-slack'), cfg.showSlack);
  show($('col-memory'), on && cfg.showMemory && cfg.showMemoryColumn);

  const btn = $('btn-expand');
  // The chevron points the way the window will grow.
  btn.textContent = cfg.vertical
    ? (cfg.expanded ? '◀' : '▶')
    : (cfg.expanded ? '▲' : '▼');
  btn.title = cfg.expanded ? 'Collapse to the bar'
    : peeking ? 'Keep it open'
    : 'Expand';
  $('rail').classList.toggle('on', !!cfg.showMemoryColumn);
  $('btn-pin').classList.toggle('on', !!cfg.pinned);
  $('btn-pin').title = cfg.pinned ? 'Pinned on top - click to unpin' : 'Keep on top of other windows';
  document.documentElement.style.setProperty('--bar-h', `${cfg.hudHeight}px`);
}

async function setConfig(partial) {
  cfg = await window.hud.saveConfig(partial);
  if (cfg.expanded) peeking = false; // a deliberate expand supersedes a peek
  applyMode();
  paintBar();
  paintDash();
}

/* ------------------------------------------------------------------ wire */

// The segments are drag handles, not buttons - the chevron expands.
$('btn-expand').addEventListener('click', () => setConfig({ expanded: !cfg.expanded }));
$('btn-pin').addEventListener('click', () => setConfig({ pinned: !cfg.pinned }));
$('btn-pause').addEventListener('click', () => setConfig({ syncPaused: !cfg.syncPaused }));
$('btn-refresh').addEventListener('click', () => window.hud.pollNow());
show($('btn-force-quit'), !!window.hud.isMac);
$('btn-force-quit').addEventListener('click', openForceQuit);
$('btn-settings').addEventListener('click', () => window.hud.openSettings());
$('slack-mark').addEventListener('click', () => window.hud.slackMarkSeen(state.slack.items));
// Clicking the calendar cell silences the beep for this meeting only; the
// next one still beeps. The cell only takes clicks while it is ringing.
$('seg-calendar').addEventListener('click', () => {
  if (!ringingFor) return;
  silencedFor = ringingFor;
  paintAlerts();
});

// The rail opens the memory detail panel, expanding the window if it has to.
// Closing it again undoes that expand only if the rail is what caused it.
function openAppList() {
  if (cfg.showMemoryColumn && cfg.expanded) return undefined;
  railOpened = !cfg.expanded;
  return setConfig({ showMemoryColumn: true, expanded: true });
}
window.hud.onOpenAppList(() => { if (cfg) openAppList(); });

$('rail').addEventListener('click', () => {
  if (sirenOn) { // the first click only stops the noise
    sirenSilenced = true;
    sirenOn = false;
    paintMemory(state.memory);
    return;
  }
  if (!cfg.showMemoryColumn || !cfg.expanded) {
    openAppList();
  } else {
    const collapse = railOpened;
    railOpened = false;
    setConfig({ showMemoryColumn: false, expanded: collapse ? false : cfg.expanded });
  }
});

window.hud.onPeek((on) => {
  if (peeking === on) return;
  peeking = on;
  applyMode();
  paintDash();
});

window.hud.onHover((over) => {
  if (!over) return; // only "looked" clears anything; looking away does nothing
  acknowledgeUnread();
  paintBar();
});

window.hud.onState((s) => {
  state = s;
  window.hud.getConfig().then((c) => {
    cfg = c;
    applyMode();
    paintBar();
    paintDash();
    firstPaint = false;
  });
});

// Memory ticks far more often than a poll, so it gets its own light path.
window.hud.onMemory((m) => {
  if (!state) return;
  // Merge, not replace: the fast tick carries no process list.
  state.memory = { ...state.memory, ...m };
  paintMemory(state.memory);
  if (cfg && (cfg.expanded || peeking) && cfg.showMemoryColumn) paintMemoryColumn();
});

setInterval(paintAlerts, 1000);

// Keep the relative stamps honest between polls.
setInterval(() => {
  if (!state || state.polling) return;
  paintBar();
  if (cfg && (cfg.expanded || peeking)) paintDash();
}, 20000);

(async () => {
  cfg = await window.hud.getConfig();
  state = await window.hud.getState();
  applyMode();
  paintBar();
  paintDash();
  firstPaint = false;
})();
