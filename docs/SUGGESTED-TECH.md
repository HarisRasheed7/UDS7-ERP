# Suggested Technology Additions & Companion Stack Reference

**Document Purpose:** Curated reference of recommended packages, infrastructure tools, and optional companion sidecar languages tailored for upcoming ERP phases without violating the non-negotiable architectural principles in `docs/04-TECH-STACK.md`.

> **Non-Negotiable Core Rules (`docs/04-TECH-STACK.md` Sec. 2, 6, 16 & 52):**
> - The core platform uses **pure JavaScript** across backend, frontend, and shared packages (**TypeScript is excluded**).
> - Styling uses **custom CSS, CSS Modules, and CSS design tokens** (**Tailwind CSS is prohibited**).
> - The authoritative core backend remains **Node.js + Fastify + PostgreSQL** (`pg` with `FORCE ROW LEVEL SECURITY` and `NUMERIC(20, 4)` / `decimal.js` precision).
> - Add new dependencies **only when the corresponding phase arrives** (`docs/04-TECH-STACK.md` Sec. 50 & 52), verifying license compatibility, bundle size, maintenance health, and zero high/critical vulnerabilities (`npm run audit:deps`).

---

## 1. Established Core Stack (Active Through Phase 17)

| Layer | Technology | Role in Platform |
|---|---|---|
| **Workspace** | `npm` Workspaces | Modular monolith (`shared`, `server`, `client`) |
| **Frontend** | Next.js (`^16.4.6`), React (`^19.0.0`), CSS Modules | SSR/static App Router UI with `tokens.css` theming |
| **Backend** | Node.js (`>=20`), Fastify (`^5.2.2`), `@fastify/*` | Modular domain APIs, rate limiting, CORS, Helmet, Cookies |
| **Shared & Validation** | Zod (`^4.6.7`), `decimal.js` (`^10.5.0`) | Cross-boundary DTO contracts & exact monetary math |
| **Security & Auth** | `argon2`, `jsonwebtoken`, TOTP MFA | Sessions, RBAC/ABAC/SoD, CSRF & secret redaction |
| **Database** | PostgreSQL (`pg` `^8.14.1`) | Sequential SQL migrations (`0001`–`0011`), `FORCE RLS`, Outbox & Idempotency |
| **Quality & Testing** | Vitest (`^5.1.2`), ESLint (`^9.22.0`), Prettier (`^3.5.3`) | Unit/integration tests, policy gate, migration precision checks & CI |

---

## 2. Recommended Backend Packages (`@platform/server`)

Introduce incrementally as their corresponding roadmap phases are executed:

### Phase 18 — Notification Engine & Real-Time Inbox
- **`nodemailer`** — Open-source SMTP/email transport adapter for password resets, approval requests, overdue reminders, and invoice dispatches (paired with email template rendering and outbox deduplication).
- **`@fastify/websocket`** *(or built-in HTTP **Server-Sent Events**)* — Real-time unread notification badge updates and workflow inbox notifications without polling.
- **`web-push`** *(optional, only when browser push channel is enabled)* — VAPID-authenticated browser push alerts.

### Phase 19 — Background Jobs, Scheduling & Queues
- **`ioredis` + `bullmq`** *(aligned with `docs/04-TECH-STACK.md` Sec. 21–22)* — Reliable Redis-backed job queues supporting exponential backoff retries, delayed SLA/escalation timers, dead-letter inspection, cron jobs, and idempotent workers.

### Production File Storage & Media (Phase 14 S3 Adapter)
- **`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`** — Pluggable adapter behind the Document Storage abstraction connecting transparently to **MinIO** (self-hosted), AWS S3, or Cloudflare R2.

### Invoicing, Statements, Bulk Imports & Warehousing (Sales / Finance / Inventory)
- **`pdfkit`** *(or **Playwright HTML-to-PDF**)* — Branded printable invoices, purchase orders, payment receipts, payslips, and financial statements.
- **`exceljs`** — Memory-safe Excel (`.xlsx`) generation and parsing for Chart of Accounts, Stock Takes, Master Data imports, and Payroll runs.
- **`csv-parse` + `csv-stringify`** — Streaming large CSV import/export pipelines cleanly paired with `sanitizeCsvCell` formula-injection guards.
- **`qrcode`** *(or **`bwip-js`**)* — QR codes and 1D/2D barcodes for POS receipts, bin/warehouse labels, asset tags, and MFA authenticator setup.

### API Explorer, Monitoring & Telemetry
- **`@fastify/swagger` + `@fastify/swagger-ui`** *(or Scalar API reference)* — Interactive API docs portal served from our OpenAPI 3.1 contract (`server/src/api/documentation/openapi.js`).
- **`@opentelemetry/sdk-node` + `@opentelemetry/auto-instrumentations-node`** — Distributed trace context propagation aligned with our correlation IDs (`Prometheus` / `Grafana` / `Loki` readiness).

---

## 3. Recommended Frontend & E2E Testing Packages (`@platform/client` & Workspace)

- **Icons & Accessible Primitives (`docs/04-TECH-STACK.md` Sec. 8–9):**
  - **`lucide-react`** — Crisp, consistent MIT-licensed SVG icon system pairing cleanly with CSS Modules.
  - **`@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-popover`** — Unstyled WAI-ARIA headless keyboard-accessible primitives styled via our design tokens.
- **Enterprise State, Data Tables & Multi-Line Forms (`docs/04-TECH-STACK.md` Sec. 12–14 & 51):**
  - **`@tanstack/react-query`** — Client request caching, background revalidation, and optimistic mutations.
  - **`@tanstack/react-table`** — Column sorting, resizing, pinning, and virtualization for large accounting ledgers and inventory grids.
  - **`react-hook-form` + `@hookform/resolvers`** — High-performance dynamic invoice/journal forms integrated directly with `@platform/shared` Zod contracts.
- **BI Dashboards & Analytics Charts (`docs/04-TECH-STACK.md` Sec. 30 & 51):**
  - **`echarts`** *(or **`recharts`**)* — Cashflow trends, AP/AR aging, sales pipelines, and executive command-center visualizations.
- **Browser End-to-End Testing:**
  - **`@playwright/test`** — Cross-browser E2E automation covering auth/MFA, org switching, approval workflows, POS offline recovery, and financial scenarios.

---

## 4. Recommended Companion Sidecar Languages (Optional Future Extensions)

Keep the **authoritative ERP transaction core 100% Node.js + PostgreSQL**, and use separate lightweight HTTP/queue sidecars only when a specialized workload justifies another runtime:

| Companion Language | Best ERP Workloads | Integration Pattern | When to Consider |
|---|---|---|---|
| **Go (Golang)** | High-throughput webhook dispatcher, PDF/media streaming proxy, POS edge-sync relay, custom Prometheus telemetry exporters | Standalone stateless Docker container communicating via Fastify REST/queue | High-volume multi-tenant concurrency or heavy network I/O |
| **Python (`FastAPI`)** | Document OCR (`Tesseract`/`PaddleOCR`), invoice extraction, demand/cashflow forecasting, anomaly detection (`pandas`/`scikit-learn`) | Isolated AI sidecar behind our **AI Gateway** (`docs/18-AI-AUTOMATION.md`) | **Phase 75–76** AI/OCR & predictive analytics (always optional with non-AI fallback) |
| **Rust** | Ultra-fast heavy cryptographic signing, large-scale indexing, or CPU-bound rendering kernels | Native helper / small sidecar binary only if Node.js profiling shows a real CPU bottleneck | Only if empirical benchmarks prove Node.js/Go insufficient |

---

## 5. Planned Infrastructure, DevOps & Ecosystem Stack

Per `docs/04-TECH-STACK.md` Sec. 42–48 and Sec. 51:
- **Containers & Local Orchestration:** **Docker** + Docker Compose (`PostgreSQL`, `Redis`, `MinIO`, `client`, `server`).
- **Reverse Proxy / TLS Termination:** **Nginx**, **Caddy**, or **Traefik**.
- **Observability & Error Tracking:** **OpenTelemetry** + **Prometheus** + **Grafana** + **Loki** + self-hosted **Sentry** (with strict secret/PII redaction).
- **Future Mobile Client (Phase 77+):** **React Native** reusing our `/api/v1` REST APIs and `@platform/shared` contracts.

---

## 6. Pre-Adoption Gate (Checklist Before Installing Any Package)

1. Confirm the active Phase actually requires the capability (no speculative bloat).
2. Verify permissive open-source licensing (MIT, Apache-2.0, BSD, ISC) compatible with commercial distribution (`04-TECH-STACK.md` Sec. 49).
3. Ensure zero TypeScript-only build lock-in and zero Tailwind CSS dependency.
4. Run `npm run verify:full` and `npm run audit:deps` (`0` high/critical vulnerabilities) immediately after installation.
