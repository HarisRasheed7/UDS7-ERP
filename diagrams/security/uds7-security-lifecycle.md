# UDS7 Enterprise — Security & Multi-Tenant Request Sequence

```mermaid
sequenceDiagram
  autonumber
  actor User as Browser / POS Client
  participant MW as Middleware (CORS/CSRF/Auth)
  participant Ten as Tenancy & RBAC Guard
  participant Mod as Fastify Domain Service
  participant DB as PostgreSQL (RLS)
  participant Audit as Audit Log Service

  User->>MW: API Request + Session Cookie + X-Organization-Id
  MW->>MW: Verify CSRF, Rate Limit & Session/JWT
  alt Invalid / Expired Session
    MW-->>User: 401 Unauthorized
  end
  MW->>Ten: Resolve User Organization Membership & Role Permissions
  alt Cross-Tenant Spoof or Missing Permission
    Ten-->>User: 403 Forbidden
  end
  Ten->>Mod: Execute Authorized Command
  Mod->>DB: BEGIN + SET LOCAL app.current_org_id
  DB->>DB: Enforce PostgreSQL RLS Policies + Constraints
  Mod->>Audit: Append Immutable Audit Record
  DB-->>Mod: COMMIT
  Mod-->>User: 200 / 201 JSON Response
```
