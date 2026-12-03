# ADR-012: Document Storage Isolation, Security Pipeline, Versioning & Business Linking

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 14, `docs/09-AUTH-SECURITY.md` Sec 53–55 & 85, `docs/13-DATA-MODEL.md` Sec 78–80, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 40, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` Sec 34 & `File and Media Architecture`, `ADR-008`)
* **Date:** December 2026
* **Phase:** Phase 14 — Document and File Management Foundation

## Context
Enterprise ERP records (products, suppliers, customers, invoices, contracts, assets, projects, employees) require structured document management with folder organization, multi-version history, security controls, retention policies, and direct previews/downloads. Storing raw binaries in PostgreSQL `BYTEA`, serving files statically from `client/public/`, trusting client-supplied MIME types, or returning predictable/unauthenticated storage URLs would expose tenants to cross-tenant leakage, stored XSS, malware delivery, and database bloat.

## Options Considered
* **Option A: Metadata-in-PostgreSQL (`0008` + `FORCE ROW LEVEL SECURITY`) + Private Isolated `StorageProvider` (`server/src/modules/documents/`)** enforcing MIME/extension/magic-byte verification, malware-scan state tracking, opaque randomized object keys, authenticated/HMAC-signed downloads, version immutability, and polymorphic `document_links`.
* **Option B: Storing file bytes inside PostgreSQL `BYTEA` or exposing static files from `client/public/`.** Rejected explicitly by `ADR-008`, `docs/13-DATA-MODEL.md` Sec 79, and `docs/09-AUTH-SECURITY.md` Sec 53–54.

## Decision
**Adopt Option A:**
1. **Strict Binary vs. Metadata Separation (`ADR-008`, `docs/13` Sec 79):**
   * PostgreSQL stores document metadata (`documents`), immutable version snapshots (`document_versions`), folder hierarchies (`document_folders`), and polymorphic entity associations (`document_links`) under `FORCE ROW LEVEL SECURITY`.
   * Raw bytes reside strictly outside the database and outside web-accessible public folders using `StorageProvider` (`LocalDiskStorageProvider` wrapping `TenantStorageAdapter` under `orgs/{organizationId}/documents/...`, with a clean pluggable `S3StorageProvider` abstraction).
   * Generated `storage_key` identifiers are opaque UUID-based paths (`documents/<uuid>/v<N>_<uuid>.<ext>`) and are never serialized to clients or used directly in URLs.
2. **Untrusted Upload Validation & Malware Scan Pipeline (`docs/09` Sec 53, 55):**
   * Every uploaded payload is validated for sanitized basename (stripping path segments, control bytes, and traversal characters), strict allowlisted extension/MIME pairings, binary magic-byte header verification (rejecting spoofed executables/scripts or mismatched headers), and configurable `MAX_DOCUMENT_BYTES` enforcement.
   * Each version records SHA-256 integrity checksums and runs through a pluggable malware-scan integration hook (`PENDING` -> `CLEAN` | `QUARANTINED`). Any object marked `QUARANTINED` or not `CLEAN` is permanently blocked from download or preview (`403` / `422`).
3. **Never Public by Default & Anti-Guessed-URL Controls (`docs/09` Sec 53–54, 85):**
   * Direct authenticated downloads require active authenticated session + tenant context, `documents.file.download` permission, ABAC `companyId`/`branchId` scope validation, non-archived status, and safe response headers (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`).
   * Optional short-lived HMAC-SHA256 signed download tokens (`POST /documents/:documentId/signed-url`, max TTL <= 300s) bind `organizationId`, `documentId`, `versionNumber`, `userId`, and `exp` and still re-verify live document status and tenant existence on execution. Cross-tenant or guessed document IDs fail closed (`404` / `403`).
4. **Versioning, Retention, Archival & Polymorphic Record Attachments (`docs/modules/23` Sec 40, Master PRD Sec 34):**
   * Uploading a replacement version creates a new immutable `document_versions` row (`version_number`, `checksum_sha256`, `byte_size`, `storage_key`, `uploaded_by`) and increments `documents.current_version` under optimistic locking (`If-Match` / `version`).
   * Soft archiving (`ACTIVE` -> `ARCHIVED`), restore (`ARCHIVED` -> `ACTIVE`), retention dates (`retention_days`, `retention_until`), and `document_links` bind safely to existing Phase 13 business entities (`PRODUCT`, `CUSTOMER`, `SUPPLIER`) and platform entities (`ORGANIZATION`, `COMPANY`, `BRANCH`, plus forward-compatible `INVOICE`, `CONTRACT`, `PROJECT`, `ASSET`, `TICKET`, `EMPLOYEE`).
   * Metadata changes, uploads, downloads, signed-URL grants, linking/unlinking, archival/restores, and retention updates emit `recordAuditEvent` entries and `TenantOutboxRunner` domain events (`document.*`).

## Consequences
* Binaries remain strictly isolated by organization in non-public storage with deterministic path-traversal and MIME-spoofing protection.
* Future verticals (Invoices, HR, Procurement, Contracts, Assets) attach files via one reusable `<RecordAttachmentsPanel>` component and the `server/src/modules/documents` public facade without duplicating upload logic or security checks.
