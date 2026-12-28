# AGENTS.md

Guide for coding agents working on quota-pets. Read this before changing anything. The user
facing docs are `README.md` (English) and `README.zh-TW.md` (Traditional Chinese). Both carry the
full field reference with the same sections; change them together.

## What it is

An Electron app for Windows: one transparent, frameless, always-on-top window at the top of the
screen holding a row of characters. Each character picture contains an empty sign; the app writes
quota numbers onto it. Somebody asleep has no sign and a small picture of her own. Data comes from an HTTP server (`server` in
`pets/config.json`) or from the built-in demo (`"server": "demo"`).

## Repo map

| Path | Role |
|---|---|
| `app/main.cjs` | Main process: window, tray and right-click menu, drag and snap, polling the data server, demo data, loading and saving the pets folder, upgrade carry-over, window binding glue, zoom menu |
| `app/winbind.cjs` | Window binding. Spawns a hidden PowerShell that hooks Windows events (foreground, minimize) through C# `Add-Type` and prints JSON lines |
| `app/preload.cjs` | IPC bridge exposed as `window.host` |
| `app/i18n.json` | Interface strings per language (`zh-TW`, `en`); main passes the chosen set to the renderer as `cfg.strings` |
| `app/renderer/js/quota.js` | Turns the API payload into one context object per character (rows, severity, agent state, idle seconds) |
| `app/renderer/js/rules.js` | Rule conditions (`QP.conditions`) and pose resolution |
| `app/renderer/js/view.js` | Layout and drawing: frames, sign text, bubbles |
| `app/renderer/js/editor.js` | Adjust mode (arrow-key nudging, save, lock) |
| `app/renderer/js/app.js` | Boot, repaint loop, alpha-mask hit testing, click / drag / wheel, chatter |
| `app/renderer/js/mock-host.js` | Fake `window.host` for browser preview |
| `app/pets/` | Bundled characters and config, copied to `%APPDATA%\額度小人\pets` on first run |
| `docs/API.md` | The data server contract |
| `docs/BACKEND-RECIPES.md` | Where the numbers come from: each provider's usage endpoint, credential file, headers, response fields, agent-state signals |
| `tools/example_server.py` | Minimal data server (standard library) |
| `tools/package_win.sh` | Builds `dist/quota-pets-win-x64.zip` from the official Electron Windows zip |

## Setting up a data backend

1. Read `docs/API.md`. Two GET endpoints: `/api/quota` and `/api/agents` (optional).
2. Start from `tools/example_server.py`. Replace `load()` with real readings: each provider's
   official usage or billing endpoint (recipes in `docs/BACKEND-RECIPES.md`), or numbers the user enters. It listens on 127.0.0.1; a
   second argument sets the host (`0.0.0.0` serves other machines, without authentication).
3. Keys must line up with the characters: `quota.<provider>` matches `quota[].provider` in a
   `character.json`, `windows[].id` matches `quota[].window`, `agents[].id` matches `agent`.
4. Set `server` in the user's `%APPDATA%\額度小人\pets\config.json`. The app reloads on save.
5. Keep credentials on the server side. The app only reads the JSON.

## Units and layout

- `textBox`, `blink`, `ledge.y/height/overhang` and `size` are in image pixels of the character picture.
- `offset`, `gap`, `shiftY` are in screen pixels at 100 % zoom.
- Layout multiplies image pixels by `rail.scale * character.scale * rail.zoom` and screen pixels
  by `rail.zoom`, then sets real pixel sizes. Do not reintroduce CSS `transform: scale()` on the
  rail or frames: animated layers keep their first raster scale and turn blurry after zooming.
- A pose with a `size` of its own changes the room its character takes. The row moves only when the
  new picture is up (`arrive` in `view.js`), and the window keeps one size, reserved for the widest and
  the tallest combination of poses, so it does not have to be resized in the middle of a movement. `slide` scales a frame for 380 ms and ends
  at scale 1.
- `room` (main → renderer) is how far the strip may reach: to the edge of its screen, minus 140 px for
  the buttons of a window while it stands at the top edge. `QP.layout` shrinks a longer row.
- Nothing may animate for ever: the window stands on top all day, and an endless CSS animation makes
  the machine draw it at full frame rate. Blinking is a timer (`scheduleBlink` in `app.js`).
- The window sits at the top edge; negative `shiftY` or `offset.y` pushes heads off screen.

## Changing behaviour

- New pose: add the picture, add `poses.<name>` in `character.json`, add a rule. A pose whose
  sign sits elsewhere gets its own `textBox`.
- New rule condition: one function in `QP.conditions` (`rules.js`), `(value, ctx) => boolean`.
  Add any new context field in `quota.js` (`QP.buildContext`) or `App.ctxOf` (`app.js`).
- New character: new folder under `app/pets/characters/`, add its id to `cast` and `characters` in
  `config.json`.
- Changing bundled `pets/` content: raise `bundleVersion` in `app/pets/config.json`. On start the
  app builds the new folder beside the user's (`pets.new-…`), carries over and swaps the two whole;
  the old one stays as `pets.bak-<time>` (`installPets`, `carryOver`). What comes along: the user's placement, zoom, binding, server, choice of characters and per-character agent, offsets
  and text boxes that differ from `shipped.json` (the character as the build brought it, written beside each copy
  by `install`; so a box you change here reaches everybody who had left it alone); what was tuned to other pictures (`redrawn`) stays behind,
  and a character that no bundle has is the user's own and moves over whole
  (`carryOver` in `main.cjs`). Extend `carryOver` when you add a user-tunable field.
- Pose pictures are cached per frame (`mediaEl` in `view.js`) and switched with the `off` class
  after `decode()`; the sign text waits for the picture. Do not go back to removing the old
  `<img>` and inserting a new one: a 2 MB PNG leaves the frame empty while it decodes, which shows
  as a flicker on every agent state change.
- Window binding hides the strip by blanking the page (main sends `shown`, the renderer sets
  `body.qp-hidden`) while the native window stays shown and click-through. Do not hide it with
  `win.hide()` / `win.showInactive()`: those ran on every foreground change, while Windows was
  activating the bound window, and on Windows 10 they flashed the screen on every window switch.
  A Windows Terminal problem seen at the same time (IME icon ⊗ after switching back) was blamed on
  this in 0.10.5; on 2026-11-25 it was reproduced with the app not running, in one Windows Terminal
  tab only, while new tabs stayed normal, so it is not evidence about this app.
- PowerShell C# code in `winbind.cjs` must compile as C# 5 (Windows PowerShell 5.1): no string
  interpolation, no `?.`, no `out var`.

## Text and languages

- Interface text goes through `t(key, vars)` in `main.cjs` and `QP.t(key, vars)` in the renderer, with
  keys in `app/i18n.json`. Add every new string to all languages there; do not hard-code UI text.
- Character content (`name`, `quota[].label`, `lines`, pose `text`) may be a string or
  `{ "zh-TW": ..., "en": ... }`; read it through `QP.loc()`. `QP.loc()` treats an object as
  per-language only when every key is a language code, so call it on the leaf value (for `lines`,
  on `lines.<pose>`), not on a map keyed by pose names.

## Checking your work

- `npm test` (node only, no Electron): readings, rules, the renderer against broken payloads, the main process.
- Syntax: `node --check` on each `.cjs` / `.js` file.
- Browser preview with fake data: `cd app && python3 -m http.server 18777`, open
  `http://127.0.0.1:18777/renderer/index.html` (`?state=warning|critical|sleep`, `?awake=cli:claude,cli:codex`, `?room=823`, `?edit=1`, `?lang=en`).
  Force poses from the console: `QP.app.forcePose = {0: 'working'}; QP.app.tick()`.
- Real Electron on Linux without a display: `npm install`, then
  `xvfb-run -a node_modules/.bin/electron --no-sandbox --user-data-dir=/tmp/qp app`.
  Use a throwaway `--user-data-dir` so the real pets folder is untouched.
- Window binding only runs on Windows; test it there.
- Package: `tools/package_win.sh`.
