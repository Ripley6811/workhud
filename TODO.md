# TODO

Working list for WorkHUD. Add anything here and it gets picked up; Claude keeps
this file current, ticking items off and pruning them once they have shipped.

## Next

Nothing queued right now.

## Known gaps

- [ ] **Memory alert and app list have not run on a Mac.** The rules have tests
      and the pulses, siren switch and settings were checked in the app on Linux.
      To check on the Mac: app totals against the Force Quit window, that "Aibo"
      really is Claude Duet, that Open Force Quit opens the window (a simulated
      Cmd+Option+Esc may be ignored), that the Quit buttons work, and that the
      notification shows.
- [ ] **Meeting beep, cell pulses and the sync pause were tested off-device
      only.** Checked with scripted tests against the renderer and a stand-in
      for Electron (pulse timing, beep start, click-to-silence, stop at
      meeting start, pause on lock, catch-up on unlock, tray checkmark), but
      not yet in the real app. Worth a look: that the beep is audible with no
      click first (the `autoplay-policy` switch in main.js is what allows
      that), that a click on the ringing calendar cell silences it rather
      than starting a window drag, and that macOS and Windows both send the
      lock and unlock events.
- [ ] **Pulsing "new" dots and the whole-window hover detection are new and
      only sanity-checked, not fully exercised live.** Verified in the preview
      harness (pulse starts, stops on a simulated hover, resumes only on a
      genuine count increase) and the real app relaunches clean, but the
      actual mouse-driven hover path in the real window - `windowHovered` in
      main.js, the `hover` IPC message - hasn't been driven by a real cursor
      the way hover-peek was earlier in the project.
- [ ] **Calendar never exercised against a live Google account.** Built and
      verified in the preview harness against fake events. The real API path
      (`calendar.readonly` scope, event parsing, the reconsent path for
      accounts that connected before this existed, and the fixed 403-cause
      detection that distinguishes "needs reconsent" from "Calendar API not
      enabled") is unverified - same caveat as Gmail and Slack below.
- [ ] **1-4 meeting panels is user-set** (Settings, default 2) but only
      verified in the preview harness at 2 and 4. 1 and 3 weren't screenshotted
      - should be fine (same code path, just a loop bound) but not eyeballed.
- [ ] **Never exercised against live Gmail or Slack.** Everything so far is
      window behaviour and layout against fake data. The API paths — token
      refresh, `resultSizeEstimate`, Slack pagination, rate limits — are
      unverified.
- [ ] **Never run on macOS.** The platform-specific code (`vm_stat` parsing,
      `app.dock.hide()`, `type: 'panel'`, `/Volumes` enumeration, template tray
      icon) is written but untested.
- [ ] **Slack "new" is local state.** Last-seen timestamps are tracked in
      config, so the count diverges from Slack's own unread badge. Worth
      revisiting if Slack ever exposes unread counts to third-party tokens.
