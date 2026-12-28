# quota-pets

[繁體中文](README.zh-TW.md)

A row of chibi characters that sits at the top of your Windows desktop. Each one leans on her own
sign with the subscription quota of her model family (Claude, Codex, Grok, Gemini, Mistral); the
sign of the local model says what it is running. At work, nearly out of quota, all used up or
disconnected, she looks different. After half an hour with nothing to do she puts the sign away,
curls up small and leaves her room to those who are awake.

![quota-pets](docs/preview.png)

On the desktop, over Windows Terminal (drawn, not photographed):

![quota-pets on a desktop](docs/screenshot.png)

Forks are welcome. To customize your copy, start with [Customizing characters](#customizing-characters).
[AGENTS.md](AGENTS.md) covers the backend, poses, rules and layout for coding agents.

## Features

- Transparent, always on top, not in the taskbar. Clicks on transparent pixels reach the window
  behind.
- Runs on built-in demo data until you point it at your own server.
- Poses picked by rules: working, nearly out, used up, asleep, offline, and any you add.
- Who sleeps gets small and the others move up. A row that is too long for the screen shrinks to
  fit, and stays clear of the buttons at the top right of a window.
- Right-click → "Who is on the strip" picks the characters you want to see.
- A click is a pat on the head and gets you a line; now and then one speaks up on her own. They
  blink.
- Drag to move (snaps to the top center or top left), Ctrl + mouse wheel to zoom, and an adjust
  mode for lining up every picture and text box.
- Optional window binding: show the row only while chosen windows are in front.
- Interface in Traditional Chinese and English.
- Each character is one folder: its pictures plus a `character.json`.

## Install

1. Download `quota-pets-win-x64.zip` from
   [Releases](https://github.com/uraniumchonk/quota-pets/releases/latest) and unzip it anywhere.
2. Run `QuotaPets.exe`. It has a tray icon and no taskbar button.
3. The exe is not code-signed, so SmartScreen may warn the first time ("More info" → "Run anyway").

On first run the bundled `pets` folder is copied to `%APPDATA%\額度小人\pets`. That copy is yours:
edit pictures and settings there (right-click → "Open characters folder"). Saved changes show up
within about 0.3 s.

## Data source

`server` in `pets/config.json`:

- `"demo"` (default): no network at all. Cycles through calm, busy, empty and idle every 15 s.
- A base URL such as `"http://localhost:10026"`: reads `GET /api/quota` every 60 s and
  `GET /api/agents` every 20 s. The menu item "Refresh quota now" also sends `POST /api/refresh`.

The JSON format is in [docs/API.md](docs/API.md), and any small server can provide it. To try the
example one:

```sh
python3 tools/example_server.py 10026            # listens on 127.0.0.1 only
python3 tools/example_server.py 10026 0.0.0.0    # reachable from other machines, no authentication
```

It serves `tools/quota.json` and `tools/agents.json`, created with sample numbers on first use and
ignored by git. Edit them by hand, or replace `load()` with calls to each provider's usage API.
Keep provider keys on the server; the app never needs them.

The bundled characters read these keys:

| Folder | Character | Sign | `/api/quota` keys | `/api/agents` id |
|---|---|---|---|---|
| `claude` | orange cat with a pencil, keeps the count | 5h (left out when the plan has none), Week | `claude` × `5h`, `7d` | `cli:claude` |
| `codex` | white dragon, guards her sign | Week | `codex` × `7d` | `cli:codex` |
| `grok` | a queen, lies on her own decree | Week | `grok` × `7d` | `cli:grok` |
| `neon` | floats, one eye pink and one gold | 5h, Week | `antigravity` × `5h`, `7d` | `cli:antigravity` |
| `vibe` | maid with a very small whale | Month | `mistral` × `vibe_month` | `cli:vibe` |
| `qwen` | lavender cat on the night shift | Agent state and `doing` (local model, no quota) | none | `local:main`, else `cli:qwen` |

`/api/agents` is optional. Without an activity age the default rules keep quota signs visible.
After three missed agent polling periods the app clears the old task and shows an unknown state.

When `/api/quota` fails for 3 polling periods in a row, every character switches to its offline
pose and keeps showing the last known numbers.

## Using it

| Action | Effect |
|---|---|
| Click a character | A pat on the head: she says a line; one who sleeps wakes up for 10 s and holds up her sign |
| Rest the pointer on one who sleeps | She tells you her numbers |
| Drag a character | Moves the whole row; snaps to the top center or top left within 48 px. The position starts locked: untick "Lock position" in the right-click menu first |
| Ctrl + mouse wheel on a character | Zooms the whole row in 5 % steps (menu "Size" has 50–150 % presets) |
| Right-click a character or the tray icon | Adjust, lock position, collapse when quota is used up, size, who is on the strip, window binding, language, refresh, reload, open folder, start at login, developer tools, quit |

### Language

Right-click → "Language": System (default; Chinese systems get Traditional Chinese, all others
English), 繁體中文 or English. Stored as `lang` in `config.json` (`auto` / `zh-TW` / `en`).

### All used up

The countdown follows the highest usage before rounding. A share between 0 and 1 % reads
`<1%`, and a share between 99 and 100 % reads `>99%`. When the reset time passes, that row
shows `—` until the server sends the new window.

When any row on a sign has less than 0.5 % left, the character collapses on it (`critical`). At the
critical threshold with something left she only sweats (`warning`). Right-click → "Collapse on the
sign when quota is used up" (on by default) toggles it off: the usual working / warning / resting
poses stay, and so do the numbers and warning colors. The choice is saved as `showQuotaEmptyPose`
in `config.json` (missing means on) and applies to everybody. You can still preview the pose in
adjust mode.

### Window binding (optional, right-click → "Window binding")

By default the row is always visible. Once you bind windows, it appears only with them. You can
bind as many as you like.

- Quickest: focus a window (a terminal, say) and press **Ctrl+Alt+B**. A character says "Bound: …";
  press again to unbind. The first binding turns on "Show only with bound windows".
- "Bind a window" lists every open window; "Bind a program" covers all windows of one program.
- "Show while a bound window is in front" (default): the row hides about 0.2 s after you switch
  away or minimize (`hideDelaySec`). Clicking the characters does not count as switching away.
- "Show while a bound window is open": the row stays as long as any bound window exists.
- "Remove: …" drops one binding. Closed windows are marked "(closed)", and "Clear closed windows"
  removes them all. In adjust mode the row is always visible.

A single window is matched by its handle (hwnd). Reopening the window or restarting Windows gives
it a new handle, so bind it again. Tabs in one Windows Terminal window share a handle. Window
binding works on Windows only.

Bindings live in `bind` in `config.json`:

```json
"bind": { "enabled": true, "mode": "foreground", "hotkey": "Ctrl+Alt+B", "hideDelaySec": 0.2,
  "match": [ { "hwnd": 1312834, "process": "WindowsTerminal", "title": "claude" }, { "process": "Code" }, { "title": "Codex" } ] }
```

An entry with `hwnd` matches only that window (`process` and `title` are labels). Without `hwnd`,
`process` (program name, case-insensitive) and `title` (text the title contains) are compared;
when both are given, both must match.

### Adjust mode (right-click → "Adjust…")

Click a part, or press Tab (Shift+Tab backwards) to step through each character's image and sign
text box, then the ledge and the whole row. Dragging moves the selected part.

| Key | Character image | Sign text box | Ledge | Whole row |
|---|---|---|---|---|
| Arrows (Shift ×10) | Move 1 px | Move 1 image px | ↑↓ up/down, ←→ overhang | ↑↓ up/down, ←→ gap |
| Alt + arrows | ↑↓ size | Width, height | ↑↓ thickness | ↑↓ size 1 % |
| + / − | | Font size | | |
| [ / ] | | Rotate 0.5° (Shift ×10) | | |

- `P` / `Shift+P` previews the next / previous pose, so every picture can be aligned.
- "Own / shared box" gives the current pose its own text box, for a picture whose paper sits
  somewhere else.
- `Ctrl+S` saves and keeps editing. `Enter` saves, leaves adjust mode and locks the position.
  `Esc` discards the changes.
- To push heads past the top of the screen, select the whole row and press ↑ until "row y" is
  negative, or give one character image a negative y. The window stays at the top edge and cuts
  off the rest.

## Customizing characters

```
pets/
  config.json               server, polling, thresholds, character order, row placement, binding
  characters/<id>/
    character.json          name, quota rows, poses, rules, text box, lines
    normal.png              everyday; normal-blink.png is the small piece laid over it for a blink
    working.png             agent working
    warning.png, critical.png   nearly out, all used up
    idle.png                asleep (no sign, a smaller picture)
    offline.png, pat.png    disconnected, patted on the head
```

Each pose is one whole picture with an empty sign, and the app writes on it; changing pose swaps the
picture. To replace art, overwrite a file with a picture of the same size. To add a pose, add its picture, an entry in `poses` and a rule.
Poses share the character's `textBox`; a picture whose sign sits elsewhere gets its own
(`poses.<pose>.textBox`). Press `P` in adjust mode to reach a pose and align it.

Pictures can be png, gif, webp or apng; `.webm` and `.mp4` play looped and muted. All pictures of
one character share one size (`size`); a pose that should be smaller, such as asleep, names its own
`size`, and the row makes room accordingly. Optional extras, unused by default: a pose can add `front`
(a second picture drawn in front of the ledge), and `rail.ledge.show: true` draws a shared ledge.

To add a character, create a folder under `characters/` with its pictures and a `character.json`
(copy an existing one), then add the folder name to `cast` in `config.json` (the list in "Who is on
the strip") and to `characters` (those who stand there now). The list runs left to right.

### Default rules

Checked top to bottom; the first match picks the pose.

1. Data server unreachable → `offline` (last known numbers with an offline note, or "Can't reach the server" if none)
2. Idle for 30 min or more, or the agent reports asleep or offline, and not clicked in the last 10 s → `idle` (small, no quota shown)
3. Any row with less than 0.5 % left → `critical`
4. Agent working → `working`
5. Any row at 90 % used or more → `warning`
6. Otherwise → `normal`

For example, an idle pose late at night:

```json
{ "if": { "hours": [1, 7] }, "pose": "idle" }
```

### Rule conditions

Every condition in a rule's `if` must hold.

| Condition | Example | Meaning |
|---|---|---|
| `source` | `"offline"` | No successful quota read yet, or 3 quota polling periods since the last success during an outage |
| `agentState` | `["sleeping", "offline"]` | The agent's state is one of these |
| `idleSecAtLeast` | `1800` | Not working, and the last activity was at least this many seconds ago |
| `severity` | `"warning"` | The tightest row is at least this level (thresholds in `config.json`, by used %) |
| `leftBelow` | `20` | Some row has less than 20 % left |
| `clickedWithinSec` | `10` | The character was clicked in the last 10 s |
| `hours` | `[1, 7]` | The hour is from 1 up to 7 (may wrap past midnight, e.g. `[23, 7]`) |
| `not`, `any` | `{ "not": { "clickedWithinSec": 10 } }` | Negation; any one of a list |

A new condition is one function in `QP.conditions` in `app/renderer/js/rules.js`.

### `character.json`

| Field | Meaning |
|---|---|
| `name` | Name shown in adjust mode |
| `size` | Picture size in pixels, e.g. `{ "w": 988, "h": 752 }`; every picture of the character has it, unless a pose names its own |
| `scale`, `offset` | Size factor and position (screen pixels) |
| `agent` | Agent id in `/api/agents`; decides working, idle and asleep. May be a list: the first one the server knows counts |
| `quota` | Rows on the sign: `provider` is a key in `/api/quota`, `window` a window id (`5h`, `7d`), `label` the text; a row with `optional: true` takes no room when the plan has no such window. An empty list shows the agent state instead; with a `｜` in `doing`, the part before it is the large line |
| `footer` | `reset` shows a countdown to the reset of the tightest row; `state` shows none |
| `textBox` | Text box in picture pixels: `x y w h rotate fontSize color`, optional `font`. More than 4.5 times as wide as high: everything on one line, as large as it fits, with the countdown under its bar |
| `poses` | Pose table. Each pose: `img`, `front`, `showQuota` (`false` hides quota), `text` (fixed text instead), `textBox` (a box for this pose only), `size` (its own canvas), `blink` (`img x y w h`, laid over the picture for a blink) |
| `rules` | Checked top to bottom; the first match picks the pose |
| `click` | `say` speaks when clicked; `pose` + `ms` switches to a pose for a moment |
| `lines` | Lines per pose, used for clicks and random chatter |

`name`, `label`, pose `text` and each pose's `lines` can be a single value or one per language:

```json
"label": { "zh-TW": "主 5h", "en": "Main 5h" }
```

Interface strings live in `app/i18n.json`; a new language is one more block with the same keys.

### `config.json`

| Field | Meaning |
|---|---|
| `server` | `"demo"` or the data server's base URL |
| `pollQuotaSec`, `pollAgentsSec` | Polling periods (60 and 20 s) |
| `thresholds` | `warning` and `critical` levels in used % (75 and 90) |
| `cast`, `characters` | All character folders, left to right, and those who stand on the strip now (menu "Who is on the strip") |
| `display` | `used` (default): numbers and bars show used %; `left`: remaining % |
| `lang` | `auto`, `zh-TW` or `en` |
| `showQuotaEmptyPose` | `true` (default): she collapses on the sign when a quota is used up; `false`: skip that pose and keep the working / warning / resting rules. Toggled in the right-click menu; missing means `true` |
| `rail` | Row placement: `anchor` (`top-center`, `top-left` or `free`), `x`, `y`, `shiftY`, `gap`, `scale`, `zoom`, `locked`, `ledge` |
| `bubble` | Random chatter: `enabled`, `autoSec` (seconds between lines, min and max), `showSec` |
| `bind` | Window binding, see above |
| `bundleVersion` | Version of the bundled `pets` folder; leave it alone |

### Upgrades

When a new build carries a higher `bundleVersion`, the old folder is renamed `pets.bak-<time>`, the
new characters and pictures are installed, and your tuning is carried over: placement, row size and
gap, zoom, lock, binding, server, language, used / left display, the used-up pose switch, who stands
on the strip, plus each character's `agent`, position, size and text boxes where you changed them
(`shipped.json` beside a character keeps what the build brought; from version 11 or older, which has
none, they all come along). A text box is carried over only while its pose still uses the same
picture file name. Characters you made yourself move along
with their folders. From version 10 or older all pictures are
new, so only the place, the zoom and the settings of the app come along: heights, gaps and text boxes
tuned to the old pictures would cut off the new ears.

## Privacy

- The app contacts only the `server` you configure; in demo mode it makes no network requests.
  There is no telemetry and no update check. The window loads only local files, and text from the
  server is shown as plain text.
- Settings stay in `%APPDATA%\額度小人`.
- On Windows, a hidden PowerShell process reads the titles and program names of open windows (on
  window events and every 2 s) so that window binding can work. They are kept in memory only.
  Binding a single window saves its handle, program name and title in `config.json`; removing the
  binding deletes them.
- `tools/example_server.py` has no authentication. Keep it on 127.0.0.1 unless you trust the
  network.

## Development

- `npm install && npm start` runs it with Electron on Windows, Linux or macOS (window binding is
  Windows only).
- Browser preview with fake data: `cd app && python3 -m http.server 18777`, then open
  `http://127.0.0.1:18777/renderer/index.html` (`?state=warning|critical|sleep`, `?edit=1`,
  `?lang=en`, `?offline=1` for a lost connection or `?noagents=1` for quota only).
- `tools/package_win.sh` builds `dist/quota-pets-win-x64.zip` from the official Electron Windows
  build. It needs `curl`, `unzip` and `zip`; with `wine` and `dist/rcedit-x64.exe` it also sets the
  exe icon.
- Code map and conventions: [AGENTS.md](AGENTS.md).

## License

- Code: MIT ([LICENSE](LICENSE)).
- Character art (`app/pets/characters/**/*.png`): CC BY-NC 4.0 ([ART-LICENSE.md](ART-LICENSE.md)).
  The pictures were drawn with Qwen-Image on the author's own machine.
- Not affiliated with Anthropic, OpenAI, xAI, Google, Mistral or Alibaba. The characters are fan-made mascots
  themed after their model families.
