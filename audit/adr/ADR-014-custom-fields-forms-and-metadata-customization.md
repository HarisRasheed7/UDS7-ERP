# ADR-014: Custom Fields, Metadata-Driven Forms, Safe Formula Sandboxing & Schema Evolution

* **Status:** Approved by Specification (`docs/PHASES.md` Phase 16, `docs/11-CUSTOMIZATION-ENGINE.md` Sec 27–38, 48–50 & 102, `docs/13-DATA-MODEL.md` Sec 141, `docs/modules/23-MODULES-SPECIFICATION.md` Sec 49, `docs/26-USER-ROLES-PERMISSIONS-SPECIFICATION.md`, `docs/PRD/Master_ERP_Web_Platform_PRD_100plus_pages.md` Sec 50)
* **Date:** December 2026
* **Phase:** Phase 16 — Custom Fields, Forms, and Metadata-Driven Customization

## Context
Organizations across different industries require entity-specific data fields, validation rules, structured form layouts, and derived display formulas across shared ERP entities (`PRODUCT`, `CUSTOMER`, `SUPPLIER`, `DOCUMENT`, and future transaction modules) without altering SQL schemas per tenant or risking unsafe code execution, authorization bypasses, or broken historical data when field definitions evolve.

## Options Considered
* **Option A: Governed Metadata Engine + Normalized `custom_field_values` (`server/src/modules/customization/`)** backed by PostgreSQL migration `0010` with `FORCE ROW LEVEL SECURITY`, non-destructive lifecycle management, permission-filtered serialization/search/export, and an AST-based sandboxed formula evaluator.
* **Option B: Dynamic DDL (`ALTER TABLE` per tenant) or JavaScript string evaluation (`eval`/`vm`) for custom formulas.** Rejected cleanly by `docs/PHASES.md` Phase 16 and `docs/11-CUSTOMIZATION-ENGINE.md` Sec 48–50 & 102 due to DDL contention, cross-tenant coupling, and RCE/XSS injection risks.

## Decision
**Adopt Option A:**
1. **Stable Field Definitions & Typed Validation (`docs/11` Sec 27–31):**
   * `custom_field_definitions` assigns an immutable `field_key` per `(organization_id, entity_type)` independent of localized display `label`, supporting typed values (`TEXT`, `LONG_TEXT`, `INTEGER`, `DECIMAL`, `BOOLEAN`, `DATE`, `DATETIME`, `CURRENCY`, `PERCENTAGE`, `EMAIL`, `PHONE`, `URL`, `SELECT`, `MULTI_SELECT`, `LOOKUP`, `FORMULA`).
   * Typed rules (`min`, `max`, `minLength`, `maxLength`, regex `pattern`, `decimalPlaces`, `options`, `lookupEntityType`), `is_required`, `is_searchable`, `is_exportable`, `default_value`, `visible_scopes`, and `editable_statuses` validate server-side on API writes, bulk operations, and record saves.
2. **Authorization & Field Visibility Isolation (`docs/11` Sec 33–34):**
   * Fields may declare `view_permission` and `edit_permission` plus scope restrictions (`companyId`/`branchId`). API reads, search queries, and CSV/JSON exports automatically strip values whose `view_permission` or scope the caller lacks; unauthorized writes fail closed (`403 Forbidden`).
3. **Zero-Code-Execution Formula Sandbox (`docs/PHASES.md` Phase 16, `docs/11` Sec 48):**
   * `FORMULA` fields parse into an AST tokenizer/evaluator permitting only safe numeric arithmetic (`+`, `-`, `*`, `/`, `%`, parentheses), literal numbers/strings, record/custom-field identifier lookups (blocking `__proto__`, `constructor`, `prototype`), and deterministic whitelisted helper functions (`ROUND`, `ABS`, `MIN`, `MAX`, `COALESCE`, `CONCAT`).
   * Strings containing script/code constructs (`<script`, `eval(`, `Function(`, template braces, assignment operators) are rejected on save (`422 BUSINESS_RULE_VIOLATION`), and formula fields are computed read-only on retrieval.
4. **Metadata-Driven Forms, Versioning & Non-Destructive Schema Evolution (`docs/11` Sec 35–38, 102):**
   * `custom_form_layouts` & `custom_form_versions` define sections, tabs, columns, progressive disclosure flags, and ordered fields (`Customer Form v1 -> v2`) cleanly preserving older saved values.
   * Field removal follows `ACTIVE -> DISABLED -> ARCHIVED` (preserving stored `custom_field_values` for historical reports/audits), while incompatible type changes when data already exists fail closed (`422`) rather than corrupting saved rows.
5. **Cross-Module Integration (`Products`, `Customers`, `Suppliers`, `Documents`):**
   * Public facade helpers in `server/src/modules/customization/index.js` allow Master Data and Documents services (plus future verticals) to validate/persist inline `customFields` and attach permission-filtered custom field maps cleanly, while reusable `<CustomFieldsSection>` renders inside existing forms and detail drawers.

## Consequences
* Tenants tailor forms, capture industry-specific data, search across custom values, and export authorized metadata safely without database DDL risk or injection vulnerabilities.
* Existing financial/inventory core fields remain protected against override or unauthorized tampering (`docs/11` Sec 49–50).
