const test = require('node:test');
const assert = require('node:assert');
const { parsePs, parseTop, merge } = require('../src/sources/memory');

const MB = 1024 ** 2;
// Hand-written to match the documented formats, not captured from a real Mac.
const PS = `
    1   9000 /sbin/launchd
  400 102400 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  401 204800 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/1/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)
  500 102400 /Applications/Claude.app/Contents/MacOS/Claude
  501 102400 /Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper
  600 102400 /Applications/Claude Duet.app/Contents/MacOS/Aibo
`;
const TOP = `Processes: 612 total, 3 running, 609 sleeping, 3311 threads
2026/12/29 18:47:01
Load Avg: 2.10, 2.30, 2.20
PhysMem: 15G used (2100M wired, 4000M compressor), 120M unused.

PID    MEM
600    706M
501    2G+
500    512M
401    1433M-
400    300M
1      9216K
`;

test('reads top rows and skips its header', () => {
  const t = parseTop(TOP);
  assert.equal(t.size, 6);
  assert.equal(t.get(501), 2048 * MB);
  assert.equal(t.get(401), 1433 * MB);
});

test('one row per app, helpers included, both Claude apps apart', () => {
  const by = Object.fromEntries(merge(parsePs(PS, parseTop(TOP))).map((a) => [a.name, a]));
  assert.deepEqual(Object.keys(by).sort(), ['Claude Desktop', 'Claude Duet', 'Google Chrome', 'launchd']);
  assert.equal(by['Google Chrome'].bytes, 1733 * MB);
  assert.equal(by['Claude Desktop'].bytes, 2560 * MB);
  assert.equal(by['Claude Duet'].bytes, 706 * MB);
  assert.equal(by['Claude Desktop'].path, '/Applications/Claude.app');
  assert.equal(by.launchd.path, null);
});

test('falls back to the ps figure when top has nothing', () => {
  const chrome = merge(parsePs(PS)).find((a) => a.name === 'Google Chrome');
  assert.equal(chrome.bytes, 300 * MB);
});
