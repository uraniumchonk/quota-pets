# Data API

Set `server` in `pets/config.json` to a base URL. The app calls two endpoints with plain
`GET` and expects JSON. Fields not listed here are ignored. Any language works;
`tools/example_server.py` is a minimal server to start from.

## `GET /api/quota` (every `pollQuotaSec`, default 60 s; 5 s after a failed read)

```json
{
  "quota": {
    "claude": {
      "ok": true,
      "windows": [
        { "id": "5h", "used_pct": 32.0, "severity": "normal" },
        { "id": "7d", "used_pct": 99.0, "severity": "critical" }
      ]
    },
    "codex": { "ok": true, "windows": [ { "id": "7d", "used_pct": 16.0 } ] }
  }
}
```

To try the countdown, set the 7d window's `resets_at` to the current Unix time in seconds
plus 3600. In a live feed, use the provider's actual reset time.

| Field | Meaning |
|---|---|
| `quota.<provider>` | Any key. A character's `quota[].provider` picks it. Lines of a provider that is not in the reply are left off the sign while the character has other lines to show. |
| `enabled` | Optional. `false` (a plan that ended or is switched off) leaves its lines off the same way. |
| `ok` | `false` shows the rows as `—`. |
| `windows[].id` | Any string. A character's `quota[].window` picks it (e.g. `5h`, `7d`). |
| `windows[].used_pct` | Percent used, 0–100. A missing or invalid percentage shows `—`. Rules and the choice of countdown use the unrounded percentage. |
| `windows[].resets_at` | Unix seconds of the next reset. Optional. Once the time passes, the sign shows `—` for that window and ignores its old severity until the server updates it. Omit the field if the reset is unknown. |
| `extras.no_5h_window` | Optional. `true` when the official reply has no 5h window (a plan without a 5h limit); a `5h` row then reads "no limit" instead of `—`. |
| `windows[].severity` | Optional `normal` / `warning` / `critical`. The app also derives severity from `thresholds` in `config.json` and takes the worse of the two. |

## `GET /api/agents` (every `pollAgentsSec`, default 20 s)

```json
{
  "agents": [
    { "id": "cli:claude", "state": "working", "last_activity_age_sec": 12, "doing": "editing main.cjs" },
    { "id": "cli:codex", "state": "sleeping", "last_activity_age_sec": 5400 }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Any string. A character's `agent` picks it. |
| `state` | `working`, `idle`, `sleeping`, `offline` or `unknown`. Rules read it (`agentState`). |
| `last_activity_age_sec` | Seconds since the agent last did something. Rules read it (`idleSecAtLeast`). |
| `doing` | Optional text, shown on the sign of a character without quota rows. With a `｜` in it (`"2 running｜Qwen4 35B"`), the part before it is the large line and the rest the small one. |

This endpoint is optional. Without it every agent counts as `unknown`. A missing activity age
does not satisfy `idleSecAtLeast`, so quota signs still work with just `/api/quota`. If reads fail
for three agent polling periods, the old state and task expire. Quota stays independent.

## `POST /api/refresh` (optional)

Called by the tray menu item "立即刷新額度" before re-reading `/api/quota`. A 404 or an 8 s
timeout still leads to a fresh read. A slower, older read cannot overwrite that result.

## Offline

If a response lacks a `quota` object, the app keeps the previous sample and retries in 5 s.
An empty object is a valid response. Before the first success, or after 3 quota polling
periods without a successful read during an outage, rules see `source: "offline"` and the
default rules switch every character to the `offline` pose with the last known numbers.

## Security

The endpoints have no authentication and the app sends no credentials. Keep provider keys on
the server, and serve it on localhost or a network you trust: anyone who can reach it can read
your quota and the `doing` text.
