# ADR-029: Phase 31 — Accounts Payable and Supplier Payments

- **Status:** Accepted
- **Date:** 2026-12-17
- **Authority:** `docs/PHASES.md` (Phase 31), `docs/modules/23-MODULES-SPECIFICATION.md` (Module 13 — Accounts Payable), `docs/features/25-FEATURE-SPECIFICATION.md` (Section 30), `ADR-027`, `ADR-028`

## Context

Phase 31 establishes the authoritative **Accounts Payable (AP) Subledger and Supplier Payments (`ap_*`)** integrated with Phase 13 Master Data (`suppliers`, `payment_terms`), Phase 23 Purchasing & Procurement (`purchase_orders`, `goods_receipts`, `purchase_ap_handoffs`), Phase 24 Supplier Management (`supplier_governance_profiles` with withholding tax and credit holds), and Phase 29 Accounting Core & General Ledger (`gl_*`). Supplier liability management requires duplicate invoice blocking, explicit 3-way matching (`PO + Goods Receipt + Supplier Bill`), withholding tax computation, Maker-Checker Segregation of Duties on bill/payment/debit-note approvals, payment holds, idempotent payment execution, and provable reconciliation between AP subledger liabilities and the GL AP Control account.

## Decisions

1. **AP Control Accounts & Matching Policy (`ap_control_settings`):**
   - Organizations configure authoritative GL accounts (`payables_control_account_id`, `expense_or_grni_account_id`, `tax_receivable_account_id`, `cash_clearing_account_id`, `withholding_tax_payable_account_id`, `debit_memo_account_id`, `price_variance_account_id`), `three_way_match_tolerance_pct`, `enforce_three_way_match`, `auto_post_gl`, and `aging_bucket_days`.
   - Subledger automated handoffs (`AUTOMATED_HANDOFF`) post cleanly to active GL control accounts (`is_control_account = true`), while manual direct GL postings to control accounts remain blocked when `allow_direct_posting = false`.
2. **Duplicate Supplier Invoice Prevention & 3-Way Matching (`ap_bills`, `ap_bill_lines`):**
   - Duplicate supplier invoice numbers per supplier are blocked by both partial unique index `idx_ap_bills_org_supp_inv_norm` (`WHERE status <> 'VOIDED'`) and explicit application-layer checks (`409 CONFLICT`).
   - Bills converted from Phase 23 `purchase_ap_handoffs` (`POST /api/v1/ap/bills/from-handoff`) or linked to `purchase_order_id` + `goods_receipt_id` execute deterministic 3-way match validation against accepted receipt values within `three_way_match_tolerance_pct`, blocking posting on `VARIANCE_HOLD` unless explicitly approved (`finance.ap.bill_approve`).
   - Withholding tax (WHT) computes `withholding_tax_amount` and `net_payable_amount = total_amount - withholding_tax_amount`, posting `CR AP Control` for `net_payable_amount` and `CR Withholding Tax Payable` for `withholding_tax_amount`.
   - Posted bill principal amounts, dates, supplier, and `supplier_invoice_number` are protected by PostgreSQL immutability trigger `app.enforce_ap_posted_bill_immutability()`.
3. **Segregation of Duties, Payment Holds, Schedules & Idempotency (`ap_payments`, `ap_payment_schedules`, `ap_payment_allocations`):**
   - Bill approval (`SOD_AP_BILL_MAKER_CHECKER`), payment approval (`SOD_AP_PAYMENT_MAKER_CHECKER`), and debit-note approval (`SOD_AP_DEBIT_MAKER_CHECKER`) prohibit creators from self-approving their own records.
   - Payment holds on bills (`payment_hold = true`) or supplier governance holds (`credit_hold = true`) block payment allocation and disbursement at the server boundary.
   - Supplier payments enforce `Idempotency-Key` deduplication (`ap_payments.idempotency_key` and `ap_idempotency_records`) so network retries never disburse cash or reduce payables twice.
   - Reversals unapply active allocations, restore bill `balance_due` and `status`, and issue opposing GL journal reversals atomically.
4. **Supplier Debit Notes, Aging, Statements & Subledger-to-GL Reconciliation:**
   - Debit notes (`ap_debit_notes`) support purchase return handoffs (`DEBIT_RETURN_MEMO`) and supplier adjustments, reducing open AP liabilities and posting balanced GL entries.
   - Subledger-to-GL reconciliation compares `netSubledgerPayables = openBills - unappliedPayments - unappliedDebitNotes` against the GL AP Control credit-normal net balance (`glCredit - glDebit`), surfacing any discrepancy (`variance !== '0.0000'`).
5. **Multi-Tenant RLS & Append-Only Audit:**
   - All 11 `ap_*` tables enforce `FORCE ROW LEVEL SECURITY` scoped by `organization_id = app.current_organization_id()` and `NUMERIC(20, 4)` decimal precision (`decimal.js`), paired with an immutable append-only `ap_audit_events` log.
