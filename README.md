# StockFlow API

Backend for StockFlow, a warehouse and supply chain system for one company with several warehouses. It covers purchasing, receiving, stock, sales orders, picking, delivery, invoicing and payments, plus three AI features: a restock agent, stock anomaly detection and a chat assistant.

The web app lives in [warehouse-frontend](https://github.com/Meharab-27/warehouse-frontend). The full functional spec is in [PROJECT_REQUIREMENTS.md](PROJECT_REQUIREMENTS.md).

- [Quick start](#quick-start)
- [AI features](#ai-features)
- [Configuration](#configuration)
- [API overview](#api-overview)
- [Project structure](#project-structure)
- [Deployment notes](#deployment-notes)

## Stack

Node.js 22+, TypeScript, Express 5, Prisma 7 on PostgreSQL, Redis, Socket.IO, Zod, LangChain (any OpenAI-compatible model), Stripe, Cloudinary, Nodemailer and node-cron.

## Quick start

You need Node.js 22 or later, PostgreSQL with the `vector` extension, and Redis.

**1. Start PostgreSQL and Redis.** With Docker:

```sh
docker run -d --name stockflow-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=warehouse -p 5433:5432 pgvector/pgvector:pg17
docker run -d --name stockflow-redis -p 6379:6379 redis:7-alpine
```

The first migration also enables `prisma_postgres`, an extension that only exists on Prisma's hosted Postgres. On any other server, add an empty stand-in once, before migrating:

```sh
docker exec stockflow-db bash -c 'cd /usr/share/postgresql/17/extension && printf "default_version = '"'"'1.0'"'"'\nrelocatable = true\n" > prisma_postgres.control && echo "-- local stub" > prisma_postgres--1.0.sql'
```

Run that command in a POSIX shell (Git Bash or WSL on Windows).

**2. Install and configure.**

```sh
npm install
cp .env.example .env
```

In `.env`, set at least:

```ini
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/warehouse
JWT_ACCESS_SECRET=<long random string>
JWT_REFRESH_SECRET=<another long random string>
EMAIL_MODE=console
```

`EMAIL_MODE=console` prints invitation emails in the terminal instead of sending them.

**3. Create the tables and the first admin, then run.**

```sh
npx prisma migrate deploy
npm run seed:admin
npm run seed:demo   # optional, see below
npm run dev
```

The API is at `http://localhost:5000/api/v1`. Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`.

### Demo data

`seed:demo` adds about six months of history, so forecasts and the AI features have something to work with, and plants six stock anomalies in the current week. Use it only on an empty development database. It creates these accounts, all with the password `Demo@12345` (or `DEMO_PASSWORD`):

| Email | Role |
| --- | --- |
| `purchase@stockflow.local` | Purchase manager |
| `manager.dhaka@stockflow.local`, `manager.ctg@stockflow.local` | Warehouse manager |
| `rahim@stockflow.local`, `karim@stockflow.local` | Warehouse staff |
| `sales@stockflow.local` | Sales officer |
| `driver@stockflow.local` | Driver |

The driver covers both warehouses, and every product has a barcode, so you can try picking, dispatch and live delivery tracking straight away. A demo driver created before this change needs a warehouse, set under Users.

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start with reload |
| `npm run build`, `npm start` | Bundle to `dist/`, then run it |
| `npm run seed:admin` | Create the first admin, if there is none |
| `npm run seed:demo` | Load the demo data |
| `npm run ai:eval` | Run the anomaly scan on the demo data and report precision and recall |
| `npm run ai:eval:copilot` | Ask the copilot test questions on the demo data and check tools and numbers. Uses your model. |
| `npm test`, `npm run typecheck`, `npm run lint` | Unit tests, types, code style |
| `npm run test:llm` | Check that the configured model responds and can call tools |

Unit tests cover the forecast, anomaly rules, model tool loop, picking route and request protection. They need no database or model. GitHub Actions runs lint, types, tests and the build on every pull request.

## AI features

| Feature | What it does | Who can use it | Needs a model |
| --- | --- | --- | --- |
| [Restock agent](#restock-agent) | Drafts purchase orders for products running low | Admin, purchase manager | To draft orders. Suggestions work without one. |
| [Anomaly detection](#anomaly-detection) | Flags unusual stock loss and activity | Admin, warehouse manager | No |
| [Ops Copilot](#ops-copilot) | Answers questions about stock, sales and orders in chat | All staff except drivers | Yes |

All three follow the same rules:

- **Numbers come from code.** Quantities, prices and scores are calculated from the database. The model chooses which tools to call and explains the results.
- **People decide.** The only business records the AI can create are draft purchase orders, and someone else must approve each one.
- **Access follows the user.** Role and warehouse limits are enforced in the code behind each tool, not in the prompt.

### Connect a model

Any OpenAI-compatible API that supports tool calling works, including OpenAI, OpenRouter, Groq, NVIDIA NIM and a local Ollama.

```ini
LLM_API_KEY=your-key
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_MODEL=openai/gpt-4o-mini
```

Choose one fixed model. Routers such as `openrouter/free` can switch models between requests, which breaks agent runs. Then run `npm run test:llm`. `GET /api/v1/ai/status` reports whether a model is configured.

**Data sharing:** tool results go to the provider you configure. They can include products, stock, sales totals, suppliers and purchase prices. The copilot also sends the user's name, role and recent chat messages. Use a local model if that data must stay in-house.

### Restock agent

1. Code works out what each warehouse needs from the sales forecast, reorder levels, available stock, incoming deliveries and existing drafts.
2. Suppliers are scored from the past year: price 35%, lead time 15%, fill rate 15%, rating 15%, quality 10%, on-time delivery 10%.
3. The model picks suppliers and quantities, and explains its choices.
4. Code checks the whole plan, then creates **draft** purchase orders.
5. Other admins and purchase managers are notified. The creator can't approve their own draft.

The check rejects products that don't need stock, suppliers that don't sell the product, and quantities above 1.5 times the need. Prices always come from the supplier's price list.

`POST /restock-agent/run` returns at once, and the run continues in the background. Each step is saved and sent live (`agent:step`, then `agent:finished`). Only one run can be active. A run with no activity for five minutes is closed.

Long lists are read in pages of 40, most urgent first. If the model is missing or fails, the run ends as `FALLBACK` with the calculated plan. If it fails after creating drafts, those drafts are kept, listed and announced to approvers.

Scheduled runs act as the longest-standing active admin, so a different admin or purchase manager has to approve those drafts.

### Anomaly detection

Each scan compares the current period (7 days by default) with the 12 before it, using robust statistics that ignore one-off outliers in the history.

| Type | Flags |
| --- | --- |
| `ADJUSTMENT_SPIKE_USER` | Unusually large write-downs under one account |
| `ADJUSTMENT_SPIKE_PRODUCT` | Unusual shrinkage of one product |
| `AFTER_HOURS_ACTIVITY` | Stock movements outside 08:00–20:00 Dhaka time |
| `SUPPLIER_QUALITY` | A jump in damaged or short deliveries |
| `TRANSFER_LOSS` | Units lost between warehouses |
| `SALES_SPIKE` | Demand far above normal, or a possible entry error |

Each finding has a severity, the value at stake and plain-language reasons. It describes unexplained variance and never accuses anyone. A manager marks it `CONFIRMED` or `FALSE_ALARM`, and later scans keep that decision unless the loss at least doubles. Repeated false alarms about the same subject raise the bar for the next one, and nobody can review a finding about their own activity. New `HIGH` findings send a live notification. Warehouse managers see findings for their own warehouses, plus supplier findings that aren't tied to a single warehouse. Findings about a person across warehouses are for admins only.

On the demo data, `npm run ai:eval` finds all six planted anomalies with no false alarms. That data was built for this check, so expect to tune `AI_ANOMALY_HIGH_VALUE` for real stock.

### Ops Copilot

Chat in English or Bangla, for example "Which products are low in Dhaka?" or "What expires this month?". Answers arrive as they are written, with the records and charts behind them, and conversations are saved per user. It is read-only and has 14 tools:

| Tool | Available to |
| --- | --- |
| Warehouses, product search, stock levels, expiring batches, own tasks | All staff except drivers |
| Sales summary | Admin, purchase manager, warehouse manager, sales officer |
| Open purchase orders | Admin, purchase manager, warehouse manager, warehouse staff |
| Sales orders | Admin, sales officer, warehouse manager, warehouse staff |
| Shipments | Admin, sales officer, warehouse manager |
| Invoices | Admin, sales officer |
| Restock forecast, supplier scores, purchase order suggestion (not saved) | Admin, purchase manager |
| Anomalies | Admin, warehouse manager |

Only admins and purchase managers see cost prices and purchase totals. Without a model, chat returns `503`.

### AI endpoints

All paths start with `/api/v1/ai`.

| Method and path | Purpose |
| --- | --- |
| `GET /status` | Whether a model is configured |
| `GET /restock-agent/suggestions` | Calculated plan, without the model |
| `POST /restock-agent/run` | Run the agent, optionally for one `warehouseId` |
| `GET /restock-agent/runs`, `GET /restock-agent/runs/:id` | Past runs, with steps and drafts |
| `POST /anomalies/scan` | Scan now, with optional `windowDays` (1–90) |
| `GET /anomalies`, `GET /anomalies/:id` | List or read findings |
| `PATCH /anomalies/:id/review` | Set `CONFIRMED` or `FALSE_ALARM`, with an optional note |
| `POST /copilot/chat` | Send `message`, with `conversationId` to continue a chat |
| `POST /copilot/chat/stream` | The same as server-sent events: `tool-start`, `tool-end`, `token`, then `done` or `error` |
| `GET /usage` | Tokens and estimated cost, optional `days` (admin) |
| `GET /copilot/conversations`, `GET /copilot/conversations/:id` | The user's saved chats |

Per user, chat is limited to 20 requests a minute. Agent runs and scans share a limit of 5 every 5 minutes.

## Configuration

[.env.example](.env.example) lists the usual settings.

| Variables | Notes |
| --- | --- |
| `DATABASE_URL` | Required |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Always set these. The built-in defaults are public. |
| `FRONTEND_URL` | Allowed browser origin and the base for links in emails |
| `REDIS_*` | Needed for sign-in, password reset and the AI rate limits. The server starts without Redis, but those requests fail. |
| `EMAIL_MODE`, `SMTP_*`, `EMAIL_FROM` | `smtp` sends real email. `console` prints it and is refused in production. |
| `CLOUDINARY_*` | Profile images and delivery proofs |
| `STRIPE_*` | Card payments. Point the webhook at `/api/v1/payments/stripe/webhook`. |
| `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` | See [Connect a model](#connect-a-model) |
| `LLM_TIMEOUT_MS` | Time limit per model request. Default `60000`. |
| `LLM_INPUT_PRICE_PER_MILLION`, `LLM_OUTPUT_PRICE_PER_MILLION` | Optional prices in USD, for the cost estimate |
| `TRUST_PROXY` | Number of proxies in front of the API. Default `1` in production, `0` otherwise. |
| `AI_RESTOCK_CRON` | Default `0 1 * * *`. Skipped when no model is configured. |
| `AI_ANOMALY_CRON` | Default `30 20 * * *` |
| `AI_ANOMALY_HIGH_VALUE` | Loss in BDT that makes a finding `HIGH`. Default `20000`. |

Cron times use the server's clock. On a UTC server the defaults are 07:00 and 02:30 in Dhaka. Set either one to `off` to disable it.

## API overview

Everything is under `/api/v1`.

| Area | Paths |
| --- | --- |
| Access | `/auth`, `/users` |
| Setup | `/company`, `/warehouses`, `/locations`, `/categories`, `/units` |
| Stock | `/products`, `/inventory`, `/transfers` |
| Purchasing | `/suppliers`, `/purchase-orders`, `/grns` |
| Sales and delivery | `/customers`, `/sales-orders`, `/shipments` |
| Billing | `/invoices`, `/payments` |
| Insight | `/dashboard`, `/reports`, `/forecasts`, `/ai`, `/audit` |
| Alerts | `/notifications` |

- **Sign-in:** `POST /auth/login` sets HTTP-only cookies. Clients without cookies can send `Authorization: Bearer <token>`. There is no public registration, because accounts are created by invitation.
- **Responses:** `{ success, statusCode, message, data, meta }`, with paging details in `meta`. Report endpoints for movements, purchases, suppliers and sales also return a top-level `chart`: `{ type: "line" | "bar", labels, series: [{ name, data }] }`, covering all rows that match the same filters, not only the current page. Errors return `{ success, message, errorSources }`.
- **Roles:** admin, purchase manager, warehouse manager, warehouse staff, sales officer, driver, supplier and customer. Warehouse managers and staff are limited to their assigned warehouses.
- **Live updates:** Socket.IO emits `notification:new`, `stock:updated`, `shipment:status`, `shipment:location`, `agent:step`, `agent:finished` and `payment:updated`. It uses the same sign-in as the API.

### Warehouse and delivery features

- **Task list:** `GET /dashboard/tasks` returns what the signed-in user can do next, most urgent first, for every role.
- **Floor view:** `GET /warehouses/:id/floor` returns every bin with its zone, rack and shelf, how full it is and what it holds.
- **Picking route:** the picking list includes `route`, the bins to visit in walking order: up one rack and down the next.
- **Repeat-safe scans:** `POST /sales-orders/:id/pick-scan` accepts an `idempotencyKey`, so a phone that was offline can send a scan again without counting it twice.
- **Driver location:** `POST /shipments/:id/location` stores only the latest position of the assigned driver during an active delivery. It is removed when the delivery ends.
- **Forecast:** `GET /forecasts` predicts the next 30 days per product and warehouse from weekly sales. It chooses between an average, a trend and last year's season by testing them on past weeks, and accounts for Ramadan and supplier lead time.
- **Activity log:** `GET /audit` (admin) lists every successful change with the user, record and time. Request bodies are not stored.
- **Bin space:** BIN rows from `GET /warehouses/:warehouseId/locations` include `usedQuantity` (good plus damaged stock) and `freeSpace` alongside `capacity`. `freeSpace` is `null` when a bin has no capacity limit.
- **Putaway suggestions:** `GET /grns/:id/putaway-suggestions` (warehouse manager or staff) returns per accepted, not-yet-put-away item the ranked active bins of the GRN warehouse: same product and batch, same product, empty bin, then any other bin with free space. Each suggestion includes `locationId`, `code`, `capacity`, `usedQuantity`, `freeSpace`, `priority`/`reason` and `suggestedQuantity`. When no single bin fits, the response suggests a split across bins and reports `requiresSplit`, `canFulfill` and `unallocatedQuantity`.
- **Delivery challan:** `GET /shipments/:id/challan` returns the delivery challan as a PDF (`Content-Disposition: attachment`) after dispatch. It lists challan/order numbers, date, warehouse, customer and delivery address, driver and vehicle, items with batch and quantity, and signature lines, without prices. Access follows shipment visibility (admin, warehouse manager/staff, sales officer, assigned driver, owning customer). Before dispatch it returns `409`.
- **Report charts:** `GET /reports/movements` returns quantity in and out per day; `/reports/purchases` and `/reports/sales` return value per day; `/reports/suppliers` returns on-time and late delivery counts per supplier as a bar chart.

## Project structure

```text
prisma/schema/       One file per model (AI tables in ai.prisma)
prisma/migrations/   SQL migrations
src/app.ts           Express app and route mounting
src/server.ts        Startup: database, Redis, sockets, cron
src/app/ai/          Model client, tool loop, supplier scoring
src/app/module/      One folder per feature: route, controller, service, validation
src/app/lib/         Prisma, Redis, sockets, cron, mail, Stripe, PDF, Excel
src/app/middleware/  Auth, validation, rate limiting, errors
src/scripts/         Seeds, AI evaluations, model check
tests/               Unit tests
```

After changing the schema, run `npx prisma migrate dev`. The generated client in `src/generated/prisma` is committed, so include it in the change.

## Deployment notes

1. Set strong JWT secrets and a new `ADMIN_PASSWORD` before running `seed:admin`. Never run `seed:demo` in production.
2. Set `NODE_ENV=production` and `FRONTEND_URL`, configure SMTP, and serve the API over HTTPS. Production sign-in cookies are HTTPS-only.
3. Run `npm ci --include=dev` (the build tools are dev dependencies), `npx prisma migrate deploy`, `npm run build` and `npm start`.
4. Scheduled jobs run inside the server process. With several copies, a Redis lock lets only one run each job.
5. Changes are only accepted from `FRONTEND_URL`, because sign-in cookies are sent across sites. Requests without browser headers, such as Stripe webhooks, are not affected.
6. Set `TRUST_PROXY` to the number of proxies in front of the API, or all visitors share one rate limit.
