# Suggested Technology Additions & Companion Stack Reference

**Document Purpose:** Curated roadmap of high-impact frontend, backend, data, UX, DevOps, and companion sidecar technologies designed to make this ERP platform **enterprise-heavy in capability**, **fast and easy to use/maintain**, and **100% compliant** with `docs/04-TECH-STACK.md`.

> **Non-Negotiable Core Rules (`docs/04-TECH-STACK.md` Sec. 2, 6, 16 & 52):**
> - The core platform uses **pure JavaScript** across backend, frontend, and shared packages (**TypeScript is excluded**).
> - Styling uses **custom CSS, CSS Modules, and CSS design tokens** (**Tailwind CSS is prohibited**).
> - The authoritative core backend remains **Node.js + Fastify + PostgreSQL** (`pg` with `FORCE ROW LEVEL SECURITY` and `NUMERIC(20, 4)` / `decimal.js` precision).
> - Add packages **incrementally when the matching phase starts** (`docs/04-TECH-STACK.md` Sec. 50 & 52), verifying permissive open-source licenses and zero high/critical vulnerabilities (`npm run audit:deps`).

---

## 1. Established Core Stack (Active Through Phase 31)

| Layer | Technology | Role in Platform |
|---|---|---|
| **Workspace** | `npm` Workspaces | Modular monolith (`shared`, `server`, `client`) |
| **Frontend** | Next.js (`^16.4.6`), React (`^19.0.0`), CSS Modules | SSR/static App Router UI (**36 routes**) with `tokens.css` theming |
| **Backend** | Node.js (`>=20`), Fastify (`^5.2.2`), `@fastify/*` | Modular domain APIs, rate limiting, CORS, Helmet, Cookies (`22` registered modules/plugins) |
| **Shared & Validation** | Zod (`^4.6.7`), `decimal.js` (`^10.5.0`) | Cross-boundary DTO contracts & exact monetary math |
| **Security & Auth** | `argon2`, `jsonwebtoken`, TOTP MFA | Sessions, RBAC/ABAC/SoD, CSRF & secret redaction |
| **Database** | PostgreSQL (`pg` `^8.14.1`) | Sequential SQL migrations (`0001`–`0025`), `FORCE RLS`, Outbox & Idempotency |
| **Quality & Testing** | Vitest (`^5.1.2`), ESLint (`^9.22.0`), Prettier (`^3.5.3`) | Unit/API/live-PG integration tests (**58 files / 156 tests**), policy gate, migration precision checks, **32** phase suites & CI |

---

## 2. Recommended Backend Packages (`@platform/server`)

### Phase 18 — Notification Engine, Email & Real-Time Inbox
- **`nodemailer`** — Standard MIT-licensed SMTP/email transport adapter for approval reminders, password resets, security alerts, and invoice dispatches.
- **`mjml`** *(or structured HTML templates + CSS inlining)* — Renders rock-solid responsive HTML emails compatible across Gmail, Outlook, and mobile mail apps.
- **`@fastify/websocket`** *(or built-in HTTP **Server-Sent Events**)* — Real-time unread notification badge counts, live workflow status changes, and background job progress.
- **`web-push`** *(optional when browser push channel is enabled)* — VAPID-signed browser push notifications.
- **Local Dev Email Catcher:** **Mailpit** container (`docker-compose`) so emails are inspected locally in milliseconds with zero paid SMTP keys.

### Phase 19 — Background Jobs, Scheduling & Queues
- **`ioredis` + `bullmq`** *(recommended in `docs/04-TECH-STACK.md` Sec. 21–22)* — Reliable Redis-backed job queues supporting retries with exponential backoff, delayed SLA escalation timers, cron jobs, concurrency controls, and dead-letter queues.

### Production File Storage & Media (Phase 14 S3 Adapter)
- **`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`** — Pluggable adapter behind the Document Storage abstraction connecting transparently to **MinIO** (self-hosted), AWS S3, or Cloudflare R2.

### Invoicing, Reporting PDFs, Bulk Imports & Warehouse Labels
- **Playwright HTML-to-PDF** *(plus lightweight **`pdfkit`** for streaming tabular PDFs)* — Pixel-accurate multi-page invoices, purchase orders, financial statements, payslips, and RTL/multi-language templates straight from HTML + `tokens.css`.
- **`exceljs`** — Memory-safe Excel (`.xlsx`) generation and parsing for Chart of Accounts, Inventory counts, Master Data bulk imports, and Payroll registers.
- **`csv-parse` + `csv-stringify`** — High-speed streaming CSV import/export pipelines cleanly paired with `sanitizeCsvCell` CSV-injection escaping.
- **`qrcode` + `bwip-js`** — QR codes (ZATCA/e-invoicing, TOTP MFA, verification links) and 1D/2D barcodes (Code128, EAN-13, UPC) for POS & warehouse bin labels.

### Security, Sanitization, SSO & Integrations (Phase 71+)
- **`isomorphic-dompurify`** — Strict server/client HTML sanitization whenever rich notes, email templates, or knowledge-base content is saved or rendered (`docs/15-OFFLINE-SYNC.md` Sec. 58 XSS safety).
- **`openid-client`** — Enterprise OIDC / SSO integration for corporate identity providers (Okta, Microsoft Entra ID, Google Workspace) when Phase 71+ SSO is added.

### Interactive API Portal & Distributed Observability
- **`@fastify/swagger` + `@scalar/fastify-api-reference`** *(or **`@fastify/swagger-ui`**)* — Interactive API docs portal served directly from our OpenAPI 3.1 contract (`server/src/api/documentation/openapi.js`).
- **`@opentelemetry/sdk-node` + `@opentelemetry/auto-instrumentations-node`** — Distributed tracing aligned with our request/correlation IDs (`Prometheus` / `Grafana` / `Loki` readiness).

---

## 3. Recommended Frontend & UX Power Packages (`@platform/client` & Workspace)

All frontend additions work seamlessly with **plain JavaScript**, **CSS Modules**, and **`tokens.css`** (zero TypeScript or Tailwind required):

### Visual Design, Icons & Headless Accessible UI (`docs/04-TECH-STACK.md` Sec. 8–9)
- **`lucide-react`** — Crisp, consistent MIT SVG icon set (`docs/04-TECH-STACK.md` Sec. 9).
- **`@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-popover`, `@radix-ui/react-tooltip`** — Unstyled WAI-ARIA headless keyboard/focus-managed primitives styled cleanly with our CSS design tokens.

### Enterprise Workflow Designer, Drag-and-Drop & Command Palette
- **`@xyflow/react`** *(React Flow)* — Visual drag-and-drop workflow designer, approval step mapper, and interactive Organization / Subsidiary tree explorer (Phase 17+).
- **`@dnd-kit/core` + `@dnd-kit/sortable`** — Smooth accessible drag-and-drop for Custom Form Section/Field ordering (Phase 16 UI enhancement), Project/Helpdesk Kanban boards, and configurable Dashboard cards.
- **`cmdk`** — Unstyled fast command palette upgrading **Phase 20** (`Ctrl+K` / universal jump search across records, modules, and quick actions).

### High-Scale Data Fetching, Tables, Forms & Client State (`docs/04-TECH-STACK.md` Sec. 12–14)
- **`@tanstack/react-query`** — Request deduplication, background revalidation, cache invalidation, and optimistic UI updates.
- **`zustand`** *(for scoped UI-only workspace state)* — Multi-tab open drafts, POS cart session state, and split-pane preferences cleanly separated from server/RBAC state.
- **`@tanstack/react-table` + `@tanstack/react-virtual`** — High-row-count financial ledgers, general journal entries, stock movements, and sortable/resizable/pinned columns without UI lag.
- **`react-hook-form` + `@hookform/resolvers`** — Fast multi-line ERP voucher, invoice, and purchase order forms validated seamlessly via our existing `@platform/shared` **Zod** schemas.

### Rich Authoring, Localization, Timezones & Analytics Charts
- **`@tiptap/react` + `@tiptap/starter-kit`** — Clean extensible rich-text editor for notification templates, terms & conditions, contracts, and helpdesk/project notes.
- **`date-fns` + `@date-fns/tz`** *(or **`luxon`**)* — Accurate fiscal calendar math, multi-timezone audit timestamps, and SLA deadline countdowns.
- **`next-intl`** *(or **`i18next` + `react-i18next`**)* — Multi-language localization and locale-aware number/currency formatting across organizations (`docs/00-MASTER-INSTRUCTIONS.md` Sec. 2).
- **`echarts`** *(or **`recharts`**)* — Cashflow charts, AP/AR aging, sales/inventory funnels, and executive Command Center dashboards (`docs/04-TECH-STACK.md` Sec. 30).

### Offline Mode, IndexedDB & PWA Readiness (Phases 73–74)
- **`idb`** — Clean, tiny Promise-based IndexedDB wrapper for offline POS baskets, warehouse cycle counts, and queued mutations.
- **`@serwist/next`** — Modern Next.js App Router service worker support for installable PWA shell and safe static asset caching.

### Testing, Accessibility & Seed Productivity
- **`@playwright/test`** — Full browser E2E testing across auth/MFA, org switching, approvals, accounting, and offline recovery.
- **`@axe-core/playwright`** — Automated WCAG accessibility compliance scans against rendered Next.js pages (`docs/11` Accessibility alignment).
- **`@testing-library/react` + `@testing-library/jest-dom`** — Fast component-level behavioral tests inside Vitest.
- **`@faker-js/faker`** — Realistic multi-organization sample data generators for stress testing and demos.

---

## 4. Recommended Companion Sidecar Languages (Optional Future Extensions)

Keep the **authoritative ERP core 100% Node.js + PostgreSQL**, and add standalone HTTP/queue sidecars only when a specialized workload gains clear measurable value:

| Companion Language | Best ERP Workloads | Integration Pattern | When to Consider |
|---|---|---|---|
| **Go (Golang)** | High-throughput webhook relay, large file/PDF proxy, POS edge-sync gateway, custom telemetry exporters | Stateless Docker container talking to Fastify REST/Redis queues | High-volume multi-tenant concurrency or heavy network I/O |
| **Python (`FastAPI`)** | Document OCR (`Tesseract`/`PaddleOCR`), invoice line-item extraction, demand/cashflow forecasting, expense anomaly detection (`pandas`/`scikit-learn`) | Isolated AI sidecar behind our **AI Gateway** (`docs/18-AI-AUTOMATION.md`) | **Phase 75–76** AI/OCR & predictive intelligence (optional, non-blocking) |
| **Rust** | Extreme CPU-bound cryptography, custom high-speed indexing, or native binary codecs | Small helper/sidecar only when profiling reveals a real CPU ceiling | Only if empirical benchmarks prove Node.js/Go insufficient |

---

## 5. Planned Search, Infrastructure & DevOps Ecosystem

Per `docs/04-TECH-STACK.md` Sec. 42–48 and Sec. 51:
- **Search Progression (Phase 20+):** Start with zero-extra-infra **PostgreSQL Full-Text Search (`tsvector`) + `pg_trgm` GIN indexes** for instant cross-entity search; add **Meilisearch** or **Typesense** sidecar if catalog/document volume crosses hundreds of thousands of records per tenant.
- **Containers & Local DX:** **Docker + Docker Compose** bundling `PostgreSQL 16`, `Redis`, `MinIO` (S3), and `Mailpit` (SMTP UI) so any developer runs the complete enterprise environment with one command.
- **Reverse Proxy / TLS Termination:** **Nginx**, **Caddy**, or **Traefik**.
- **Observability & Error Tracking:** **OpenTelemetry** + **Prometheus** + **Grafana** + **Loki** + self-hosted **Sentry** (with strict secret/PII redaction).
- **Future Mobile Client (Phase 77+):** **React Native** reusing our `/api/v1` REST APIs and `@platform/shared` contracts.

---

## 6. Excluded Technologies & Why Selective Mixing Is Avoided

| Excluded Tech | Spec & Policy Status | Engineering Rationale (Why Not Added Even Selectively) |
|---|---|---|
| **Bootstrap** | Rejected architecturally | Global CSS resets and classes (`.btn`, `.card`, `.table`, `.form-control`) collide with CSS Modules and our 10 dynamic themes (`tokens.css`), creating specificity wars without adding missing components. |
| **Tailwind CSS** | Prohibited (`docs/04-TECH-STACK.md` Sec. 6, `03-coding-standards.md` Sec. 4, `policy:check`) | Mixing inline utility strings with CSS Modules fragments styling governance and duplicates token-backed layout utilities already provided in `workspace.module.css`. |
| **TypeScript** | Excluded (`docs/04-TECH-STACK.md` Sec. 2, `03-coding-standards.md` Sec. 3, `policy:check`) | Partial `.ts`/`.tsx` adoption creates CJS/ESM boundary friction and extra build overhead without improving runtime validation; shared **Zod** schemas, **JSDoc** contracts, SQL constraints, and tests enforce stronger end-to-end safety. |

---

## 7. Pre-Adoption Gate (Checklist Before Installing Any Package)

1. Confirm the active Phase actually requires the capability (prevent premature bloat).
2. Verify permissive open-source licensing (`MIT`, `Apache-2.0`, `BSD`, `ISC`) compatible with commercial ERP distribution (`docs/04-TECH-STACK.md` Sec. 49).
3. Confirm zero TypeScript compilation requirement for consumers and zero Tailwind CSS dependency.
4. Run `npm run verify:full` and `npm run audit:deps` (`0` high/critical vulnerabilities) cleanly immediately after installation.

---

## 8. Priority Engineering Additions & Gap Remediation (Audited at Phase 31)

While core domain modules through **Phase 31 (Accounts Payable)** are thoroughly tested at the unit, API, and PostgreSQL RLS layers, inspecting the live codebase reveals **8 concrete non-feature gaps** we should add so the platform is turnkey for demos, browser QA, multi-instance scaling, and production operations:

### 8.1 Repeatable Demo & Sandbox Seeder (`scripts/database/seed.js`)
- **Current Gap:** `scripts/database/bootstrap.js` and `scripts/database/migrate.js` only create empty databases (`erp_platform_dev`, `erp_platform_test`). Running `npm run dev` immediately after setup yields empty tables and zero login users.
- **Recommended Addition:** Add an idempotent CLI script (`npm run db:seed`) using `@faker-js/faker` (or deterministic fixture builders) that provisions:
  - Demo organization (`UDS7 Demo Corp`), companies, branches, departments, warehouses/bins, and payment terms.
  - Seeded roles and demo accounts (Owner, Finance Checker, AP/AR Maker, Buyer, Sales Rep, POS Cashier) with documented dev credentials.
  - Default Chart of Accounts (`1000` Cash, `1200` AR, `1400` Inventory, `2000` AP, `4000` Revenue, `5000` COGS/Expense) and pre-wired Accounting, AR, and AP control settings.
  - Sample catalog products, UOM conversions, customers, suppliers, PO -> GRN -> AP Bill chains, SO -> AR Invoice chains, and an active POS shift.

### 8.2 Containerization & One-Command Stack (`Dockerfile` + `docker-compose.yml`)
- **Current Gap:** The root workspace currently assumes local Node `>=20` and a pre-installed local PostgreSQL service; no `Dockerfile`, `docker-compose.yml`, or `.dockerignore` exists.
- **Recommended Addition:**
  - Multi-stage `Dockerfile.server` (Fastify API, SQL migrator, and worker entrypoint) and `Dockerfile.client` (Next.js standalone build).
  - `docker-compose.yml` orchestrating **PostgreSQL**, **Redis**, **Mailpit** (dev SMTP UI), **MinIO** (dev S3 storage), `server`, `worker`, and `client` on a private bridge network with healthchecks and persistent volumes.

### 8.3 Standalone Background Worker (`server/src/worker.js`) & Redis Store Adapters
- **Current Gap:**
  - `server/src/server.js` only boots the HTTP server, and `scripts/dev/start-dev.js` only launches `server` and `client`. Transactional outbox records (`TenantOutboxRunner`) and Phase 19 background jobs/schedules live in PostgreSQL without a dedicated always-on worker entrypoint.
  - `server/src/app.js` currently holds `TenantCache`, `@fastify/rate-limit` counters, and `OperationalTelemetryTracker` in single-process memory, which breaks horizontal scaling beyond one Node.js instance.
- **Recommended Addition:**
  - Create `server/src/worker.js` (and `npm run dev:worker` / `start:worker`) to claim and execute queued Phase 19 jobs, cron schedules, transactional outbox dispatches, and async search re-indexing safely outside HTTP request workers.
  - Wire optional `ioredis` adapters into `TenantCache`, `@fastify/rate-limit`, and `BullMQ` so multi-instance deployments share permissions caches, rate limits, and distributed job locks.

### 8.4 Browser End-to-End Tests (`@playwright/test`) & Cross-Module Chain Tests
- **Current Gap:** `tests/` has strong server unit, Fastify `.inject()`, and live PostgreSQL integration suites (`156/156` tests passing), plus Next.js production builds (`next build`), **but zero real browser E2E tests** and no single continuous cross-module financial chain test across Purchasing, Sales, Inventory, AR, AP, and GL.
- **Recommended Addition:**
  - **Playwright Browser Suite (`tests/e2e/`):** Critical user journeys in real Chromium (Login/MFA -> Organization Switch -> POS Checkout -> Purchasing PO/GRN -> `/payables` Approve & Pay -> `/receivables` Invoice & Receipt -> `/accounting` Trial Balance), plus `@axe-core/playwright` accessibility checks.
  - **Continuous P2P & O2C Reconciliation Integration Suite:** Automated end-to-end verification proving:
    - *Procure-to-Pay:* `PO -> GRN -> Inventory Valuation -> AP Bill (3-Way Match + WHT) -> AP Payment -> GL Trial Balance (0.0000 variance)`.
    - *Order-to-Cash:* `Quotation -> Sales Order -> Fulfillment -> Inventory Deduction -> AR Invoice -> Receipt -> GL Trial Balance (0.0000 variance)`.

### 8.5 Real Business Document Output (PDFs, Object Storage, Live SMTP & Webhooks)
- **Current Gap:** Operational modules currently output structured JSON and HTML tables (plus audit CSV), attachments save to local disk (`storage/`), and external delivery adapters are still stubs/in-process hooks.
- **Recommended Addition:**
  - **Printable PDF Generation:** Branded PDF templates (via `pdfkit` and/or Playwright HTML-to-PDF) for **Customer Invoices, Supplier Bills, Purchase Orders, Goods Receipts, Payment Vouchers, Customer/Supplier Statements, and 80mm POS Thermal Receipts**.
  - **S3 / MinIO Object Storage Adapter:** Connect Phase 14's `storageProvider` abstraction to `@aws-sdk/client-s3` + presigned URLs so uploaded files persist outside ephemeral container filesystems.
  - **Live SMTP & Signed Webhook Delivery:** Wire `nodemailer` + Mailpit/SMTP and HMAC-SHA256 signed webhook dispatchers into Phase 18 Notifications and transactional document delivery (e.g., emailing invoices/POs).

### 8.6 Interactive API Portal, Metrics Export, Strict CSP & Backup Drills
- **Current Gap:**
  - `server/src/api/documentation/openapi.js` generates OpenAPI 3.1 JSON (`GET /api/v1/contracts/openapi`), yet there is no interactive Swagger UI / Scalar UI route.
  - `server/src/app.js` registers `@fastify/helmet` with `{ contentSecurityPolicy: false }`.
  - `server/src/observability/telemetry.js` tracks in-memory metrics rather than exporting Prometheus/OpenTelemetry series, and there are no automated `pg_dump`/restore or load-test scripts yet.
- **Recommended Addition:**
  - Mount `@scalar/fastify-api-reference` (or Swagger UI) at `/api/v1/docs` gated to non-production or authenticated admins.
  - Enable strict `Content-Security-Policy` headers in both `@fastify/helmet` and Next.js (`client/next.config.mjs`).
  - Expose an internal/authenticated **Prometheus `/metrics`** endpoint + OpenTelemetry instrumentation tracking HTTP latency histograms, PG pool wait counts, outbox backlog depth, and failed job rates.
  - Add backup/restore verification scripts (`scripts/database/backup-verify.js`) and `autocannon` / `k6` concurrency benchmarks for POS checkout, inventory allocation, and GL posting.

### 8.7 Architectural Clarification: Why Fastify Remains Preferred Over NestJS
- Although `docs/04-TECH-STACK.md` Sec. 16 lists Fastify, Express, and NestJS as candidate Node.js frameworks, **`ADR-003` explicitly selects Fastify and should not be reversed**:
  - **Strict JS-only compatibility:** NestJS depends heavily on TypeScript decorators (`@Module`, `@Injectable`, `@Controller`) and `reflect-metadata`; running NestJS in pure JS forces verbose `@Dependencies()` boilerplate while fighting the framework's design.
  - **Zero rewrite upside:** The existing Fastify modular monolith already enforces clean domain encapsulation (`server/src/modules/<slug>/index.js`), Zod DTO contracts, Pino structured telemetry, `app.inject()` tests, and clear separation between `api/`, `application/`, `domain/`, and `infrastructure/`. Converting 22+ modules to NestJS would add heavy churn without changing database guarantees or user functionality.
  - **Python boundary stays clear:** Keep transactional ERP workflows (GL, AR, AP, Banking, Inventory, Purchasing, Sales) 100% in **Node.js + PostgreSQL** so multi-table ACID transactions, `FORCE RLS`, and `@platform/shared` Zod/Decimal logic remain unified; only attach **Python (`FastAPI`)** as an asynchronous sidecar later for specialized ML forecasting, OCR invoice scanning, or anomaly scoring (Phases 75–76).

### 8.8 Multi-Tenant Hosted Storefronts & Custom Domains (Phase 54 Extension)
- **Current Gap:** Phase 54 (`docs/PHASES.md`, `docs/modules/23-MODULES-SPECIFICATION.md` Module 39) focuses on product/inventory/order sync with external commerce channels, without yet specifying a hosted public storefront engine per tenant organization.
- **Recommended Addition:** Allow each organization to host its public web storefront directly on the configured platform domain *(illustrative examples below use `www.uds7enterpriseerp.com` as the sample platform domain and `alicosmetics` as a sample tenant)* via:
  - **Subdomain routing:** e.g., `alicosmetics.uds7enterpriseerp.com` (`<tenant-slug>.<platform-domain>`, wildcard DNS resolved in Next.js hostname routing/proxy and rewritten internally to `/store/[slug]/*`).
  - **Path fallback:** e.g., `www.uds7enterpriseerp.com/store/alicosmetics` (`<platform-domain>/store/<tenant-slug>`) for instant onboarding without wildcard DNS.
  - **Custom branded domains:** e.g., `shop.alicosmetics.com` CNAME-verified (`DNS TXT` ownership check) pointing to the platform host with automated TLS via **Caddy**, **Traefik**, or **Cloudflare for SaaS**.
- **Security & ERP Integration Rules:**
  - **Strict public/internal API isolation:** Expose dedicated public storefront endpoints (`/api/v1/public/store/:slug/*`) returning only `published_online = true` products, public retail prices, and masked availability — never exposing `cost_price`, margins, supplier data, or internal ERP RBAC sessions (`erp_app_runtime`).
  - **Single-transaction ERP posting:** Online checkout atomically invokes Sales Order (`Phase 25`), Inventory Reservation (`Phase 21`), AR Invoice/Receipt (`Phase 30`), and GL (`Phase 29`) inside one ACID PostgreSQL transaction so online orders and POS branches share live stock without overselling.
  - **Dynamic white-label theming:** Reuse `tokens.css` CSS variables per tenant (`logo_url`, banner assets, brand palette, typography) stored in a `FORCE RLS` storefront configuration table.

---

## 9. Suggested Execution Sequence

To balance feature completion with real-world usability, execute additions in this sequence:
1. **Complete Phase 32 (Cash, Banking, and Payment Instruments):** Closes the core Order-to-Cash + Procure-to-Pay + Cash/Bank reconciliation financial loop before adding infra layers.
2. **Immediate Readiness Sprint (Items 8.1 -> 8.4):** Add `scripts/database/seed.js` -> `docker-compose.yml` -> Playwright E2E smoke suite + continuous P2P/O2C cross-module financial test.
3. **Production Output & Infrastructure Sprint (Items 8.5 -> 8.6):** Add PDF document templates -> `server/src/worker.js` + Redis adapters -> S3/MinIO + SMTP -> `/api/v1/docs`, Prometheus `/metrics`, strict CSP, and backup/load drills.
4. **Commerce & Storefront Expansion (Phase 54 + Item 8.8):** Layer wildcard subdomains (`<tenant-slug>.<platform-domain>`, e.g., `alicosmetics.uds7enterpriseerp.com`), verified CNAME custom domains, and isolated public storefront checkout cleanly atop Sales, Inventory, AR, and GL.
