# web

Vite + React + TypeScript single-page app. It talks only to the API gateway (`/api/v1/...`). `docker compose up`
serves the built app at http://localhost:8080; the steps below are for working on it.

## Run

Requires Node.js 22+ and the stack running on `localhost:3000` (`docker compose up -d` at the repo root).

```bash
cd apps/web
npm ci
npm run dev        # http://localhost:5173
```

The dev server proxies `/api` (REST and WebSockets) to `http://localhost:3000`, so no CORS setup is needed.

## Pages

| Path | What | Who |
|---|---|---|
| `/` | example record as cloth, latest listings | everyone |
| `/login` | log in or sign up as retailer, wholesaler, weaver or dye house | everyone |
| `/catalog`, `/products/:id`, `/sellers/:id` | search, price steps, ordering, seller page | everyone; retailers order |
| `/verify/:code?` | what a scanned tag opens: who has had the piece, and whether the record matches | everyone |
| `/orders`, `/orders/:id` | progress, payment, cancelling, reviews | retailer, wholesaler |
| `/chat/:threadId?` | messages and price offers, live | retailer, wholesaler |
| `/notifications`, `/account` | inbox; business profile and account id | logged in |
| `/sell`, `/sell/new`, `/sell/:id`, `/sell/insights` | listings, photos, stock, design protection, sales | wholesaler |
| `/pieces`, `/pieces/new`, `/pieces/:id` | custody: add, hand over, accept and sign, print the tag | logged in; weavers add |
| `/signing-key`, `/check-design` | device key or browser wallet; compare a photo with registered designs | logged in |
| `/admin` | categories, roles, design disputes, upkeep | admin |

Shared parts: `ui.tsx` (building blocks), `Cloth.tsx` and `weave.ts` (the woven cloth), `api.ts` (calls, session, live
sockets), `style.css` (design tokens).

The session (access + refresh token and the `/auth/me` user) is kept in `localStorage`. On a 401 the client
refreshes once (shared by parallel requests, since refresh tokens are single-use) and retries; if the refresh
fails it logs out.

## Checks

```bash
npm run typecheck
npm test           # Vitest: fetch wrapper and session logic (src/api.test.ts)
npm run build      # static files in dist/
```
