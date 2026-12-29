// Decides when memory use deserves an alert. Pure logic: no Electron, no clock
// of its own and no shelling out, so the rules can be tested on any machine.
//
//   Level 1 (slow pulse):  total used is above the limit AND an app is above
//                          the app limit.
//   Level 2 (quick pulse): an app is above the app limit AND that same app is
//                          growing fast, whatever the total is.
//
// "Growing fast" is a hint to act soon, not proof of a leak.
const GB = 1024 ** 3;

const WINDOW_MS = 3 * 60000;    // growth is measured over this long
const WINDOW_SLACK_MS = 15000;  // samples are never exactly 30s apart
const GRACE_MS = 2 * 60000;     // apps balloon while starting up; ignore that
const CLIMB_MS = 55000;         // "still climbing" compares with a minute ago
const HOLD_MS = 60000;          // stay at level 2 this long after growth pauses

// Once an alert is on, a reading has to fall clearly below the limit to end it.
// Without that gap, hovering around 88% would switch the alert on and off.
const PCT_GAP = 2;
const APP_GAP = 0.95;

function createWatcher() {
  const seen = new Map(); // name -> { firstSeen, samples: [{ t, bytes }], fastAt }
  let latest = [];
  let source = null;
  let level = 0;
  let heavyBefore = new Set();

  function record(apps, from, now) {
    // Two ways of measuring give different figures for the same app, so a
    // switch between them would look like sudden growth. Start over instead.
    if (from !== source) {
      for (const s of seen.values()) s.samples = [];
      source = from;
    }
    const names = new Set(apps.map((a) => a.name));
    for (const name of seen.keys()) if (!names.has(name)) seen.delete(name);
    for (const { name, bytes } of apps) {
      let s = seen.get(name);
      if (!s) { s = { firstSeen: now, samples: [], fastAt: -Infinity }; seen.set(name, s); }
      if (now - s.firstSeen < GRACE_MS) continue;
      s.samples.push({ t: now, bytes });
      s.samples = s.samples.filter((x) => now - x.t <= WINDOW_MS + WINDOW_SLACK_MS);
    }
    latest = apps;
  }

  // How much an app gained within the window, or 0 if it has stopped climbing.
  function growth(name) {
    const samples = seen.get(name)?.samples || [];
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    const gained = last.bytes - Math.min(...samples.map((x) => x.bytes));
    const recent = samples.filter((x) => last.t - x.t >= CLIMB_MS).pop() || samples[0];
    return last.bytes - recent.bytes > gained * 0.1 ? gained : 0;
  }

  function assess({ pct, alertPct, appLimitGB, growthGB, now }) {
    const limit = appLimitGB * GB;
    const heavy = latest.filter((a) =>
      a.bytes > (heavyBefore.has(a.name) ? limit * APP_GAP : limit));
    heavyBefore = new Set(heavy.map((a) => a.name));

    const fast = [];
    for (const a of heavy) {
      const s = seen.get(a.name);
      const gained = growth(a.name);
      if (gained >= growthGB * GB) { s.fastAt = now; s.gained = gained; }
      if (now - s.fastAt < HOLD_MS) fast.push({ ...a, gained: s.gained });
    }

    const pctLimit = level > 0 ? alertPct - PCT_GAP : alertPct;
    if (fast.length) level = 2;
    else if (heavy.length && pct * 100 > pctLimit) level = 1;
    else level = 0;

    // The app to name: the biggest one that is behind this level.
    const pool = level === 2 ? fast : heavy;
    const cause = level ? pool.reduce((a, b) => (b.bytes > a.bytes ? b : a)) : null;
    return {
      level,
      heavy: heavy.map((a) => a.name),
      fast: fast.map((a) => a.name),
      cause: cause && { name: cause.name, bytes: cause.bytes, gained: cause.gained || 0 },
    };
  }

  return { record, assess };
}

module.exports = { createWatcher, GB };
