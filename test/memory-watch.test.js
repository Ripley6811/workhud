const test = require('node:test');
const assert = require('node:assert');
const { createWatcher, GB } = require('../src/memory-watch');

const LIMITS = { alertPct: 88, appLimitGB: 5, growthGB: 1 };
const STEP = 30000;

// Feeds one reading every 30s and returns the alert level after each.
function play(readings, { pct = 0.5, source = () => 'top' } = {}) {
  const w = createWatcher();
  return readings.map((gb, i) => {
    const now = i * STEP;
    w.record([{ name: 'App', bytes: gb * GB }], source(i), now);
    return w.assess({ ...LIMITS, pct: typeof pct === 'function' ? pct(i) : pct, now }).level;
  });
}
const flat = (gb, n) => Array(n).fill(gb);
const ramp = (from, step, n) => Array.from({ length: n }, (_, i) => from + step * i);

test('one condition alone never alerts', () => {
  assert.ok(play(flat(4, 12), { pct: 0.97 }).every((l) => l === 0), 'full, no heavy app');
  assert.ok(play(flat(6, 12), { pct: 0.8 }).every((l) => l === 0), 'heavy app, not full');
  assert.ok(play([...flat(1, 6), ...ramp(1, 0.4, 8)]).every((l) => l === 0), 'fast growth under 5 GB');
});

test('level 1 needs both, strictly above the limits', () => {
  assert.equal(play([6], { pct: 0.89 })[0], 1);
  assert.equal(play([6], { pct: 0.88 })[0], 0);
  assert.equal(play([5], { pct: 0.95 })[0], 0);
});

test('level 2 ignores the total, and wins over level 1', () => {
  const growing = [...flat(4, 6), ...ramp(4, 0.4, 7)];
  assert.equal(play(growing, { pct: 0.3 }).at(-1), 2);
  assert.equal(play(growing, { pct: 0.95 }).at(-1), 2);
});

test('the heavy app and the growing app must be the same one', () => {
  const w = createWatcher();
  let level;
  for (let i = 0; i < 14; i++) {
    w.record([{ name: 'Big', bytes: 6 * GB }, { name: 'Small', bytes: (0.5 + i * 0.3) * GB }], 'top', i * STEP);
    level = w.assess({ ...LIMITS, pct: 0.5, now: i * STEP }).level;
  }
  assert.equal(level, 0);
});

test('growth in the first 2 minutes is ignored', () => {
  assert.ok(play([1, 3, 5, 7, 7, 7, 7, 7]).every((l) => l === 0));
});

test('a slow leak is not fast growth', () => {
  assert.ok(play(ramp(5.5, 0.03, 60)).every((l) => l === 0)); // 3.6 GB an hour
});

test('level 2 ends about a minute after growth stops', () => {
  const levels = play([...flat(5, 6), ...ramp(5, 0.5, 5), ...flat(7, 8)]);
  assert.equal(levels[10], 2);
  assert.equal(levels.at(-1), 0);
});

test('hovering around 88% does not flicker', () => {
  assert.deepEqual(play(flat(6, 4), { pct: (i) => [0.89, 0.87, 0.89, 0.85][i] }), [1, 1, 1, 0]);
});

test('a change of measuring method is not growth', () => {
  const levels = play([...flat(5.5, 8), ...flat(9, 8)], { source: (i) => (i < 8 ? 'ps' : 'top') });
  assert.ok(levels.every((l) => l === 0));
});

test('an app named in the alert is the one that caused it', () => {
  const w = createWatcher();
  w.record([{ name: 'A', bytes: 6 * GB }, { name: 'B', bytes: 8 * GB }], 'top', 0);
  assert.equal(w.assess({ ...LIMITS, pct: 0.95, now: 0 }).cause.name, 'B');
});
