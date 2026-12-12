# POS Hardware & Operational Extensions Configuration Guide (Phase 27)

**Scope:** Phase 27 — Supported POS Peripherals, Simulator Contracts, Fallback Handling & Store Multi-Register EOD  
**Reference ADR:** [ADR-025-pos-hardware-and-operational-extensions.md](../audit/adr/ADR-025-pos-hardware-and-operational-extensions.md)

---

## 1. Supported Device Types & Protocols

| Device Type | Supported Protocols | Simulator Modes | Tested Failure / Fallback Behavior |
| :--- | :--- | :--- | :--- |
| `RECEIPT_PRINTER` | `ESC_POS_NETWORK`, `ESC_POS_USB`, `BROWSER_PRINT` | `HEALTHY`, `PAPER_OUT`, `JAMMED`, `OFFLINE`, `TIMEOUT` | Transitions cleanly to `FALLBACK_BROWSER` (80mm/58mm printable HTML) or `FALLBACK_EMAIL` with bounded retries (`max_print_retries`); sale checkout never drops. |
| `BARCODE_SCANNER` | `HID_WEDGE` | `HEALTHY`, `OFFLINE` | Strips profile `barcode_prefix_strip` / `barcode_suffix_strip`; parses `CODE128_SKU`, `UPC_A`, `EAN13`, `EAN13_VARIABLE_PRICE` (`20`/`21`), and `EAN13_VARIABLE_WEIGHT` (`22`/`23`) into live catalog lookup. |
| `CASH_DRAWER` | `ESC_POS_NETWORK`, `ESC_POS_USB` | `HEALTHY`, `OFFLINE`, `JAMMED`, `TIMEOUT` | `NO_SALE` requires non-empty audit note (`422` otherwise). Offline/disabled drawers record `FALLBACK_MANUAL` instead of falsifying `OPENED`. |
| `PAYMENT_TERMINAL` | `SIMULATED_TERMINAL`, `REST_TERMINAL_BRIDGE` | `HEALTHY`, `DECLINED`, `TIMEOUT`, `OFFLINE` | Enforces idempotent `AUTH_CAPTURE`/`REFUND`/`VOID` intents; `DECLINED`/`TIMEOUT`/`OFFLINE` explicitly reject approval and record failure reason; pending intents can be cancelled. |
| `WEIGHT_SCALE` | `SERIAL_SCALE` | `HEALTHY`, `OFFLINE`, `TIMEOUT` | Diagnostic self-tests verify serial/bridge status and log immutable diagnostic entries. |
| `CUSTOMER_DISPLAY` | `ESC_POS_USB`, `ESC_POS_NETWORK` | `HEALTHY`, `OFFLINE` | Diagnostic heartbeat logs hardware status cleanly without blocking checkout. |

---

## 2. Multi-Register & Store-Wide End-of-Day (EOD) Consolidation

- **Endpoints:** `GET /api/v1/pos/store-closes`, `POST /api/v1/pos/store-closes`, `POST /api/v1/pos/store-closes/:id/reconcile`
- **Open-Shift Blocker:** Submitting a store EOD close fails (`422`) if any shift in the target store/warehouse/date scope remains `OPEN`.
- **Segregation of Duties (`SOD_POS_STORE_EOD_RECONCILE`):** The user who submits the consolidated EOD report cannot reconcile/approve their own close (`403 SOD_VIOLATION`).
- **Immutability:** `pos_hardware_diagnostic_logs` prevents `UPDATE`/`DELETE` via both PostgreSQL privilege separation (`erp_app_runtime` grant restriction) and `trg_pos_hw_diag_logs_immutable`.
