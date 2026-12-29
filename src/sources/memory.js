// System memory, memory per app, and disk space.
//
// os.freemem() means different things per platform: on Windows it is close to
// "available", but on macOS it counts only wholly free pages, which would report
// ~95% used on an idle Mac. So macOS and Linux get real readings.
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');

const HISTORY = 60; // ~5 minutes of samples at 5s
const history = [];

function run(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) =>
      resolve(err ? '' : stdout));
  });
}

async function usedBytes() {
  const total = os.totalmem();

  if (process.platform === 'darwin') {
    const out = await run('vm_stat', []);
    const pageSize = Number(out.match(/page size of (\d+) bytes/)?.[1]) || 4096;
    const pages = (label) => {
      const m = out.match(new RegExp(`${label}:\\s+(\\d+)`));
      return m ? Number(m[1]) : null;
    };
    const wired = pages('Pages wired down');
    const compressed = pages('Pages occupied by compressor');
    const anon = pages('Anonymous pages');
    const purgeable = pages('Pages purgeable') || 0;
    // Mirrors Activity Monitor's "Memory Used": app memory + wired + compressed.
    if (wired !== null && compressed !== null && anon !== null) {
      return { total, used: Math.max(0, (anon - purgeable + wired + compressed) * pageSize) };
    }
  }

  if (process.platform === 'linux') {
    try {
      const info = fs.readFileSync('/proc/meminfo', 'utf8');
      const kb = (k) => Number(info.match(new RegExp(`^${k}:\\s+(\\d+) kB`, 'm'))?.[1]);
      const avail = kb('MemAvailable');
      if (avail) return { total, used: Math.max(0, total - avail * 1024) };
    } catch { /* fall through */ }
  }

  return { total, used: total - os.freemem() };
}

/* ------------------------------------------------------------------ disks */

function candidateRoots() {
  if (process.platform === 'win32') {
    // Probe the drive letters. statfs simply throws on ones that are not there,
    // which is cheaper than shelling out to wmic and does not depend on a
    // deprecated tool being installed.
    const roots = [];
    for (let c = 'A'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c++) {
      roots.push(`${String.fromCharCode(c)}:\\`);
    }
    return roots;
  }
  const roots = ['/'];
  if (process.platform === 'darwin') {
    try {
      for (const v of fs.readdirSync('/Volumes')) roots.push(path.join('/Volumes', v));
    } catch { /* no external volumes */ }
  }
  return roots;
}

async function disks() {
  const out = [];
  await Promise.all(candidateRoots().map(async (root) => {
    try {
      const s = await fsp.statfs(root);
      const total = s.blocks * s.bsize;
      if (!total) return;
      // bavail is what this user may actually use; bfree includes reserved blocks.
      const free = s.bavail * s.bsize;
      out.push({
        name: process.platform === 'win32' ? root.slice(0, 2) : root,
        root,
        total,
        free,
        used: total - free,
        pct: (total - free) / total,
      });
    } catch { /* not mounted, empty optical drive, permission denied */ }
  }));
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/* ------------------------------------------------------------------- apps */

// Short names for apps whose own names are easy to mix up. "Aibo" is what
// Claude Duet's process appears to be called; the rest are the app names.
const FRIENDLY = { Claude: 'CDesk', 'Claude Duet': 'Duet', Aibo: 'Duet' };

const UNIT = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

// `top -stats pid,mem` prints a header block and then rows like "412  1261M+".
function parseTop(out) {
  const by = new Map();
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)[*+-]?\s+(\d+(?:\.\d+)?)([BKMGT])[+-]?\s*$/);
    if (m) by.set(Number(m[1]), Number(m[2]) * UNIT[m[3]]);
  }
  return by;
}

// An app is many processes, and its helpers have names of their own. What they
// share is living inside the app's bundle, so everything under the outermost
// Something.app counts as Something. That is one row per app, the way the Force
// Quit window lists them.
function parsePs(out, footprints = new Map()) {
  return out.split(/\r?\n/).map((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/);
    if (!m) return null;
    const bundle = m[3].match(/^(.*?\/([^/]+)\.app)\//);
    const name = bundle ? bundle[2] : m[3].split('/').pop();
    return {
      name: bundle && Object.hasOwn(FRIENDLY, name) ? FRIENDLY[name] : name,
      bytes: footprints.get(Number(m[1])) ?? Number(m[2]) * 1024, // rss is in kilobytes
      path: bundle ? bundle[1] : null,
    };
  }).filter(Boolean);
}

// Every app with its total memory, heaviest first. `source` says how it was
// measured, because figures from different sources cannot be compared.
async function apps() {
  if (process.platform === 'win32') {
    const out = await run('tasklist', ['/FO', 'CSV', '/NH']);
    const rows = out.split(/\r?\n/).map((line) => {
      // "name.exe","pid","session","1","123,456 K"
      const cols = line.match(/"([^"]*)"/g);
      if (!cols || cols.length < 5) return null;
      const strip = (s) => s.slice(1, -1);
      const kb = Number(strip(cols[4]).replace(/[^\d]/g, ''));
      return kb ? { name: strip(cols[0]).replace(/\.exe$/i, ''), bytes: kb * 1024, path: null } : null;
    }).filter(Boolean);
    return { source: 'tasklist', apps: merge(rows) };
  }
  // On macOS, ps only counts what is in RAM right now, so an app whose memory
  // has been compressed or swapped out looks small exactly when it matters.
  // top reports the whole footprint. ps is still needed for the paths.
  const [ps, top] = await Promise.all([
    run('ps', ['-axo', 'pid=,rss=,comm=']),
    process.platform === 'darwin' ? run('top', ['-l', '1', '-stats', 'pid,mem'], 10000) : '',
  ]);
  const footprints = parseTop(top);
  return { source: footprints.size ? 'top' : 'ps', apps: merge(parsePs(ps, footprints)) };
}

function merge(rows) {
  const by = new Map();
  for (const r of rows) {
    const a = by.get(r.name) || { name: r.name, bytes: 0, path: null };
    a.bytes += r.bytes;
    a.path = a.path || r.path;
    by.set(r.name, a);
  }
  return [...by.values()].sort((a, b) => b.bytes - a.bytes);
}

/* ----------------------------------------------------------------- sample */

// `withDetail` adds the disk figures, which are only worth gathering on the slow
// poll. The fast 5s tick asks for memory alone. Apps have their own timer.
async function sample({ withDetail = false } = {}) {
  const { total, used } = await usedBytes();
  const pct = total ? used / total : 0;
  history.push(pct);
  if (history.length > HISTORY) history.shift();

  const out = { ok: true, total, used, pct, history: history.slice() };
  // This key must be absent, not undefined, when we did not sample it: the
  // caller merges this over the last reading, and an explicit `undefined` would
  // wipe the good value it is merging onto.
  if (withDetail) out.disks = await disks();
  return out;
}

module.exports = { sample, apps, disks, parsePs, parseTop, merge };
