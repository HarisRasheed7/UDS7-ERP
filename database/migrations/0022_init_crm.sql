-- 0022_init_crm.sql
-- Phase 28 Customer Relationship Management (CRM):
-- Seeds 12 canonical crm.* permissions (including distinct crm.opportunity.assign ownership transfer),
-- backfills system roles, and creates 8 FORCE ROW LEVEL SECURITY tables covering Leads, Contacts,
-- Opportunities, Activities, Segments, Segment Memberships, Append-Only CRM Audit Events, and Sequence Counters.

-- 1. Seed canonical Phase 28 crm.* permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('crm.lead.view', 'crm', 'lead', 'view', 'View CRM leads, qualification scores, and conversion history', FALSE),
  ('crm.lead.manage', 'crm', 'lead', 'manage', 'Create, update, qualify, and disqualify CRM leads', FALSE),
  ('crm.lead.convert', 'crm', 'lead', 'convert', 'Convert qualified CRM leads into shared customers, contacts, and opportunities', TRUE),
  ('crm.contact.view', 'crm', 'contact', 'view', 'View CRM contacts and communication consent status', FALSE),
  ('crm.contact.manage', 'crm', 'contact', 'manage', 'Create and update CRM contacts and opt-in consent preferences', FALSE),
  ('crm.opportunity.view', 'crm', 'opportunity', 'view', 'View CRM pipeline opportunities, stages, and forecasts', FALSE),
  ('crm.opportunity.manage', 'crm', 'opportunity', 'manage', 'Create, edit, advance stages, and close CRM opportunities', FALSE),
  ('crm.opportunity.assign', 'crm', 'opportunity', 'assign', 'Transfer CRM lead or opportunity ownership between users', TRUE),
  ('crm.opportunity.handoff', 'crm', 'opportunity', 'handoff', 'Convert qualified CRM opportunities into Sales Quotations', TRUE),
  ('crm.activity.manage', 'crm', 'activity', 'manage', 'Schedule, log, complete, and cancel CRM calls, meetings, and follow-ups', FALSE),
  ('crm.segment.manage', 'crm', 'segment', 'manage', 'Manage CRM customer/lead segments and memberships', FALSE),
  ('crm.privacy.override', 'crm', 'privacy', 'override', 'Administer privacy suppression and Do-Not-Contact consent overrides', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 28 permissions across system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'crm'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'crm.lead.view',
  'crm.contact.view',
  'crm.opportunity.view'
)
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'VIEWER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. CRM Sequence Counters & Immutable Audit Events
-- ---------------------------------------------------------------------------

CREATE TABLE crm_sequence_counters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_key VARCHAR(48) NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, sequence_key)
);

CREATE TRIGGER trg_crm_sequence_counters_updated_at
  BEFORE UPDATE ON crm_sequence_counters
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_sequence_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_sequence_counters FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_sequence_counters ON crm_sequence_counters
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_sequence_counters TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. CRM Leads & Duplicate-Identity Prevention
-- ---------------------------------------------------------------------------

CREATE TABLE crm_leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  lead_number VARCHAR(64) NOT NULL,
  first_name VARCHAR(100) NULL,
  last_name VARCHAR(100) NULL,
  full_name VARCHAR(200) NOT NULL,
  company_name VARCHAR(200) NULL,
  job_title VARCHAR(120) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(50) NULL,
  source VARCHAR(64) NOT NULL DEFAULT 'INBOUND'
    CHECK (source IN ('INBOUND', 'OUTBOUND', 'REFERRAL', 'WEB', 'EVENT', 'PARTNER', 'OTHER')),
  status VARCHAR(24) NOT NULL DEFAULT 'NEW'
    CHECK (status IN ('NEW', 'CONTACTED', 'QUALIFIED', 'DISQUALIFIED', 'CONVERTED')),
  qualification_score INTEGER NOT NULL DEFAULT 0 CHECK (qualification_score BETWEEN 0 AND 100),
  estimated_value NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (estimated_value >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  linked_customer_id UUID NULL,
  consent_email BOOLEAN NOT NULL DEFAULT TRUE,
  consent_sms BOOLEAN NOT NULL DEFAULT FALSE,
  do_not_contact BOOLEAN NOT NULL DEFAULT FALSE,
  consent_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disqualified_reason TEXT NULL,
  notes TEXT NULL,
  converted_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, lead_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, linked_customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_crm_leads_org_email_norm
  ON crm_leads (organization_id, LOWER(TRIM(email)))
  WHERE email IS NOT NULL;

CREATE INDEX idx_crm_leads_org_status
  ON crm_leads (organization_id, status, updated_at DESC);

CREATE TRIGGER trg_crm_leads_updated_at
  BEFORE UPDATE ON crm_leads
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_leads FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_leads ON crm_leads
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_leads TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. CRM Contacts & Consent Governance
-- ---------------------------------------------------------------------------

CREATE TABLE crm_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  customer_id UUID NULL,
  lead_id UUID NULL,
  first_name VARCHAR(100) NULL,
  last_name VARCHAR(100) NULL,
  full_name VARCHAR(200) NOT NULL,
  job_title VARCHAR(120) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(50) NULL,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  consent_email BOOLEAN NOT NULL DEFAULT TRUE,
  consent_sms BOOLEAN NOT NULL DEFAULT FALSE,
  do_not_contact BOOLEAN NOT NULL DEFAULT FALSE,
  consent_source VARCHAR(80) NOT NULL DEFAULT 'DIRECT_CAPTURE',
  consent_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  notes TEXT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lead_id)
    REFERENCES crm_leads(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_crm_contacts_org_customer
  ON crm_contacts (organization_id, customer_id)
  WHERE customer_id IS NOT NULL;

CREATE INDEX idx_crm_contacts_org_email_norm
  ON crm_contacts (organization_id, LOWER(TRIM(email)))
  WHERE email IS NOT NULL;

CREATE TRIGGER trg_crm_contacts_updated_at
  BEFORE UPDATE ON crm_contacts
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_contacts ON crm_contacts
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_contacts TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. CRM Opportunities & Pipeline Tracking
-- ---------------------------------------------------------------------------

CREATE TABLE crm_opportunities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  company_id UUID NULL,
  branch_id UUID NULL,
  opportunity_number VARCHAR(64) NOT NULL,
  title VARCHAR(200) NOT NULL,
  customer_id UUID NOT NULL,
  primary_contact_id UUID NULL,
  source_lead_id UUID NULL,
  stage VARCHAR(24) NOT NULL DEFAULT 'QUALIFICATION'
    CHECK (stage IN ('QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST')),
  status VARCHAR(16) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'WON', 'LOST')),
  probability_pct NUMERIC(7, 4) NOT NULL DEFAULT 20.0000
    CHECK (probability_pct >= 0 AND probability_pct <= 100),
  expected_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (expected_amount >= 0),
  weighted_amount NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (weighted_amount >= 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'USD',
  expected_close_date DATE NULL,
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  sales_quotation_id UUID NULL,
  loss_reason TEXT NULL,
  notes TEXT NULL,
  closed_at TIMESTAMPTZ NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, opportunity_number),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, primary_contact_id)
    REFERENCES crm_contacts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_lead_id)
    REFERENCES crm_leads(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sales_quotation_id)
    REFERENCES sales_quotations(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_crm_opportunities_org_stage
  ON crm_opportunities (organization_id, stage, updated_at DESC);

CREATE TRIGGER trg_crm_opportunities_updated_at
  BEFORE UPDATE ON crm_opportunities
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_opportunities FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_opportunities ON crm_opportunities
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_opportunities TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 6. CRM Commercial Activities (Calls, Meetings, Follow-ups, Notes)
-- ---------------------------------------------------------------------------

CREATE TABLE crm_activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  activity_type VARCHAR(24) NOT NULL
    CHECK (activity_type IN ('CALL', 'MEETING', 'EMAIL', 'FOLLOW_UP', 'TASK', 'NOTE')),
  subject VARCHAR(200) NOT NULL,
  description TEXT NULL,
  lead_id UUID NULL,
  customer_id UUID NULL,
  contact_id UUID NULL,
  opportunity_id UUID NULL,
  owner_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  due_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL,
  outcome TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PLANNED'
    CHECK (status IN ('PLANNED', 'COMPLETED', 'CANCELLED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, lead_id)
    REFERENCES crm_leads(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, contact_id)
    REFERENCES crm_contacts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, opportunity_id)
    REFERENCES crm_opportunities(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_crm_activities_org_due
  ON crm_activities (organization_id, status, due_at ASC NULLS LAST);

CREATE TRIGGER trg_crm_activities_updated_at
  BEFORE UPDATE ON crm_activities
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_activities FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_activities ON crm_activities
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_activities TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 7. CRM Customer & Lead Segmentation
-- ---------------------------------------------------------------------------

CREATE TABLE crm_segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  segment_code VARCHAR(48) NOT NULL,
  name VARCHAR(160) NOT NULL,
  segment_type VARCHAR(24) NOT NULL DEFAULT 'STATIC'
    CHECK (segment_type IN ('STATIC', 'DYNAMIC', 'CAMPAIGN')),
  criteria_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  description TEXT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'INACTIVE', 'ARCHIVED')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, segment_code)
);

CREATE TRIGGER trg_crm_segments_updated_at
  BEFORE UPDATE ON crm_segments
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE crm_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_segments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_segments ON crm_segments
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON crm_segments TO erp_app_runtime;

CREATE TABLE crm_segment_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  segment_id UUID NOT NULL,
  customer_id UUID NULL,
  lead_id UUID NULL,
  contact_id UUID NULL,
  added_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, segment_id)
    REFERENCES crm_segments(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES customers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, lead_id)
    REFERENCES crm_leads(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, contact_id)
    REFERENCES crm_contacts(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_crm_segment_member_unique
  ON crm_segment_memberships (
    organization_id,
    segment_id,
    COALESCE(customer_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(lead_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(contact_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

ALTER TABLE crm_segment_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_segment_memberships FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_segment_memberships ON crm_segment_memberships
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, DELETE ON crm_segment_memberships TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 8. Append-Only Immutable CRM Audit Events
-- ---------------------------------------------------------------------------

CREATE TABLE crm_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  sequence_no BIGSERIAL NOT NULL,
  entity_type VARCHAR(32) NOT NULL
    CHECK (entity_type IN ('LEAD', 'CONTACT', 'OPPORTUNITY', 'ACTIVITY', 'SEGMENT')),
  entity_id UUID NOT NULL,
  document_number VARCHAR(64) NULL,
  event_type VARCHAR(48) NOT NULL,
  actor_user_id UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION app.enforce_crm_event_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'CRM audit events are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_crm_audit_events_immutable
  BEFORE UPDATE OR DELETE ON crm_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_crm_event_immutability();

ALTER TABLE crm_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_crm_audit_events ON crm_audit_events
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON crm_audit_events TO erp_app_runtime;
GRANT USAGE, SELECT ON SEQUENCE crm_audit_events_sequence_no_seq TO erp_app_runtime;
