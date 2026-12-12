# UDS7 Enterprise — Business Workflows

## 1. Procure-to-Pay & Order-to-Cash Flow

```mermaid
flowchart LR
  subgraph P2P["Procure-to-Pay (Purchasing & Suppliers)"]
    REQ["Purchase Requisition"] --> PO["Approved Purchase Order"]
    PO --> GRN["Goods Receipt (GRN)"]
  end

  subgraph INV["Inventory & Warehouse Spine"]
    LEDGER["Inventory Transactions Ledger"]
    BALANCE["Stock Balances (On-Hand / Reserved / Available)"]
    LEDGER --> BALANCE
  end

  subgraph O2C["Order-to-Cash (Sales & POS)"]
    QUOTE["Sales Quote"] --> SO["Sales Order + Stock Reservation"]
    SO --> SHIP["Pick / Pack / Ship"]
    POS["POS Shift & Checkout"]
  end

  GRN -->|"+ Qty Received"| LEDGER
  SHIP -->|"- Qty Fulfilled"| LEDGER
  POS -->|"- Qty Sold (Atomic)"| LEDGER
```

## 2. Approval Workflow Engine (`server/src/modules/workflow`)

```mermaid
stateDiagram-v2
  [*] --> Draft
  Draft --> PendingApproval : Submit Document
  PendingApproval --> Approved : Approver Accepts
  PendingApproval --> Rejected : Approver Rejects
  Rejected --> Draft : Revise & Resubmit
  Approved --> Executed : Post / Dispatch / Lock
  Executed --> [*]
```
