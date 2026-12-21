# ChateauSolar — Chateau Lake Solar Telemetry

Live solar dashboard for an off-grid system: EG4 6000XP AIO inverter, EVE Lifepo4 48V 60 kWh battery, Westinghouse 7500DF generator, and a Tracer MPPT charge controller. Reads live telemetry from Prometheus and renders an animated energy-flow diagram, stat trends, weekly insights, and daily/weekly energy charts.

## Data sources

| Source | Prometheus host | Metrics |
|---|---|---|
| EG4 inverter / battery | `oracle.inetd.com:9090` (local shim on port 8099) | `eg4_*` |
| Tracer MPPT solar | `oracle.inetd.com:9090` (series remote-written from the ironman collector) | `AGM_Tracer{mode="..."}` |

The production build queries relative `/api/*` paths on its own origin; nginx proxies them to the local Prometheus. Both Prometheus hosts also allow CORS (`acao=*`), so a standalone build can query them directly from the browser.

## Development

```
npm install
npm run dev        # http://localhost:3000
```

The dev server (`server.ts`, Express + Vite middleware) proxies `/api/*` to the Prometheus hosts, so no CORS setup is needed in dev.

## Building a release bundle

**Production builds use relative API paths** — no env vars. The app calls `/api/query_range`, `/api/query` and `/api/tracer/query` on its own origin, and nginx (`/etc/nginx/snippets/solar-api.conf`, included by the `oracle.inetd.com` server blocks) proxies those to the local Prometheus (`127.0.0.1:9090`; the Tracer MPPT series arrive there via ironman remote-write). This keeps the app working over both http and https — baking in absolute `http://…:9090` URLs causes mixed-content blocks on https pages.

```
# PowerShell — plain build, relative paths (correct for the oracle.inetd.com deployment)
npm run build
```

Only bake in absolute URLs for a standalone deployment with no reverse proxy (and only over http, or the Prometheus host must serve https):

```
$env:VITE_API_BASE='http://oracle.inetd.com:9090'
$env:VITE_TRACER_API_BASE='http://www.inetd.com:9090'
npm run build
```

Output lands in `dist/` (`index.html` + `assets/`). A release zip contains `index.html`, `assets/`, and `VERSIONS.md` at the zip root.

## Deploy

The live site is served by nginx from `/home/joe/HTML/solar/` (oracle.inetd.com). Copy the built `dist/` contents there:

```
scp dist/index.html oracle:/home/joe/HTML/solar/index.html
scp dist/assets/index-*.js oracle:/home/joe/HTML/solar/assets/
ssh oracle 'rm -f /home/joe/HTML/solar/assets/<old-index-*.js> && chmod 644 /home/joe/HTML/solar/index.html /home/joe/HTML/solar/assets/index-*.js'
```

Older release zips were unzipped to `/home/joe/OpenClaw/workspace/HTML/SolarSite-v0.4/Lake` (staging copy, not served).

## Runtime requirements (web server)

**None — no npm, no Node.js, no build step on the server.** The release zip is a fully pre-built static bundle: Vite has already compiled and bundled all the React/TypeScript code into `assets/index-*.js` and `assets/index-*.css`. The web server only needs to serve static files — nginx, Apache, Caddy, or even `python3 -m http.server` will do.

npm/Node are only needed on the **dev machine**, for `npm run dev` (local dev server with the Express proxy) and `npm run build` (producing the `dist/` bundle that goes into the release zip). The dev server (`server.ts`) is not part of the release.

## Notes

- The built app calls Prometheus directly from the browser — no backend required on the web server.
- If the site is served over HTTPS, the browser will block the HTTP Prometheus calls (mixed content). Serve over HTTP or proxy Prometheus through the web server.
- Full version history: [VERSIONS.md](VERSIONS.md).