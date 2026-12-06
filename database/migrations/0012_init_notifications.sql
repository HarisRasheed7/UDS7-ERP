-- 0012_init_notifications.sql
-- Phase 18 Notification Engine:
-- Seed canonical notification permissions and role backfills, versioned HTML-safe templates,
-- event trigger/cooldown rules, user preferences, deduplicated notifications, recipient inbox state,
-- and channel delivery/retry/dead-letter logs with strict FORCE ROW LEVEL SECURITY.

-- 1. Seed canonical Phase 18 dot-notation permissions
INSERT INTO permissions (code, module_slug, resource, action, description, is_sensitive)
VALUES
  ('notifications.inbox.view', 'notifications', 'inbox', 'view', 'View own in-app notifications, unread counts, and preferences', FALSE),
  ('notifications.inbox.manage', 'notifications', 'inbox', 'manage', 'Mark notifications read/unread, dismiss alerts, and configure own channel preferences', FALSE),
  ('notifications.templates.view', 'notifications', 'templates', 'view', 'View notification templates, rules, and tenant policy settings', FALSE),
  ('notifications.templates.manage', 'notifications', 'templates', 'manage', 'Create, version, and publish notification templates and mandatory compliance flags', TRUE),
  ('notifications.rules.manage', 'notifications', 'rules', 'manage', 'Configure event-driven notification triggers, cooldowns, and recipient roles', TRUE),
  ('notifications.dispatch.execute', 'notifications', 'dispatch', 'execute', 'Dispatch notifications, process outbox alerts, and retry failed deliveries', TRUE),
  ('notifications.admin.view', 'notifications', 'admin', 'view', 'Inspect channel delivery failures, retries, and dead-letter notifications', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Backfill Phase 18 permissions for existing system roles cleanly
INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.module_slug = 'notifications'
WHERE r.is_system = TRUE AND r.code IN ('OWNER', 'ORG_ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (organization_id, role_id, permission_id, effect)
SELECT r.organization_id, r.id, p.id, 'ALLOW'
FROM roles r
INNER JOIN permissions p ON p.code IN (
  'notifications.inbox.view',
  'notifications.inbox.manage'
)
WHERE r.is_system = TRUE AND r.code IN ('FINANCE_MANAGER', 'INVENTORY_OPERATOR', 'VIEWER')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Versioned Notification Templates
-- ---------------------------------------------------------------------------

CREATE TABLE notification_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  template_key VARCHAR(80) NOT NULL,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'SYSTEM'
    CHECK (category IN ('APPROVALS', 'TASKS', 'ALERTS', 'SECURITY', 'FINANCE', 'INVENTORY', 'SYSTEM', 'MENTIONS')),
  event_type VARCHAR(120) NOT NULL,
  channel VARCHAR(24) NOT NULL DEFAULT 'IN_APP'
    CHECK (channel IN ('IN_APP', 'EMAIL', 'PUSH', 'SMS', 'WEBHOOK')),
  language VARCHAR(16) NOT NULL DEFAULT 'en',
  subject_template VARCHAR(300) NULL,
  title_template VARCHAR(240) NOT NULL,
  body_template TEXT NOT NULL,
  action_path_template VARCHAR(300) NULL,
  required_permission VARCHAR(120) NULL,
  sensitivity_level VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (sensitivity_level IN ('NORMAL', 'SENSITIVE', 'HIGH')),
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('DRAFT', 'ACTIVE', 'ARCHIVED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, template_key, channel, language, version)
);

CREATE INDEX idx_notif_templates_lookup
  ON notification_templates (organization_id, event_type, channel, status, version DESC);

CREATE TRIGGER trg_notification_templates_updated_at
  BEFORE UPDATE ON notification_templates
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notification_templates ON notification_templates
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON notification_templates TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 3. Notification Rules (Event Triggers, Cooldowns & Recipient Routing)
-- ---------------------------------------------------------------------------

CREATE TABLE notification_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  rule_key VARCHAR(80) NOT NULL,
  name VARCHAR(160) NOT NULL,
  event_type VARCHAR(120) NOT NULL,
  template_key VARCHAR(80) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'SYSTEM'
    CHECK (category IN ('APPROVALS', 'TASKS', 'ALERTS', 'SECURITY', 'FINANCE', 'INVENTORY', 'SYSTEM', 'MENTIONS')),
  severity VARCHAR(24) NOT NULL DEFAULT 'INFO'
    CHECK (severity IN ('INFO', 'WARNING', 'ERROR', 'CRITICAL')),
  priority VARCHAR(24) NOT NULL DEFAULT 'NORMAL'
    CHECK (priority IN ('BACKGROUND', 'LOW', 'NORMAL', 'HIGH', 'URGENT', 'CRITICAL')),
  channels JSONB NOT NULL DEFAULT '["IN_APP"]'::jsonb,
  recipient_strategy VARCHAR(32) NOT NULL DEFAULT 'ROLE'
    CHECK (recipient_strategy IN ('EXPLICIT_USERS', 'ROLE', 'ACTOR', 'ADMINS')),
  recipient_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
  required_permission VARCHAR(120) NULL,
  cooldown_seconds INTEGER NOT NULL DEFAULT 0 CHECK (cooldown_seconds >= 0),
  group_window_seconds INTEGER NOT NULL DEFAULT 0 CHECK (group_window_seconds >= 0),
  sensitivity_level VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (sensitivity_level IN ('NORMAL', 'SENSITIVE', 'HIGH')),
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'DISABLED', 'ARCHIVED')),
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, rule_key)
);

CREATE INDEX idx_notif_rules_event
  ON notification_rules (organization_id, event_type, status);

CREATE TRIGGER trg_notification_rules_updated_at
  BEFORE UPDATE ON notification_rules
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE notification_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_rules FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notification_rules ON notification_rules
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON notification_rules TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 4. User Notification Preferences (Category x Channel + Quiet Hours)
-- ---------------------------------------------------------------------------

CREATE TABLE notification_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  category VARCHAR(32) NOT NULL
    CHECK (category IN ('APPROVALS', 'TASKS', 'ALERTS', 'SECURITY', 'FINANCE', 'INVENTORY', 'SYSTEM', 'MENTIONS')),
  channel VARCHAR(24) NOT NULL
    CHECK (channel IN ('IN_APP', 'EMAIL', 'PUSH', 'SMS', 'WEBHOOK')),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  digest_mode VARCHAR(24) NOT NULL DEFAULT 'IMMEDIATE'
    CHECK (digest_mode IN ('IMMEDIATE', 'HOURLY', 'DAILY', 'DISABLED')),
  quiet_hours_start VARCHAR(5) NULL,
  quiet_hours_end VARCHAR(5) NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, user_id, category, channel)
);

CREATE INDEX idx_notif_prefs_user
  ON notification_preferences (organization_id, user_id);

CREATE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notification_preferences ON notification_preferences
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON notification_preferences TO erp_app_runtime;

-- ---------------------------------------------------------------------------
-- 5. Notifications, Recipients & Channel Delivery Tracking
-- ---------------------------------------------------------------------------

CREATE TABLE notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  source_event_id UUID NULL,
  event_type VARCHAR(120) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'SYSTEM'
    CHECK (category IN ('APPROVALS', 'TASKS', 'ALERTS', 'SECURITY', 'FINANCE', 'INVENTORY', 'SYSTEM', 'MENTIONS')),
  severity VARCHAR(24) NOT NULL DEFAULT 'INFO'
    CHECK (severity IN ('INFO', 'WARNING', 'ERROR', 'CRITICAL')),
  priority VARCHAR(24) NOT NULL DEFAULT 'NORMAL'
    CHECK (priority IN ('BACKGROUND', 'LOW', 'NORMAL', 'HIGH', 'URGENT', 'CRITICAL')),
  entity_type VARCHAR(48) NULL,
  entity_id UUID NULL,
  company_id UUID NULL,
  branch_id UUID NULL,
  template_id UUID NULL,
  template_version INTEGER NULL CHECK (template_version IS NULL OR template_version >= 1),
  title VARCHAR(240) NOT NULL,
  summary TEXT NOT NULL,
  safe_external_summary TEXT NOT NULL,
  action_url VARCHAR(300) NULL,
  sensitivity_level VARCHAR(16) NOT NULL DEFAULT 'NORMAL'
    CHECK (sensitivity_level IN ('NORMAL', 'SENSITIVE', 'HIGH')),
  required_permission VARCHAR(120) NULL,
  is_mandatory BOOLEAN NOT NULL DEFAULT FALSE,
  group_key VARCHAR(160) NULL,
  dedup_key VARCHAR(200) NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMPTZ NULL,
  created_by UUID NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, company_id)
    REFERENCES companies(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, template_id)
    REFERENCES notification_templates(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_notifications_dedup
  ON notifications (organization_id, dedup_key)
  WHERE dedup_key IS NOT NULL;

CREATE INDEX idx_notifications_org_created
  ON notifications (organization_id, category, created_at DESC);

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notifications ON notifications
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT ON notifications TO erp_app_runtime;

CREATE TABLE notification_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  notification_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  required_permission VARCHAR(120) NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ NULL,
  is_dismissed BOOLEAN NOT NULL DEFAULT FALSE,
  dismissed_at TIMESTAMPTZ NULL,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ NULL,
  dedup_key VARCHAR(200) NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, notification_id, user_id),
  FOREIGN KEY (organization_id, notification_id)
    REFERENCES notifications(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_notif_recipients_dedup
  ON notification_recipients (organization_id, user_id, dedup_key)
  WHERE dedup_key IS NOT NULL;

CREATE INDEX idx_notif_recipients_inbox
  ON notification_recipients (organization_id, user_id, is_dismissed, is_read, created_at DESC);

CREATE TRIGGER trg_notification_recipients_updated_at
  BEFORE UPDATE ON notification_recipients
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE notification_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_recipients FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notification_recipients ON notification_recipients
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON notification_recipients TO erp_app_runtime;

CREATE TABLE notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  notification_id UUID NOT NULL,
  recipient_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  channel VARCHAR(24) NOT NULL
    CHECK (channel IN ('IN_APP', 'EMAIL', 'PUSH', 'SMS', 'WEBHOOK')),
  provider VARCHAR(64) NOT NULL DEFAULT 'in_app',
  status VARCHAR(32) NOT NULL DEFAULT 'QUEUED'
    CHECK (status IN (
      'QUEUED',
      'SENDING',
      'SENT',
      'DELIVERED',
      'FAILED',
      'BOUNCED',
      'DEAD_LETTER',
      'SKIPPED_UNCONFIGURED',
      'SUPPRESSED_BY_PREFERENCE',
      'DELAYED_QUIET_HOURS'
    )),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  next_retry_at TIMESTAMPTZ NULL,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ NULL,
  delivered_at TIMESTAMPTZ NULL,
  failed_at TIMESTAMPTZ NULL,
  failure_reason TEXT NULL,
  failure_category VARCHAR(32) NULL CHECK (failure_category IS NULL OR failure_category IN ('TRANSIENT', 'PERMANENT', 'UNCONFIGURED')),
  provider_message_id VARCHAR(160) NULL,
  idempotency_key VARCHAR(200) NULL,
  payload_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, recipient_id, channel),
  FOREIGN KEY (organization_id, notification_id)
    REFERENCES notifications(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, recipient_id)
    REFERENCES notification_recipients(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_notif_deliveries_retry
  ON notification_deliveries (organization_id, status, next_retry_at);

CREATE TRIGGER trg_notification_deliveries_updated_at
  BEFORE UPDATE ON notification_deliveries
  FOR EACH ROW
  EXECUTE FUNCTION app.set_updated_at();

ALTER TABLE notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_notification_deliveries ON notification_deliveries
  FOR ALL
  TO erp_app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

GRANT SELECT, INSERT, UPDATE ON notification_deliveries TO erp_app_runtime;
