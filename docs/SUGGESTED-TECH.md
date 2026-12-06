# Suggested Technology Additions & Companion Stack Reference

**Document Purpose:** Curated roadmap of high-impact frontend, backend, data, UX, DevOps, and companion sidecar technologies designed to make this ERP platform **enterprise-heavy in capability**, **fast and easy to use/maintain**, and **100% compliant** with `docs/04-TECH-STACK.md`.

> **Non-Negotiable Core Rules (`docs/04-TECH-STACK.md` Sec. 2, 6, 16 & 52):**
> - The core platform uses **pure JavaScript** across backend, frontend, and shared packages (**TypeScript is excluded**).
> - Styling uses **custom CSS, CSS Modules, and CSS design tokens** (**Tailwind CSS is prohibited**).
> - The authoritative core backend remains **Node.js + Fastify + PostgreSQL** (`pg` with `FORCE ROW LEVEL SECURITY` and `NUMERIC(20, 4)` / `decimal.js` precision).
> - Add packages **incrementally when the matching phase starts** (`docs/04-TECH-STACK.md` Sec. 50 & 52), verifying permissive open-source licenses and zero high/critical vulnerabilities (`npm run audit:deps`).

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
