# UDS7 Enterprise — System Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Presentation Layer (client/ — Next.js App Router, CSS Modules)"]
    Shell["ShellGate & App Navigation"]
    CoreUI["Auth, Organization, RBAC, Config, Workflows, Search"]
    OpsUI["Inventory, Warehouses, Purchasing, Suppliers, Sales, POS"]
    Offline["POS Offline Queue & Sync Engine"]
  end

  subgraph Shared["Shared Layer (shared/)"]
    SharedHelpers["Shared Validation, Constants & Utilities"]
  end

  subgraph Server["Application Layer (server/src/ — Fastify JavaScript API)"]
    Middleware["CORS / CSRF / Auth Sessions / Tenancy Context / RBAC / Audit"]
    PlatformMods["organizations, master-data, documents, configuration, customization, workflow, notifications, jobs, search"]
    BusinessMods["inventory, warehouse, purchasing, suppliers, sales, pos"]
  end

  subgraph DB["Persistence Layer (PostgreSQL + database/migrations/)"]
    CoreMig["0001–0006: Extensions, Core, Auth, Org Hierarchy, RBAC, Audit"]
    PlatMig["0007–0014: Master Data, Docs, Config, Custom Fields, Workflow, Notify, Jobs, Search"]
    BizMig["0015–0020: Inventory, Warehouse, Purchasing, Suppliers, Sales, POS Core"]
  end

  Client -->|REST JSON + Session + X-Organization-Id| Middleware
  Client -.-> SharedHelpers
  Server -.-> SharedHelpers
  Middleware --> PlatformMods
  Middleware --> BusinessMods
  PlatformMods -->|RLS Scoped SQL Pool| CoreMig
  PlatformMods -->|RLS Scoped SQL Pool| PlatMig
  BusinessMods -->|Transactional SQL + RLS| BizMig
```
