# WeTrack

A personal health and fitness tracker: log workouts, meals, sleep and weight, set goals, follow guided exercise plans and
see a 30-day weight estimate.

**Live demo:** _add your Cloudflare link here_ (no sign-up: pick a sample account) 

| Sample account | Password | What it shows |
|---|---|---|
| `newuser` | `demo12345` | A first-day account with nothing logged |
| `demo` | `demo12345` | Three months of records |


| Landing page | Dashboard | Phone |
|---|---|---|
| ![Landing](docs/screenshots/landing.png) | ![Dashboard](docs/screenshots/app-desktop.png) | ![Phone app](docs/screenshots/app-phone.png) |

## Two ways it runs

| | Full app | Portfolio demo |
|---|---|---|
| Hosting | Google Apps Script web app | Cloudflare (static files) |
| Database | Google Sheets | The visitor's own browser (`localStorage`) |
| Server code | `apps-script/code.gs` | The same `code.gs`, run in the browser |

The demo has no server. `build.js` wraps the unchanged backend, and `demo/runtime.js` stands in for the Google services it
calls (spreadsheet, cache, lock, hashing and `google.script.run`). Each visitor gets a private sandbox with two sample accounts and no sign-up. They are
rebuilt once a day so the charts stay current.

**The demo is not secure and is not meant to be:** sign-in is checked in the visitor's own browser. Real multi-user use
needs the Apps Script deployment or a real backend.

## Built with

HTML, CSS and plain JavaScript (no framework), Google Apps Script, Google Sheets, Cloudflare Workers static assets.

## Run it locally

Needs Node 20 or newer.

```
npm run build        # builds the demo into dist/
npx wrangler dev     # serves it the way Cloudflare does
npm test             # server tests
npm run test:demo    # browser check of the built demo (needs Python + Playwright + Chromium)
npm run e2e          # browser check of the full app
```

## Deploy the demo (GitHub + Cloudflare)

1. Push this folder to a GitHub repository.
2. In the Cloudflare dashboard open **Workers & Pages**, create an application and import that repository.
3. Name the project `wetrack-demo` (it must match `name` in `wrangler.jsonc`).
4. Leave the build command empty and the deploy command as `npx wrangler deploy`. Deploy.

Every push to the main branch then redeploys the demo.

## Project layout

| Path | What it is |
|---|---|
| `apps-script/` | The full app: `code.gs`, `Index.html`, `appsscript.json` |
| `demo/` | Demo-only files: browser runtime, notice bar, headers, icon |
| `build.js` | Turns the two above into `dist/` |
| `tests/` | Server tests, browser tests and a local Apps Script stand-in |
| `wrangler.jsonc` | Cloudflare settings |

## Set up the full app (Google Apps Script)

1. Create a blank Google Sheet, then open **Extensions > Apps Script**.
2. Paste `apps-script/code.gs` into `Code.gs`, and add an HTML file named `Index` with the contents of `Index.html`.
3. In Project Settings show the manifest file and paste in `appsscript.json`.
4. Run `setup` once (and `seedDemo` if you want sample data).
5. **Deploy > New deployment > Web app**, execute as yourself.

## Design notes

- The weight estimate uses Mifflin-St Jeor resting energy, averages intake over the days meals were logged, and shows the
  actual change beside the estimate.
- Calories are recalculated by the backend; the page's numbers are never trusted.
- Passwords are stored as salted SHA-256 hashes, with a lockout after repeated wrong attempts.
- Frosted-glass surfaces fall back to solid ones when blur is unsupported or reduced transparency is requested.
- The demo serves its own fonts (Onest, SIL Open Font License) and sends a Content Security Policy.
- Motion respects the "reduce motion" setting.

It is not medical advice.
