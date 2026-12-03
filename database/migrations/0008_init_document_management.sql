-- 0008_init_document_management.sql
-- Phase 14 Document & File Management Foundation:
-- Dot-notation permissions, document folders, document metadata headers,
-- immutable document versions (metadata-only, external private storage),
-- polymorphic document links to business records, and strict FORCE ROW LEVEL SECURITY.

-- 1. Seed canonical Phase 14 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('documents.file.view', 'documents', 'file', 'view', 'View document library, folders, metadata, versions, and record attachments', FALSE),
  ('documents.file.upload', 'documents', 'file', 'upload', 'Upload new documents, upload versions, and create document folders', FALSE),
  ('documents.file.download', 'documents', 'file', 'download', 'Download files and generate short-lived signed access URLs', TRUE),
  ('documents.file.edit', 'documents', 'file', 'edit', 'Update document metadata, tags, folders, and business record links', FALSE),
  ('documents.file.archive', 'documents', 'file', 'archive', 'Archive and restore documents cleanly without breaking history', TRUE),
  ('documents.file.delete', 'documents', 'file', 'delete', 'Permanently purge archived or retention-expired documents and binaries', TRUE),
  ('documents.admin.manage', 'documents', 'admin', 'manage', 'Manage restricted-visibility documents, retention policies, and quarantine disposition', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 14 permissions for existing organizations system roles
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'documents.file.view',
  'documents.file.upload',
  'documents.file.download',
  'documents.file.edit',
  'documents.file.archive',
  'documents.file.delete',
  'documents.admin.manage'
)
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'documents.file.view',
  'documents.file.upload',
  'documents.file.download',
  'documents.file.edit'
)
WHERE r.is_system = TRUE AND r.code = 'FINANCE_MANAGER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'documents.file.view',
  'documents.file.upload',
  'documents.file.download'
)
WHERE r.is_system = TRUE AND r.code = 'INVENTORY_OPERATOR'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'documents.file.view',
  'documents.file.download'
)
WHERE r.is_system = TRUE AND r.code = 'VIEWER'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Hierarchical Document Folders
-- ---------------------------------------------------------------------------

CREATE TABLE document_folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  parent_folder_id UUID NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, parent_folder_id)
    REFERENCES document_folders(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_document_folders_org_parent_name
  ON document_folders (
    organization_id,
    COALESCE(parent_folder_id, '00000000-0000-0000-0000-000000000000'::uuid),
    LOWER(TRIM(name))
  )
  WHERE status <> 'ARCHIVED';

CREATE INDEX idx_document_folders_org_parent
  ON document_folders (organization_id, parent_folder_id, status);

CREATE TRIGGER trg_document_folders_updated_at
  BEFORE UPDATE ON document_folders
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE document_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_folders FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_document_folders ON document_folders
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON document_folders TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Documents (Metadata Only — Raw Binaries Never Stored in PostgreSQL)
-- ---------------------------------------------------------------------------

CREATE TABLE documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  folder_id UUID NULL,
  title VARCHAR(180) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  safe_extension VARCHAR(16) NOT NULL,
  mime_type VARCHAR(140) NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  checksum_sha256 CHAR(64) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'GENERAL'
    CHECK (category IN ('GENERAL', 'CONTRACT', 'INVOICE', 'CERTIFICATE', 'SPECIFICATION', 'IDENTITY', 'COMPLIANCE', 'IMAGE', 'REPORT', 'OTHER')),
  description TEXT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  visibility_scope VARCHAR(32) NOT NULL DEFAULT 'ORGANIZATION'
    CHECK (visibility_scope IN ('ORGANIZATION', 'RESTRICTED')),
  scan_status VARCHAR(32) NOT NULL DEFAULT 'PENDING'
    CHECK (scan_status IN ('PENDING', 'CLEAN', 'QUARANTINED')),
  scan_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  retention_days INTEGER NULL CHECK (retention_days IS NULL OR retention_days >= 1),
  retention_until TIMESTAMPTZ NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  archived_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  uploaded_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, folder_id)
    REFERENCES document_folders(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_documents_org_status_updated
  ON documents (organization_id, status, updated_at DESC);

CREATE INDEX idx_documents_org_folder_category
  ON documents (organization_id, folder_id, category, status);

CREATE INDEX idx_documents_org_checksum
  ON documents (organization_id, checksum_sha256);

CREATE INDEX idx_documents_org_retention
  ON documents (organization_id, retention_until)
  WHERE retention_until IS NOT NULL;

CREATE TRIGGER trg_documents_updated_at
  BEFORE UPDATE ON documents
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_documents ON documents
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. Immutable Document Versions (Private Isolated Object Storage Keys)
-- ---------------------------------------------------------------------------

CREATE TABLE document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  document_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  storage_provider VARCHAR(32) NOT NULL DEFAULT 'local' CHECK (storage_provider IN ('local', 's3')),
  storage_key VARCHAR(500) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  safe_extension VARCHAR(16) NOT NULL,
  mime_type VARCHAR(140) NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  checksum_sha256 CHAR(64) NOT NULL,
  scan_status VARCHAR(32) NOT NULL DEFAULT 'PENDING'
    CHECK (scan_status IN ('PENDING', 'CLEAN', 'QUARANTINED')),
  scan_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  change_note TEXT NULL,
  uploaded_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, document_id, version_number),
  UNIQUE (organization_id, storage_key),
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_document_versions_doc_ver
  ON document_versions (organization_id, document_id, version_number DESC);

ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_document_versions ON document_versions
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON document_versions TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Polymorphic Business Record Attachments
-- ---------------------------------------------------------------------------

CREATE TABLE document_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  document_id UUID NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('ORGANIZATION', 'COMPANY', 'BRANCH', 'PRODUCT', 'CUSTOMER', 'SUPPLIER', 'EMPLOYEE', 'INVOICE', 'CONTRACT', 'PROJECT', 'ASSET', 'TICKET')),
  entity_id UUID NOT NULL,
  link_role VARCHAR(32) NOT NULL DEFAULT 'ATTACHMENT'
    CHECK (link_role IN ('ATTACHMENT', 'CONTRACT', 'CERTIFICATE', 'SPEC_SHEET', 'INVOICE_COPY', 'PRIMARY_IMAGE', 'COMPLIANCE_DOC', 'OTHER')),
  linked_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, document_id, entity_type, entity_id),
  FOREIGN KEY (organization_id, document_id)
    REFERENCES documents(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_document_links_entity
  ON document_links (organization_id, entity_type, entity_id, created_at DESC);

ALTER TABLE document_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_links FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_document_links ON document_links
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON document_links TO erp_app_runtime;
