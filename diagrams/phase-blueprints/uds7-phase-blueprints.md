# UDS7 Enterprise — Phase 27–35 Blueprint Diagrams

## 1. Phase 27 Hardware Adapter State Flow

```mermaid
stateDiagram-v2
  [*] --> Ready
  Ready --> Printing : Checkout Complete
  Printing --> Ready : ESC/POS Ack OK
  Printing --> Retrying : Busy / Timeout
  Retrying --> Printing : Retry <= 3
  Retrying --> FallbackPDF : Device Offline / Paper Out
  FallbackPDF --> Ready : Browser Print or Email Receipt
```

## 2. Phases 29–35 Posting & Reversal Lifecycle

```mermaid
flowchart LR
  Op["Posted Document (GRN / Sales Invoice / POS / Expense)"] --> Rule["GL Posting Rule Lookup"]
  Rule --> Tax["Versioned Tax Calculation"]
  Tax --> Balance{"Debits == Credits?"}
  Balance -->|Yes| Period{"Fiscal Period Open?"}
  Balance -->|No| Block["Reject Transaction"]
  Period -->|Yes| Post["Create Immutable Posted Journal"]
  Period -->|No| Block
  Post --> Reversal["Corrections Only via Approved Reversal Entry"]
```
