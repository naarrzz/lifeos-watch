# lifeos-watch

Zepp OS mini app for the **Amazfit Bip 6** (API_LEVEL 4.2, 390×450 square).
Quick logging from the wrist for two web apps:

- **Time Log**: see the running tile + live timer, tap a tile to switch, tap the running one to stop.
- **Pera**: number pad → category → account → Save. No balances are ever sent to or shown on the watch.

## Status (December 2026)

**Blocked on iOS.** The watch pages and the Worker work, but on an iPhone the Zepp app (10.11.3) never
starts the side service. Every request fails on the watch with `shake timeout`, so the app can't
reach the internet yet. The same happens with a minimal side service and with another open-source
Bip 6 app that works for others, so the problem looks like it is in the Zepp iOS app, not in this code.
Reported here: https://github.com/orgs/zepp-health/discussions/625

```
watch (page/*) ⇄ BLE ⇄ Zepp phone app (app-side) ⇄ HTTPS ⇄ watch.narzangelo.com (worker/) ⇄ Firestore
```

The watch has no internet. The side service (`app-side/index.js`) relays requests to the Worker with
`Authorization: Bearer <watch token>`. The token lives only in the Zepp app's settings storage.

## Pairing

1. In Time Log or Pera: Settings → **Connect watch** → 6-digit code.
2. Zepp app → device → LifeOS → Settings → type the code.
3. The side service calls `POST /pair/claim` and stores the token. "Disconnect" clears it.
   A 401 from the Worker (token revoked on the web) also clears it.

## Layout

| Path | What |
| --- | --- |
| `app.json` | Bip 6 target (deviceSource 9765120 / 9765121 / 10158337), minVersion 4.2 |
| `page/home` | Two big buttons: Time Log, Pera |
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
