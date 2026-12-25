# Provenance

A B2B marketplace for Indian textile wholesale (starting with sarees), with a tamper-evident,
publicly verifiable **chain of custody** for each piece: weaver → dye-house → wholesaler → retailer.
Every handoff is signed by the receiver's own wallet and anchored in a smart contract, so the history
cannot be quietly rewritten by whoever runs the app. Around that trust core sits a full wholesale
marketplace: catalog, bulk orders and payments, search, stock, analytics, chat with price
negotiation, notifications, and reviews with a trust score.

It is also a deliberately polyglot reference architecture: 16 services in Go, Node.js, Python, Java,
Rust and Solidity, each owning its own datastore and talking over HTTP (through one gateway) and Kafka.

---

## 1. How it works

### Two tracks

**Trust (the differentiator)**
1. A weaver registers a piece (`POST /pieces`) and prints its QR code (`POST /qr/:pieceId/generate`).
2. The current owner offers the piece to the next actor (`POST /pieces/:id/handoffs {toUserId}`).
3. The receiver accepts by signing the handoff hash with their linked wallet (`POST /pieces/:id/handoffs/accept {signature}`).
4. The ledger writes the handoff to **immudb** (fast, tamper-evident reads) and anchors its hash in the
   `ProvenanceRegistry` smart contract (local Anvil chain, or Polygon Amoy).
5. Anyone scans the QR (`GET /qr/:code/resolve`, no login) and sees the timeline; `GET /pieces/:id/verify`
   re-checks it against the chain.
6. **Counterfeit detection**: a wholesaler registers a design image (CLIP embedding in Weaviate);
   anyone can upload a photo to `POST /designs/match` to find which registered design it resembles, and
   a second wholesaler cannot register the same design.

**Commerce (the marketplace)**
1. Wholesalers list products with MOQ and price tiers (catalog); images go to MinIO (media).
2. Retailers search (Elasticsearch), chat with a wholesaler, and negotiate with offers
   (offer → counter → accept).
3. A retailer places a bulk order (a line can cite an accepted offer to use its price, once); stock is
   reserved atomically (inventory-sync); the wholesaler confirms; the retailer pays with Razorpay; a verified
   Razorpay webhook marks it paid; the wholesaler ships and delivers.
4. Every step emits a Kafka event. Notifications turns events into a per-user inbox with a live
   WebSocket; search and analytics index them; reviews records delivered/cancelled outcomes.
5. After delivery the retailer can review the order once; the wholesaler's public **trust score** blends
   a smoothed average rating (70%) with their delivered-vs-cancelled ratio (30%).

### Architecture

```
   clients (web / mobile / curl): HTTP + WebSocket, JWT bearer
                 │
                 ▼  :3000, the only API entry point
        ┌─────────────────┐
        │   api-gateway   │  verifies JWT → sets X-User-Id / X-User-Role,
        │     (Node)      │  rate-limits, proxies HTTP and WebSocket
        └────────┬────────┘
                 │  /api/v1/<prefix> → owning service (table below)
                 ▼
   15 services, each with its own datastore ◄──── Kafka events ────► each other
   (Postgres, Mongo, Redis, MinIO, immudb + EVM chain, Weaviate, Elasticsearch, ClickHouse)
```

Inside the network every service trusts the `X-User-Id` / `X-User-Role` headers the gateway sets after
verifying the token, and enforces its own authorization. **That is why no service port other than the
gateway's may ever be exposed.**

### Services

| Service | Port | Stack | Owns | What it does |
|---|---|---|---|---|
| api-gateway | 3000 | Node/Express | – | JWT check, routing, rate limit, WebSocket proxy, `/api/v1/health` |
| auth-identity | 8081 | Go | Postgres `auth_db` | signup/login/refresh, roles, wallet linking, seeded admin |
| business-profile | 8082 | Node | Mongo `business_profiles` | business profiles, GSTIN, certifications |
| wholesale-catalog | 8083 | Java/Spring | Postgres `catalog_db` | categories, products, MOQ, price tiers |
| order-payment | 8084 | Python/FastAPI | Postgres `order_db` | orders, status flow, Razorpay payments + webhook |
| media-upload | 8085 | Go | Postgres `media_db` + MinIO | image upload/serve |
| provenance-ledger | 8086 | Go | immudb + EVM chain | pieces, signed handoffs, on-chain verify |
| qr-verification | 8087 | Go | Postgres `qr_db` | QR codes, public resolve, scan log |
| counterfeit-detection | 8088 | Python + CLIP | Weaviate | design registry and image matching |
| search | 8089 | Python | Elasticsearch | product/wholesaler/design search, suggest |
| inventory-sync | 8090 | Rust | Redis db 0 | per-warehouse stock, atomic reservations |
| analytics | 8091 | Python | ClickHouse | seller summary, public price trends |
| notifications | 8092 | Go | Redis db 1 | inbox from Kafka events, live WS |
| chat | 8093 | Node | Mongo `chat` + Redis db 2 | threads, messages, offers, live WS |
| reviews | 8094 | Node | Mongo `reviews` | reviews on delivered orders, trust score |
| contracts | – | Solidity/Foundry | chain | `ProvenanceRegistry` (deployed by `contract-deploy`) |

Each service folder has its own `README.md` with endpoints, events, configuration and test commands.

### Kafka topics

| Topic | Producer | Consumers |
|---|---|---|
| `order.placed`, `order.status.changed`, `payment.completed` | order-payment | notifications, analytics, reviews (`status.changed`) |
| `product.changed` (keyed by product id) | wholesale-catalog | search, analytics |
| `piece.registered`, `piece.handoff.offered`, `piece.handoff.signed` | provenance-ledger | notifications (offered, signed) |
| `design.changed` (keyed by design id) | counterfeit-detection | search |
| `chat.message.sent`, `chat.offer.updated` | chat | notifications |

Every event uses the envelope in `schemas/events.json` (`eventId, timestamp, sourceService, eventType, payload`).
Consumers are idempotent (dedup by `eventId` or upsert by key) because Kafka delivers at least once.

### Main API (all under `/api/v1`)

Public (no token): `POST /auth/signup|login|refresh`, `GET /profiles…`, `GET /products…`, `GET /categories…`,
`GET /media/:id[/content]`, `GET /pieces…`, `GET /qr/:code/resolve`, `POST /qr/:code/scan-log`, `GET /designs[/:id]`,
`GET /search[/suggest]`, `GET /inventory/:productId`, `GET /analytics/trends`, `GET /reviews?wholesalerId=`,
`GET /trust-score/:wholesalerId`, `POST /payments/webhook` (Razorpay signature).

Everything else needs `Authorization: Bearer <accessToken>`:
orders and payments, profiles/products writes, pieces and handoffs, `GET /pieces/mine`, designs register/match, inventory updates,
`GET /analytics/seller/:id/summary`, `GET /notifications`, `PATCH /notifications/:id/read`,
`/chat/threads…` (create, list, messages, offers, respond), `POST /reviews`.

WebSockets (token as `?access_token=` because browsers cannot set headers):
`ws://<host>/api/v1/ws/notifications`, `ws://<host>/api/v1/ws/chat/:threadId`.

Responses always use `{ "data": …, "error": { "code", "message" } | null, "meta": {} }`.

---

## 2. Run it locally

Requirements: **Docker Desktop** (with ~8 GB RAM for Docker) and, for the smoke test, **Node.js 22+**.
Nothing else needs installing; every service builds in its own container.

```bash
git clone <repo> && cd MicroServices
cp .env.example .env          # optional locally: every value has a dev default
docker compose up --build -d  # first build takes a while (the CLIP image is large)
curl http://localhost:3000/api/v1/health   # every service should say "ok"
```

End-to-end check (drives Phases 1–5 through the gateway exactly like a client):

```bash
(cd scripts && npm install)   # once
node scripts/smoke.mjs
```

Useful commands:

```bash
docker compose ps                         # what is running
docker compose logs -f chat reviews       # follow one or more services
docker compose up -d --build chat         # rebuild one service after a change
docker compose down                       # stop (data volumes kept)
docker compose down -v                    # stop and wipe all data
```

Logging in as the seeded admin: `POST /api/v1/auth/login {"email": ADMIN_EMAIL, "password": ADMIN_PASSWORD}`.

The web app is at http://localhost:8080 (container `web`, same origin as the API). To work on it with hot reload,
see [`apps/web/README.md`](apps/web/README.md).

---

## 3. Configuration: the `.env` file

There is **one** `.env` file, in the repository root next to `docker-compose.yml`. Docker Compose reads
it automatically. It is git-ignored; `.env.example` is the template. Services do not read `.env`
themselves: compose passes each one the variables it needs (see `docker-compose.yml`).

### Must change before any shared or public deployment

| Variable | Used by | What to put |
|---|---|---|
| `JWT_SECRET` | api-gateway, auth-identity | Long random string (`openssl rand -hex 32`). Both services get the same value. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | auth-identity (seeded admin), smoke | Your admin login. |
| `POSTGRES_PASSWORD` | Postgres + auth, catalog, orders, media, qr | Strong password, URL-safe characters only (letters, digits, `-_`). |
| `MONGO_PASSWORD` | Mongo + profile, chat, reviews | Same rules. |
| `MINIO_PASSWORD` | MinIO + media-upload | Same rules, at least 8 characters. |
| `CLICKHOUSE_PASSWORD` | ClickHouse + analytics | Same rules. |

The database passwords are applied when a data volume is **first** created. Changing them later means
`docker compose down -v` (wipes data) or changing the password inside the database by hand.

### Needed for specific features

| Variable | Feature | Without it |
|---|---|---|
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Payments (dashboard.razorpay.com → API keys, test mode first) | `POST /orders/:id/payment` answers 503 `PAYMENTS_NOT_CONFIGURED`. Orders can still be placed and confirmed, but not paid, so not shipped, delivered or reviewed. |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook → order `paid`. Create the webhook in the Razorpay dashboard pointing at `https://<your-domain>/api/v1/payments/webhook`, events `payment.captured`, `payment.failed` | Webhook answers 503. |
| `PUBLIC_BASE_URL` | Origin of the web app, printed into QR codes, e.g. `https://provenance.example.com` | Defaults to `http://localhost:8080`, so printed QR codes only work locally. |
| `UNPAID_ORDER_HOURS` | Hours until an unpaid order is cancelled and its stock released (only while payments are configured) | 72 |
| `CHAIN_RPC_URL`, `RELAYER_KEY`, `CONTRACT_ADDRESS` | Real chain (e.g. Polygon Amoy `https://rpc-amoy.polygon.technology`, a funded relayer private key, the deployed `ProvenanceRegistry` address) | Uses the local Anvil chain with its well-known dev key. **Never use the default key on a real network.** |
| `MATCH_THRESHOLD` | Counterfeit match cut-off (0–1) | Placeholder 0.9 until calibrated on real photos. |
| `RATE_LIMIT_PER_MINUTE`, `AUTH_RATE_LIMIT_PER_MINUTE` | Gateway requests, and login or signup attempts, per IP per minute | 300 and 30. |

### Example production `.env`

```env
JWT_SECRET=3f9c...64-hex-chars...
ADMIN_EMAIL=ops@yourcompany.in
ADMIN_PASSWORD=a-long-admin-password
POSTGRES_PASSWORD=pg-Strong-Password-1
MONGO_PASSWORD=mongo-Strong-Password-1
MINIO_PASSWORD=minio-Strong-Password-1
CLICKHOUSE_PASSWORD=ch-Strong-Password-1
RAZORPAY_KEY_ID=rzp_live_xxxxxxxx
RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxx
RAZORPAY_WEBHOOK_SECRET=the-secret-you-typed-in-the-dashboard
PUBLIC_BASE_URL=https://provenance.yourcompany.in
CHAIN_RPC_URL=https://rpc-amoy.polygon.technology
RELAYER_KEY=0x<funded relayer private key>
CONTRACT_ADDRESS=0x<deployed ProvenanceRegistry>
CONTRACT_DEPLOY_BLOCK=<block number contracts/deploy.sh printed>
RATE_LIMIT_PER_MINUTE=300
```

---

## 4. Deploying

The compose file runs the whole platform on one machine (a VM with 4+ vCPU and 16 GB RAM is comfortable).

1. Install Docker Engine + the compose plugin on the server and copy the repository there.
2. Create `.env` as above (never commit it), plus `DOMAIN=provenance.yourcompany.in` (DNS A/AAAA record
   pointing at the server) and `IMMUDB_PASSWORD=<strong password>` (replaces immudb's default login).
3. Start with the production override (needs Docker Compose >= 2.24):
   `docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build -d`.
   `docker-compose.prod.yml` unpublishes every infrastructure and service port (only Caddy listens, on
   80/443), adds Caddy (`infra/Caddyfile`) with automatic HTTPS for `DOMAIN` in front of the gateway
   (WebSocket upgrades for `/api/v1/ws/` pass through) and sets `TRUST_PROXY=1` so the gateway rate-limits
   per client IP from `X-Forwarded-For`, gives every datastore a named data volume, and refuses to
   start while any of `JWT_SECRET`, `ADMIN_PASSWORD`, `POSTGRES_PASSWORD`, `MONGO_PASSWORD`, `MINIO_PASSWORD`,
   `CLICKHOUSE_PASSWORD`, `IMMUDB_PASSWORD`, `PUBLIC_BASE_URL`, `DOMAIN`, `ADMIN_EMAIL`, `CHAIN_RPC_URL`,
   `RELAYER_KEY`, `CONTRACT_ADDRESS` is unset.
   Check what will be published with `docker compose -f docker-compose.yml -f docker-compose.prod.yml config`.
4. Open only 80/443 (TCP, plus 443/UDP for HTTP/3) in the server firewall.
5. Open `https://<domain>` (web app) and `curl https://<domain>/api/v1/health` (API).
6. Point the Razorpay webhook at `https://<domain>/api/v1/payments/webhook`.
7. Choose the chain before launch (`.env.example`, "Provenance chain"): the bundled private chain, kept in a volume,
   or a public one. For a public chain, `contract-deploy` deploys `ProvenanceRegistry` with your funded `RELAYER_KEY` and
   prints the `CONTRACT_ADDRESS` and `CONTRACT_DEPLOY_BLOCK` to set. It refuses Anvil's public dev key there.
   Pieces recorded on one chain do not verify on another.
8. Backups: with the prod override, Postgres, Mongo, MinIO, immudb, ClickHouse, Redis, Elasticsearch,
   Weaviate and Caddy's certificates live in named volumes (`docker volume ls`), so `down` + `up` keeps them
   (`down -v` deletes them). `scripts/backup-volumes.sh <dir>` stops the stack, tars every named volume into
   `<dir>/<timestamp>/`, and starts the stack again (run it nightly from cron; restore steps are in the script).
   Or move to managed databases by changing the URLs in compose.

Known limits worth knowing before going live:
- There is no password reset or email verification: both need an email provider.
- Refunds are manual. A payment captured for an order that was already cancelled is marked `refund_due` on the order;
  refund it from the Razorpay dashboard.
- Counterfeit matching is uncalibrated, so the web app shows similar designs, never a genuine/counterfeit verdict.
- Provenance proves who held a piece after it was registered. It cannot prove that the first registration was honest:
  anyone can sign up as a weaver. Business names, GSTINs and certifications are self-declared.
- On the private chain, whoever runs the server can rewrite history; a public chain removes that trust.
- Everything runs on one machine: no failover, and an update restarts services.

---

## 5. Tests

GitHub Actions (`.github/workflows/ci.yml`) runs every service's tests on each pull request and push to
`main`, one check per service, against real Mongo, Redis, Postgres, immudb and Anvil.

Every service has its own tests, run in Docker (no local toolchains needed). With the stack up:

```bash
# Node services (chat and reviews use the compose Mongo/Redis)
docker run --rm -v "$PWD/services/api-gateway:/app" -w /app node:20-alpine sh -c "npm ci && npm test"
docker compose run --rm --no-deps -e MONGO_URL="mongodb://root:rootpassword@mongodb:27017/bp_test?authSource=admin" business-profile npm test
docker run --rm --network microservices_provenance_net -v "$PWD/services/chat:/app" -w /app \
  -e TEST_MONGO_URL="mongodb://root:rootpassword@mongodb:27017/chat_test?authSource=admin" -e TEST_REDIS_URL=redis://redis:6379/5 \
  node:20-alpine sh -c "npm ci && node --test"
docker run --rm --network microservices_provenance_net -v "$PWD/services/reviews:/app" -w /app \
  -e TEST_MONGO_URL="mongodb://root:rootpassword@mongodb:27017/reviews_test?authSource=admin" \
  node:20-alpine sh -c "npm ci && node --test"
# Go services
docker run --rm --network microservices_provenance_net -e TEST_REDIS_URL=redis://redis:6379/15 \
  -v "$PWD/services/notifications:/app" -w /app golang:1.23-alpine go test ./...
# Solidity
docker build -t provenance-contracts contracts && docker run --rm provenance-contracts -c "forge test"
```

(Use your own passwords in the URLs if you changed them in `.env`.) The other services follow the same
pattern; their exact commands are in each service's tests and in `docs/CONTRIBUTING.md` locally.
Windows Git Bash: prefix `docker run` with `MSYS_NO_PATHCONV=1` and use `$(pwd -W)` instead of `$PWD`.

---

## 6. Repository layout

```
services/<name>/     one folder per service: code, tests, Dockerfile
contracts/           ProvenanceRegistry smart contract (Foundry) + deploy script
schemas/events.json  Kafka event envelope
apps/web/            React web app
infra/               Postgres init (one database per service), Caddy
scripts/smoke.mjs    end-to-end test through the gateway
docker-compose.yml   the whole platform
.env.example         configuration template
```
