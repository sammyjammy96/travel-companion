# Waypoint — Travel Companion

A single-page travel companion: flights, weather, events, nearby places, currency, daily brief, and a local survival kit. Dark, Flighty-inspired UI. Built with React + TypeScript + Vite.

## Architecture (read this first)

All data comes from **free, keyless public APIs** so the app works on any static host (GitHub Pages) with no secrets:

| Feature        | Source                                   | Works hosted? |
|----------------|------------------------------------------|---------------|
| City search    | Embedded DB (`src/lib/cities.ts`) + Open-Meteo geocoder fallback | yes |
| Weather        | Open-Meteo (`src/lib/api.ts`)            | yes |
| Currency       | open.er-api.com                          | yes |
| Nearby places  | OpenStreetMap Overpass                   | yes |
| Emergency nos. | Embedded DB (`src/lib/staticdata.ts`)    | yes, offline |
| Flight status  | Claude API (only inside claude.ai) + FR24/FlightAware links | links only |
| Events/phrases | Claude API (only inside claude.ai) + Google/Wikivoyage links | links only |

`src/lib/claude.ts` holds the Claude API helper (works only inside claude.ai artifacts) and the storage wrapper: claude.ai artifact storage when available, then `localStorage` (keys prefixed `waypoint:` since GitHub Pages shares one origin across all of a user's sites), then in-memory as a last resort.

## Develop

```bash
npm install
npm run dev      # local dev server
npx vite build   # production build -> dist/
```

## Deploy

Push to `main` — `.github/workflows/deploy.yml` builds and deploys to GitHub Pages automatically. One-time setup: repo **Settings -> Pages -> Source: GitHub Actions**.

## Ideas / TODO

- PWA manifest + service worker for true offline + home-screen install
- Per-trip history (multiple saved destinations)
