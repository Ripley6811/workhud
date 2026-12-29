# WorkHUD

A floating desktop HUD for work email, Slack and memory pressure. Runs on
Windows and macOS from the same source.

Two modes:

- **Collapsed** — a single bar showing unread counts and the newest item from each source.
- **Expanded** — mail and Slack side by side in two columns, both refreshing on the
  same timer.

Memory lives in a narrow vertical rail on the right edge, which reads
bottom-to-top. Clicking the rail opens a detail panel with system memory, free
space on every drive, and the heaviest apps.
While collapsed, hovering the **top bar** previews the dashboard, and leaving the
bar closes it again immediately. The preview is a glance: to interact with it,
click the chevron or the rail to expand properly. A peek never overwrites the
mode you chose, nor the saved window size.

It runs either way up: a bar across the top of a wide window with the columns
side by side, or — with **Stand the bar on its end** in Settings — a narrow strip
down the left with the columns stacked. Collapsing and peeking then grow the
window sideways rather than downward.

Drag it anywhere, resize it from any edge, pin it on top or let it fall behind.
Position, size and mode are remembered per orientation; switching orientation
starts from a fresh default, because bounds saved for one are nonsense in the
other.

## Running it

```bash
npm install
npm start
```

Node 18 or newer for `npm install` - "or newer" means exactly that, whatever
current version you have (24, or later) is fine and preferred over anything
older. The floor is only about `npm install`/npm itself behaving predictably;
the app's own code runs inside Electron's bundled Node at runtime, regardless
of your system Node version.

### On the MacBook

To launch it like any other app - from Launchpad, Spotlight, or the
Applications folder:

```bash
git clone https://github.com/Ripley6811/workhud.git
cd workhud
npm install
npm run dist:mac
```

That builds `dist/WorkHUD-<version>.dmg`. Open it, drag **WorkHUD.app** onto
the **Applications** shortcut shown in the same window, then eject the disk
image (the small eject icon next to it in Finder's sidebar, or right-click →
Eject). It's a real, permanent copy in `/Applications` at that point -
Spotlight and Launchpad pick it up immediately, no extra step.

**First launch only:** since the build isn't code-signed or notarized (that
needs a paid Apple Developer account, which this project doesn't have),
Gatekeeper will refuse a plain double-click, calling it "damaged" or from an
"unidentified developer." Instead: right-click **WorkHUD** in
Applications/Launchpad → **Open** → confirm in the dialog that appears. That
one right-click is only needed the very first time; a plain double-click or
Spotlight launch works normally after that. (If it still refuses, run
`xattr -cr /Applications/WorkHUD.app` in Terminal once, then try again.)

Prefer to just try it from source first, no build step, no Gatekeeper at all:

```bash
npm start
```

runs the app straight from source in a terminal window - useful for a quick
look, but it's not what ends up in Applications/Launchpad, and closing the
terminal it's running in also closes the app.

Building needs Node 18+ (whatever `brew install node` gives you is fine -
don't seek out 18 specifically) and `git` (Xcode's Command Line Tools provide
it - macOS usually prompts to install them the first time you run `git`). No
Xcode project, no native modules to compile.

Once it's a real app in Applications, Settings → **Start WorkHUD when I log
in** actually behaves like it should - launching from source with `npm start`
has no session to re-launch into.

Settings, connections and tokens are per-machine (encrypted via the macOS
Keychain there instead of Windows DPAPI) - sign in to Google and Slack again
on the Mac; nothing carries over from Windows. A work Google Workspace
account may need admin approval for a new OAuth client, same as any other
Google Workspace app.

macOS-specific code (the `vm_stat`-based memory reading, `app.dock.hide()`,
the `type: 'panel'` window, `/Volumes` disk enumeration, the template tray
icon) is written but has never actually run there yet - see
[TODO.md](TODO.md). If memory/disk numbers look wrong or the Dock/tray
behaves oddly, that is the most likely place to look first.

To build an installer for the machine you are on:

```bash
npm run dist
```

Cross-building a signed macOS app from Windows is not possible — run
`npm run dist:mac` on the MacBook.

## The window

| Control | What it does |
| --- | --- |
| The bar, or any column heading | Drag to move the window |
| Any edge or corner (expanded) | Resize |
| ▼ / ▲ | Expand to the two-column dashboard, or collapse back to the bar |
| Pin | Keep the window above everything else |
| ↻ | Refresh now |
| ⚙ | Settings |
| Bomb | Open the macOS Force Quit window (macOS only) |
| Memory rail (right edge) | Click to open the memory detail panel; hover for a summary |
| Hovering the bar, while collapsed | Previews the dashboard; closes as soon as you leave the bar (Settings can turn this off) |

The bar itself is the title bar, so the counts and previews on it are readouts
rather than buttons — that is what keeps the whole width grabbable.

The tray icon has the same controls plus **Reset window position**, which is the
way back if the window ends up off-screen.

## Connecting Gmail

Google's API needs an OAuth client that belongs to you. Once, in the browser:

1. [console.cloud.google.com](https://console.cloud.google.com/) → create a project.
2. **APIs & Services → Library** → enable **Gmail API**, then separately enable
   **Google Calendar API** too - each API a Cloud project uses has to be
   individually turned on, even though both end up on the same OAuth client.
   Skipping this one is the single most common way Calendar breaks: it fails
   with a 403 that has nothing to do with sign-in, so re-connecting won't fix
   it, only enabling the API here will.
3. **OAuth consent screen** → *Internal* if your work account allows it, otherwise
   *External* with your own address under **Test users**.
4. **Credentials → Create credentials → OAuth client ID** → application type
   **Desktop app**. A *Web application* client will not work.
5. Paste the client ID and secret into Settings, then **Sign in with Google**.

Sign-in happens in your real browser, so your existing Google session applies.
The scope requested is `gmail.readonly` — WorkHUD cannot send or delete anything.

## Connecting Calendar

**Nothing extra to do.** Calendar rides on the exact same "Sign in with Google"
above — same account, same OAuth client, one extra scope
(`calendar.readonly`). If Gmail is connected, Calendar already is too.

The one exception: if you connected *before* Calendar existed in WorkHUD, your
saved token doesn't carry that scope yet. The Calendar column will show
"reconnect" until you click **Sign in with Google** once more — that's Google
handing over the new permission, not a broken connection or a second setup.

If it instead shows a plain error (not "reconnect"), the likely cause is step
2 above — **Google Calendar API** enabled separately from Gmail API on your
Cloud project. Re-signing in won't fix that; enabling the API will.

## Connecting Slack

Slack takes more steps than Google, and it is worth saying plainly why: Slack
has no equivalent of "sign in with Google for a desktop app" for third-party
tools. Every non-Slack-made app — WorkHUD included — has to be registered as
its own Slack app first, even for one person's private use. That registration
step is what steps 1-2 below are; there is no shorter path Slack offers.

**Admin approval is not automatic** — it depends on your workspace's own
settings, which WorkHUD has no way to see in advance. Many workspaces let any
member install their own personal apps with no approval at all; some,
especially at companies, restrict app installation to admins. Step 3 below is
where you'd find out which kind yours is — if a request goes to your admin,
that is Slack's own workspace policy asking, not anything WorkHUD is doing,
and the app being registered is a private one only you can use, not something
published or shared:

1. [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From scratch**.
2. **OAuth & Permissions** → add these under **User Token Scopes** (not *Bot* Token Scopes):
   `channels:history`, `groups:history`, `im:history`, `mpim:history`,
   `channels:read`, `groups:read`, `im:read`, `mpim:read`, `users:read`, `search:read`
3. **Install to Workspace** and approve. If your workspace requires admin approval
   for apps, the request goes to your Slack admin here.
4. Copy the **User OAuth Token** — it starts with `xoxp-`, not `xoxb-`.
5. Paste it into Settings → Connect.

`search:read` is only used to pick up channel mentions and is skipped
automatically on plans without search.

### What "new" means in Slack

The Web API has no cheap unread endpoint for third-party tokens, so WorkHUD keeps
its own last-seen timestamp per conversation. "New" therefore means *since you
last pressed Mark all seen*, not Slack's own unread badge. On first run it only
looks back 24 hours rather than dumping history at you.

## What the calendar column shows

A narrow column between mail and Slack in the expanded dashboard: a countdown
to your next meeting is always shown, followed by 1-4 meeting panels
(Settings, default 2). The collapsed bar carries a matching compact segment -
a countdown and the next meeting's title, the same shape as the Inbox/Slack
segments - so the setting has a visible effect in both modes.

In the vertical layout the panels pivot to a horizontal row (countdown | Next
| Then | Then) instead of stacking - the vertical layout already stacks whole
columns full-width, so a tall stack of calendar panels would eat height the
message lists want more.

## Alerts

- **Before a meeting:** the calendar cell in the bar pulses red for the last
  `meetingPulseMinutes` (default 5) before a timed meeting, and stops when it
  starts. For the last `meetingBeepMinutes` (default 1) it also beeps every
  two seconds. Click the calendar cell to silence the beep for that meeting;
  it also stops on its own when the meeting starts. All-day events never
  pulse or beep.
- **New mail or Slack:** the cell pulses blue for `mailPulseMinutes` or
  `slackPulseMinutes` (default 2) after its count goes up. Hovering over the
  window ends it early, as it does the "new" dot. The first reading after
  launch does not count as new.

Set any of these to 0 in Settings to turn it off.

## Polling, not push

Both sources are polled, so nothing appears sooner than the next check:

- **Collapsed:** every `pollMinutes` (default 3).
- **Expanded:** every `activePollSeconds` (default 60) — a window you are watching
  earns a faster cadence.
- **Peeking:** no extra polling unless the data is already older than
  `activePollSeconds`, in which case one refresh fires.
- **Memory:** sampled locally every 5 seconds regardless, and apps every 30.
- **Paused:** the pause button in the bar (or "Pause syncing" in the tray
  menu) stops the mail, Slack and Calendar checks until you switch it back.
  With `pauseWhenLocked` on (the default), locking the screen pauses them
  too, and unlocking catches up straight away. "Refresh now" still works
  while paused, and memory keeps updating.

Don't push the expanded interval below about 30 seconds. Each Slack check costs
roughly one API call per conversation and Slack throttles at around 50 a minute.

## Memory and disk numbers

Disks are expressed as **headroom**: free space and free percentage, on a meter
that drains like a fuel gauge — amber under 25% free, red under 10%. Memory is
expressed as **used**, in the bar and the panel alike, so the two always agree.
It turns red above the alert limit (88% by default) and amber 10 points earlier.

Disk space comes from `fs.statfs`, which needs no shell-out and works the same on
both platforms. Windows drives are found by probing letters (a drive that is not
mounted simply throws and is skipped); macOS reads `/` plus anything in
`/Volumes`. Settings has a tick box per drive, and leaving them all ticked means
a drive plugged in later shows up on its own.

`os.freemem()` means different things per platform, so each gets a real reading:

- **macOS** — parsed from `vm_stat`, mirroring Activity Monitor's *Memory Used*
  (app memory + wired + compressed). Plain `freemem()` would report ~95% used on an idle Mac.
- **Linux** — `MemAvailable` from `/proc/meminfo`.
- **Windows** — `os.freemem()`, which is already close to "available".

Memory per app comes from `tasklist` on Windows, `ps` on Linux, and `top` plus
`ps` on macOS. `ps` alone only counts what is in RAM right now, so an app whose
memory was compressed or swapped looks small; `top` reports the whole footprint.
On macOS every process inside the same outermost `.app` is added to one row, as
the Force Quit window does. The Claude app is listed as
**Claude Desktop**, to tell it from **Claude Duet** (`FRIENDLY` in
`src/sources/memory.js`).

Memory refreshes every 5 seconds, apps every 30 seconds and disks on the slow
poll. `sample()` **omits** the disks key when it did not measure them rather than
setting it to `undefined`: the caller merges each reading over the last one, and
an explicit `undefined` would overwrite a good value. The panel also updates its
numbers in place rather than rebuilding its DOM, so nothing flickers.

## Memory alert

| Level | Starts when | What you see |
| --- | --- | --- |
| 1 | Total used is above 88% **and** an app is above 5 GB | Slow red pulse |
| 2 | An app is above 5 GB **and** that same app is growing fast, whatever the total | Faster, brighter pulse, plus the siren if it is on |

Level 2 wins if both apply. "Growing fast" means gaining 1 GB within 3 minutes
and still climbing; an app's first 2 minutes are ignored. It means "act soon",
not "this is a leak". A slow leak is caught by level 1 instead.

An alert opens the app list and shows a notification, at most once every 5
minutes per level. To avoid flicker, level 1 ends only when the total drops 2
points below its limit or the app 5% below its own, and level 2 holds for a
minute after growth stops. While the siren sounds, clicking the memory number
silences it until the alert ends.

The limits and switches are under **Memory alert** in Settings, along with **Try
the alert**, which plays both levels. The rules live in `src/memory-watch.js`
and are covered by `npm test`.

**Open Force Quit** (macOS), the bomb on the bar or the button under the app
list, presses Cmd+Option+Esc, because macOS offers no command for that window.
It needs the Accessibility permission, which the built app asks for once.

- Run with `npm start`, macOS holds the app that launched WorkHUD responsible (a
  terminal, an editor, Claude Code), so the test version does not ask.
- The build is not signed with a stable identity, so macOS treats every new
  version as a different app and the permission has to be given again.

If pressing the keys fails, WorkHUD turns on a Quit button for each app instead;
Settings can turn those on too.

## Where things live

```
main.js              window, tray, polling, IPC
preload.js           the only renderer bridge - a fixed list of calls, no Node
src/config.js        settings; secrets encrypted via safeStorage (DPAPI / Keychain)
src/oauth-loopback.js  throwaway 127.0.0.1 server for the OAuth redirect
src/sources/         google.js, slack.js, memory.js
src/memory-watch.js  the memory alert rules, with no Electron in them
test/                npm test
renderer/            hud.* (the window), settings.* (the settings screen)
tools/make-icons.js  generates the tray PNGs, so no binaries are committed
tools/preview.js     writes renderer/preview.html for designing without live accounts
```

Settings and tokens are stored per-user:

- Windows — `%APPDATA%\WorkHUD\config.json`
- macOS — `~/Library/Application Support/WorkHUD/config.json`

Tokens are encrypted at rest with the OS keychain. If no keychain is available
the app still runs but refuses to write secrets in the clear, and says so.

## Previewing the UI without accounts

```bash
npm run icons && node tools/preview.js
```

Then serve the folder and open `renderer/preview.html` (add `#compact` for the
collapsed bar). It loads `preview-stub.js` in place of the preload bridge with
representative fake data — useful for design work.

## Debugging

`WORKHUD_DEBUG=1` makes the main process log hover-peek edges and every window
resize (requested size versus what the OS actually gave back). That second
number matters on Windows: `setBounds` is silently ignored on a non-resizable
window, which is why `applyWindowMode` re-enables resizing before it moves
anything and locks it again afterwards.

## Notes

- Renderers run with `contextIsolation` on, no Node integration, and a strict CSP.
  All remote text is inserted with `textContent`, never `innerHTML`.
- `openExternal` only accepts `https:`, `http:`, `slack:` and `mailto:`.
- If your taskbar auto-hides, Windows reports the work area as the whole screen,
  so a window parked at the very bottom will be overlapped when the taskbar
  slides up. Move the window up a little, or turn auto-hide off.
