# lifeos-watch

Zepp OS mini app for the **Amazfit Bip 6** (API_LEVEL 4.2, 390×450 square).
Quick logging from the wrist for two web apps:

- **Time Log**: see the running tile + live timer, tap a tile to switch, tap the running one to stop.
- **Punla**: number pad → category → account → Save. No balances are ever sent to or shown on the watch.

## Status (December 2026)

**Working on iOS (2026-12-14).** The side service starts and pairing works. The earlier
`shake timeout` was the Zepp iOS app keeping the phone side of an appId stuck on its first installed
build (see zeppos-samples#91). Moving to a fresh appId (20010) fixed it. If the phone side ever looks
stale after an update, a new appId or a Zepp app reinstall clears it.
Discussion: https://github.com/orgs/zepp-health/discussions/625

```
watch (page/*) ⇄ BLE ⇄ Zepp phone app (app-side) ⇄ HTTPS ⇄ watch.narzangelo.com (worker/) ⇄ Firestore
```

The watch has no internet. The side service (`app-side/index.js`) relays requests to the Worker with
`Authorization: Bearer <watch token>`. The token lives only in the Zepp app's settings storage.

## Pairing

1. In Time Log or Punla: Settings → **Connect watch** → 6-digit code.
2. Zepp app → device → LifeOS → Settings → type the code.
3. The side service calls `POST /pair/claim` and stores the token. "Disconnect" clears it.
   A 401 from the Worker (token revoked on the web) also clears it.

## iPhone shortcuts and widget

The Time Log iPhone app uses the same Worker to save a tile tap without opening. The signed-in web page gets it a phone
token (`POST /phone/token`), kept apart from watch tokens: it only works on `POST /tl/queue`, reads nothing back, and
goes away on sign out. Each tap carries the time it was made; one from before the last log started is left out, so
sending a tap twice changes nothing.

## Layout

| Path | What |
| --- | --- |
| `app.json` | Bip 6 target (deviceSource 9765120 / 9765121 / 10158337), minVersion 4.2 |
| `page/home` | Two big buttons: Time Log, Punla |
| `page/timelog` | Running card + scrollable tile list |
| `page/pera` | Amount → category → account → save |
| `app-side/` | Side service (`index.js`), Worker base URL + mock switch (`config.js`), offline mock (`mock.js`) |
| `setting/index.js` | Zepp settings page: pair code, status, Disconnect |
| `shared/` | UI helpers and the watch→phone RPC wrapper |
| `worker/` | Cloudflare Worker (separate deploy) |

Side-service methods: `tl.get`, `tl.tap {cat}`, `pera.get`, `pera.add {amt, cat, acc}`.
Errors come back as `{error}`: `offline` → "Can't reach phone", `not_paired`/`unauthorized` → pair again.

## Build

```bash
npm install
npx zeus build      # dist/*.zab
npx zeus dev        # Zepp OS Simulator (pick the Bip 6 model first)
npx zeus preview    # QR install on a real watch (needs a Zepp developer login)
```

Set `MOCK = true` in `app-side/config.js` to run against in-memory sample data instead of the Worker.

## Tests

`node worker/test.mjs` checks the Worker. GitHub runs it on every push and pull request (`.github/workflows/tests.yml`).
