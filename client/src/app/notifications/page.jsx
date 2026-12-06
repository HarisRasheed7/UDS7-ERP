'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FilterBar,
  FormField,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { notificationService } from '../../services';
import ntfStyles from './notifications.module.css';
import styles from '../workspace.module.css';

const {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_SENSITIVITY_LEVELS,
  NOTIFICATION_SEVERITIES,
  PERMISSIONS
} = shared;

function toneForSeverity(severity) {
  switch (String(severity || '').toUpperCase()) {
    case 'CRITICAL':
    case 'ERROR':
    case 'FAILED':
    case 'DEAD_LETTER':
      return 'danger';
    case 'WARNING':
    case 'SKIPPED_UNCONFIGURED':
    case 'DELAYED_QUIET_HOURS':
      return 'warning';
    case 'DELIVERED':
    case 'SENT':
      return 'success';
    default:
      return 'neutral';
  }
}

function NotificationCenterBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('inbox');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [unreadOnly, setUnreadOnly] = useState('false');

  const [inbox, setInbox] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [rules, setRules] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Modals
  const [prefModalOpen, setPrefModalOpen] = useState(false);
  const [prefForm, setPrefForm] = useState({
    category: 'APPROVALS',
    channel: 'IN_APP',
    isEnabled: 'true',
    digestMode: 'IMMEDIATE',
    quietHoursStart: '',
    quietHoursEnd: '',
    timezone: 'UTC'
  });
  const [prefSubmitting, setPrefSubmitting] = useState(false);
  const [prefError, setPrefError] = useState(null);

  const [tplModalOpen, setTplModalOpen] = useState(false);
  const [tplForm, setTplForm] = useState({
    templateKey: '',
    name: '',
    category: 'APPROVALS',
    eventType: 'approval.requested',
    channel: 'IN_APP',
    titleTemplate: '',
    bodyTemplate: '',
    actionPathTemplate: '/workflows',
    sensitivityLevel: 'NORMAL',
    isMandatory: 'false'
  });
  const [tplSubmitting, setTplSubmitting] = useState(false);
  const [tplError, setTplError] = useState(null);

  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState({
    ruleKey: '',
    name: '',
    eventType: 'approval.requested',
    templateKey: '',
    category: 'APPROVALS',
    severity: 'INFO',
    priority: 'HIGH',
    recipientRolesCsv: 'FINANCE_MANAGER, ORG_ADMIN',
    cooldownSeconds: '0',
    isMandatory: 'false'
  });
  const [ruleSubmitting, setRuleSubmitting] = useState(false);
  const [ruleError, setRuleError] = useState(null);

  const loadCenter = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [inboxRes, prefsRes] = await Promise.all([
        notificationService.listNotifications({
          category: categoryFilter || undefined,
          unread: unreadOnly === 'true' ? 'true' : undefined,
          search: searchQuery.trim() || undefined
        }),
        notificationService.getPreferences()
      ]);
      setInbox(inboxRes.data?.notifications || []);
      setUnreadCount(inboxRes.data?.unreadCount || 0);
      setPreferences(prefsRes.data?.preferences || []);

      // Load optional admin resources silently if caller holds view permissions
      const [tplRes, ruleRes, delRes] = await Promise.allSettled([
        notificationService.listTemplates(),
        notificationService.listRules(),
        notificationService.listDeliveryFailures()
      ]);
      if (tplRes.status === 'fulfilled') setTemplates(tplRes.value.data?.templates || []);
      if (ruleRes.status === 'fulfilled') setRules(ruleRes.value.data?.rules || []);
      if (delRes.status === 'fulfilled') setDeliveries(delRes.value.data?.deliveries || []);
    } catch (err) {
      setError(err.message || 'Unable to load Notification Center.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, categoryFilter, unreadOnly, searchQuery]);

  useEffect(() => {
    loadCenter();
  }, [loadCenter]);

  async function handleMarkRead(id) {
    try {
      await notificationService.markNotificationRead(id);
      notify.success('Marked as read');
      await loadCenter();
    } catch (err) {
      notify.error('Action failed', err.message);
    }
  }

  async function handleMarkAllRead() {
    try {
      const res = await notificationService.markAllNotificationsRead(
        categoryFilter ? { category: categoryFilter } : {}
      );
      notify.success('Inbox updated', `Marked ${res.data?.markedCount || 0} notification(s) read.`);
      await loadCenter();
    } catch (err) {
      notify.error('Action failed', err.message);
    }
  }

  async function handleDismiss(id) {
    try {
      await notificationService.dismissNotification(id);
      notify.success('Notification dismissed');
      await loadCenter();
    } catch (err) {
      notify.error('Action failed', err.message);
    }
  }

  async function handleProcessOutbox() {
    try {
      const res = await notificationService.processOutboxNotifications();
      notify.success(
        'Outbox processed',
        `Evaluated ${res.data?.outboxProcessedCount || 0} outbox event(s).`
      );
      await loadCenter();
    } catch (err) {
      notify.error('Outbox sync failed', err.message);
    }
  }

  async function handleProcessRetries() {
    try {
      const res = await notificationService.processPendingDeliveries();
      notify.success(
        'Retry sweep complete',
        `Processed ${res.data?.processedCount || 0} delivery job(s).`
      );
      await loadCenter();
    } catch (err) {
      notify.error('Retry sweep failed', err.message);
    }
  }

  async function handleRetrySingle(deliveryId) {
    try {
      await notificationService.retryDelivery(deliveryId);
      notify.success('Delivery retried');
      await loadCenter();
    } catch (err) {
      notify.error('Retry failed', err.message);
    }
  }

  async function handleSavePref(event) {
    event.preventDefault();
    setPrefSubmitting(true);
    setPrefError(null);
    try {
      await notificationService.upsertPreference({
        category: prefForm.category,
        channel: prefForm.channel,
        isEnabled: prefForm.isEnabled === 'true',
        digestMode: prefForm.digestMode,
        quietHoursStart: prefForm.quietHoursStart.trim() || null,
        quietHoursEnd: prefForm.quietHoursEnd.trim() || null,
        timezone: prefForm.timezone.trim() || 'UTC'
      });
      notify.success('Preference saved');
      setPrefModalOpen(false);
      await loadCenter();
    } catch (err) {
      setPrefError({
        message: err.message || 'Failed to save preference.',
        details: err.details || []
      });
    } finally {
      setPrefSubmitting(false);
    }
  }

  async function handleCreateTemplate(event) {
    event.preventDefault();
    setTplSubmitting(true);
    setTplError(null);
    try {
      await notificationService.createTemplate({
        templateKey: tplForm.templateKey.trim().toLowerCase(),
        name: tplForm.name.trim(),
        category: tplForm.category,
        eventType: tplForm.eventType.trim(),
        channel: tplForm.channel,
        titleTemplate: tplForm.titleTemplate.trim(),
        bodyTemplate: tplForm.bodyTemplate.trim(),
        actionPathTemplate: tplForm.actionPathTemplate.trim() || null,
        sensitivityLevel: tplForm.sensitivityLevel,
        isMandatory: tplForm.isMandatory === 'true'
      });
      notify.success('Template saved', 'Published versioned notification template.');
      setTplModalOpen(false);
      await loadCenter();
    } catch (err) {
      setTplError({
        message: err.message || 'Failed to save template.',
        details: err.details || []
      });
    } finally {
      setTplSubmitting(false);
    }
  }

  async function handleCreateRule(event) {
    event.preventDefault();
    setRuleSubmitting(true);
    setRuleError(null);
    try {
      const recipientRoles = ruleForm.recipientRolesCsv
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean);
      await notificationService.createRule({
        ruleKey: ruleForm.ruleKey.trim().toLowerCase(),
        name: ruleForm.name.trim(),
        eventType: ruleForm.eventType.trim(),
        templateKey: ruleForm.templateKey.trim().toLowerCase(),
        category: ruleForm.category,
        severity: ruleForm.severity,
        priority: ruleForm.priority,
        channels: ['IN_APP'],
        recipientStrategy: 'ROLE',
        recipientRoles,
        cooldownSeconds: Number(ruleForm.cooldownSeconds || 0),
        isMandatory: ruleForm.isMandatory === 'true'
      });
      notify.success('Notification rule active');
      setRuleModalOpen(false);
      await loadCenter();
    } catch (err) {
      setRuleError({ message: err.message || 'Failed to save rule.', details: err.details || [] });
    } finally {
      setRuleSubmitting(false);
    }
  }

  const inboxColumns = [
    {
      key: 'title',
      label: 'Alert & Context',
      render: (row) => (
        <div>
          <strong>{row.title}</strong>
          <div>{row.summary}</div>
          <div className={styles.mono}>
            {row.category} · {row.event_type} · {new Date(row.created_at).toLocaleString()}
          </div>
        </div>
      )
    },
    {
      key: 'severity',
      label: 'Severity',
      render: (row) => <StatusBadge label={row.severity} tone={toneForSeverity(row.severity)} />
    },
    {
      key: 'is_read',
      label: 'State',
      render: (row) => (
        <StatusBadge
          label={row.is_read ? 'Read' : 'Unread'}
          tone={row.is_read ? 'neutral' : 'warning'}
        />
      )
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (row) => (
        <div className={ntfStyles.actionRow}>
          {row.action_url ? (
            <Link href={row.action_url} className={styles.secondaryBtn}>
              Open
            </Link>
          ) : null}
          {!row.is_read ? (
            <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE}>
              <Button size="sm" variant="primary" onClick={() => handleMarkRead(row.recipient_id)}>
                Mark Read
              </Button>
            </PermissionGate>
          ) : null}
          <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE}>
            <Button size="sm" variant="secondary" onClick={() => handleDismiss(row.recipient_id)}>
              Dismiss
            </Button>
          </PermissionGate>
        </div>
      )
    }
  ];

  const prefColumns = [
    { key: 'category', label: 'Category' },
    { key: 'channel', label: 'Channel' },
    {
      key: 'is_enabled',
      label: 'Enabled',
      render: (row) => (
        <StatusBadge
          label={row.is_enabled ? 'Enabled' : 'Disabled'}
          tone={row.is_enabled ? 'success' : 'neutral'}
        />
      )
    },
    { key: 'digest_mode', label: 'Digest Mode' },
    {
      key: 'quiet',
      label: 'Quiet Hours',
      render: (row) =>
        row.quiet_hours_start && row.quiet_hours_end
          ? `${row.quiet_hours_start} - ${row.quiet_hours_end} (${row.timezone})`
          : '—'
    }
  ];

  const templateColumns = [
    {
      key: 'template_key',
      label: 'Template Key',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <div className={styles.mono}>
            {row.template_key} · {row.channel} v{row.version}
          </div>
        </div>
      )
    },
    { key: 'event_type', label: 'Event Trigger' },
    {
      key: 'sensitivity_level',
      label: 'Sensitivity',
      render: (row) => (
        <StatusBadge
          label={`${row.sensitivity_level}${row.is_mandatory ? ' · Mandatory' : ''}`}
          tone={row.is_mandatory ? 'warning' : 'neutral'}
        />
      )
    }
  ];

  const ruleColumns = [
    {
      key: 'rule_key',
      label: 'Rule',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <div className={styles.mono}>
            {row.rule_key} → {row.template_key}
          </div>
        </div>
      )
    },
    { key: 'event_type', label: 'Event Type' },
    { key: 'cooldown_seconds', label: 'Cooldown (s)' },
    {
      key: 'is_mandatory',
      label: 'Compliance Lock',
      render: (row) => (row.is_mandatory ? 'Mandatory' : 'User Preference')
    }
  ];

  const deliveryColumns = [
    {
      key: 'title',
      label: 'Delivery Item',
      render: (row) => (
        <div>
          <strong>{row.title}</strong>
          <div className={styles.mono}>
            {row.channel} · {row.provider} · Attempts {row.attempt_count}/{row.max_attempts}
          </div>
        </div>
      )
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForSeverity(row.status)} />
    },
    {
      key: 'failure_reason',
      label: 'Diagnostic Detail',
      render: (row) => row.failure_reason || '—'
    },
    {
      key: 'retry',
      label: 'Recovery',
      render: (row) =>
        row.status === 'FAILED' || row.status === 'DEAD_LETTER' ? (
          <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE}>
            <Button size="sm" variant="primary" onClick={() => handleRetrySingle(row.id)}>
              Retry Now
            </Button>
          </PermissionGate>
        ) : null
    }
  ];

  return (
    <ListWorkspaceTemplate
      header={{
        eyebrow: 'Communications & Alerts',
        title: 'Notification Center',
        subtitle:
          'Permission-aware inbox alerts, quiet hours, versioned HTML-safe templates, cooldown rules, and channel delivery recovery.',
        actions: (
          <div className={ntfStyles.actionRow}>
            <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE}>
              <Button variant="secondary" onClick={handleMarkAllRead}>
                Mark All Read
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE}>
              <Button variant="secondary" onClick={handleProcessOutbox}>
                Sync Outbox Alerts
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_INBOX_MANAGE}>
              <Button variant="primary" onClick={() => setPrefModalOpen(true)}>
                Configure Preferences
              </Button>
            </PermissionGate>
          </div>
        )
      }}
      metrics={[
        { label: 'Unread Inbox Alerts', value: String(unreadCount) },
        { label: 'Active Inbox Items', value: String(inbox.length) },
        { label: 'Notification Templates', value: String(templates.length) },
        {
          label: 'Failed / Dead-Letter',
          value: String(
            deliveries.filter((d) => d.status === 'FAILED' || d.status === 'DEAD_LETTER').length
          )
        }
      ]}
      toolbar={
        <div className={styles.fieldStack}>
          <div className={ntfStyles.tabBar} role="tablist" aria-label="Notification Sections">
            {[
              { id: 'inbox', label: `Inbox (${inbox.length})` },
              { id: 'preferences', label: `Preferences (${preferences.length})` },
              { id: 'templates', label: `Templates & Rules (${templates.length + rules.length})` },
              { id: 'deliveries', label: `Delivery Monitor (${deliveries.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${ntfStyles.tabBtn} ${activeTab === tab.id ? ntfStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'inbox' ? (
            <FilterBar
              searchId="ntf-search-input"
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Search notifications by title or summary..."
              hasActiveFilters={Boolean(searchQuery || categoryFilter || unreadOnly === 'true')}
              onResetFilters={() => {
                setSearchQuery('');
                setCategoryFilter('');
                setUnreadOnly('false');
              }}
              filters={
                <div className={ntfStyles.actionRow}>
                  <SelectInput
                    aria-label="Category Filter"
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  >
                    <option value="">All Categories</option>
                    {NOTIFICATION_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </SelectInput>
                  <SelectInput
                    aria-label="Read State Filter"
                    value={unreadOnly}
                    onChange={(e) => setUnreadOnly(e.target.value)}
                  >
                    <option value="false">All Active</option>
                    <option value="true">Unread Only</option>
                  </SelectInput>
                </div>
              }
            />
          ) : null}
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadCenter}
      isEmpty={
        (activeTab === 'inbox' && inbox.length === 0) ||
        (activeTab === 'preferences' && preferences.length === 0) ||
        (activeTab === 'deliveries' && deliveries.length === 0)
      }
      emptyState={
        <EmptyState
          eyebrow="Notification Engine"
          title="No items in this notification view"
          description="You are caught up cleanly, or adjust filters / process outbox alerts."
        />
      }
    >
      {activeTab === 'inbox' ? (
        <DataTable caption="User notifications inbox" rows={inbox} columns={inboxColumns} />
      ) : null}

      {activeTab === 'preferences' ? (
        <DataTable caption="Channel preferences" rows={preferences} columns={prefColumns} />
      ) : null}

      {activeTab === 'templates' ? (
        <div className={ntfStyles.sectionStack}>
          <section className={ntfStyles.cardBox}>
            <div className={ntfStyles.cardHeader}>
              <h2 className={ntfStyles.cardTitle}>Notification Templates</h2>
              <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_TEMPLATES_MANAGE}>
                <Button size="sm" variant="primary" onClick={() => setTplModalOpen(true)}>
                  + New Template
                </Button>
              </PermissionGate>
            </div>
            <DataTable
              caption="Notification templates"
              rows={templates}
              columns={templateColumns}
            />
          </section>

          <section className={ntfStyles.cardBox}>
            <div className={ntfStyles.cardHeader}>
              <h2 className={ntfStyles.cardTitle}>Event Trigger & Cooldown Rules</h2>
              <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_RULES_MANAGE}>
                <Button size="sm" variant="primary" onClick={() => setRuleModalOpen(true)}>
                  + New Rule
                </Button>
              </PermissionGate>
            </div>
            <DataTable caption="Notification rules" rows={rules} columns={ruleColumns} />
          </section>
        </div>
      ) : null}

      {activeTab === 'deliveries' ? (
        <div className={ntfStyles.sectionStack}>
          <div className={ntfStyles.actionRow}>
            <PermissionGate permission={PERMISSIONS.NOTIFICATIONS_DISPATCH_EXECUTE}>
              <Button size="sm" variant="primary" onClick={handleProcessRetries}>
                Process Due Retries
              </Button>
            </PermissionGate>
          </div>
          <DataTable caption="Channel delivery logs" rows={deliveries} columns={deliveryColumns} />
        </div>
      ) : null}

      {/* Preference Modal */}
      <Modal
        isOpen={prefModalOpen}
        onClose={() => setPrefModalOpen(false)}
        title="Configure Notification Preference"
        subtitle="Mandatory compliance/security alerts remain enabled per organization policy."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setPrefModalOpen(false)}
              disabled={prefSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="ntf-pref-form" variant="primary" loading={prefSubmitting}>
              Save Preference
            </Button>
          </>
        }
      >
        <form id="ntf-pref-form" className={styles.fieldStack} onSubmit={handleSavePref}>
          {prefError ? (
            <ValidationSummary message={prefError.message} details={prefError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="np-cat" label="Category" required>
              <SelectInput
                value={prefForm.category}
                onChange={(e) => setPrefForm({ ...prefForm, category: e.target.value })}
              >
                {NOTIFICATION_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="np-chan" label="Channel" required>
              <SelectInput
                value={prefForm.channel}
                onChange={(e) => setPrefForm({ ...prefForm, channel: e.target.value })}
              >
                {NOTIFICATION_CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="np-enabled" label="State">
              <SelectInput
                value={prefForm.isEnabled}
                onChange={(e) => setPrefForm({ ...prefForm, isEnabled: e.target.value })}
              >
                <option value="true">Enabled</option>
                <option value="false">Muted (unless mandatory)</option>
              </SelectInput>
            </FormField>
            <FormField id="np-digest" label="Digest Mode">
              <SelectInput
                value={prefForm.digestMode}
                onChange={(e) => setPrefForm({ ...prefForm, digestMode: e.target.value })}
              >
                <option value="IMMEDIATE">Immediate</option>
                <option value="HOURLY">Hourly</option>
                <option value="DAILY">Daily</option>
              </SelectInput>
            </FormField>
            <FormField id="np-qh-start" label="Quiet Hours Start (HH:MM)">
              <TextInput
                placeholder="22:00"
                value={prefForm.quietHoursStart}
                onChange={(e) => setPrefForm({ ...prefForm, quietHoursStart: e.target.value })}
              />
            </FormField>
            <FormField id="np-qh-end" label="Quiet Hours End (HH:MM)">
              <TextInput
                placeholder="07:00"
                value={prefForm.quietHoursEnd}
                onChange={(e) => setPrefForm({ ...prefForm, quietHoursEnd: e.target.value })}
              />
            </FormField>
          </div>
        </form>
      </Modal>

      {/* Template Modal */}
      <Modal
        isOpen={tplModalOpen}
        onClose={() => setTplModalOpen(false)}
        title="Publish Notification Template"
        subtitle="Renders safely escaped {{variable}} placeholders."
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setTplModalOpen(false)}
              disabled={tplSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="ntf-tpl-form" variant="primary" loading={tplSubmitting}>
              Save Version
            </Button>
          </>
        }
      >
        <form id="ntf-tpl-form" className={styles.fieldStack} onSubmit={handleCreateTemplate}>
          {tplError ? (
            <ValidationSummary message={tplError.message} details={tplError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="nt-key" label="Template Key" required>
              <TextInput
                placeholder="approval_required_alert"
                value={tplForm.templateKey}
                onChange={(e) => setTplForm({ ...tplForm, templateKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nt-name" label="Template Name" required>
              <TextInput
                value={tplForm.name}
                onChange={(e) => setTplForm({ ...tplForm, name: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nt-event" label="Event Type" required>
              <TextInput
                value={tplForm.eventType}
                onChange={(e) => setTplForm({ ...tplForm, eventType: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nt-sens" label="Sensitivity Level">
              <SelectInput
                value={tplForm.sensitivityLevel}
                onChange={(e) => setTplForm({ ...tplForm, sensitivityLevel: e.target.value })}
              >
                {NOTIFICATION_SENSITIVITY_LEVELS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <FormField id="nt-title" label="Title Template" required>
            <TextInput
              placeholder="Approval needed for {{entityType}}"
              value={tplForm.titleTemplate}
              onChange={(e) => setTplForm({ ...tplForm, titleTemplate: e.target.value })}
              required
            />
          </FormField>
          <FormField id="nt-body" label="Body Template" required>
            <TextArea
              placeholder="Checkpoint {{stepKey}} requires your authorization."
              value={tplForm.bodyTemplate}
              onChange={(e) => setTplForm({ ...tplForm, bodyTemplate: e.target.value })}
              required
            />
          </FormField>
        </form>
      </Modal>

      {/* Rule Modal */}
      <Modal
        isOpen={ruleModalOpen}
        onClose={() => setRuleModalOpen(false)}
        title="Configure Event Trigger Rule"
        subtitle="Connects domain outbox events to templates, cooldowns, and roles."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setRuleModalOpen(false)}
              disabled={ruleSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="ntf-rule-form" variant="primary" loading={ruleSubmitting}>
              Save Rule
            </Button>
          </>
        }
      >
        <form id="ntf-rule-form" className={styles.fieldStack} onSubmit={handleCreateRule}>
          {ruleError ? (
            <ValidationSummary message={ruleError.message} details={ruleError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="nr-key" label="Rule Key" required>
              <TextInput
                placeholder="po_approval_rule"
                value={ruleForm.ruleKey}
                onChange={(e) => setRuleForm({ ...ruleForm, ruleKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nr-name" label="Rule Name" required>
              <TextInput
                value={ruleForm.name}
                onChange={(e) => setRuleForm({ ...ruleForm, name: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nr-ev" label="Event Type" required>
              <TextInput
                value={ruleForm.eventType}
                onChange={(e) => setRuleForm({ ...ruleForm, eventType: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nr-tpl" label="Template Key" required>
              <TextInput
                value={ruleForm.templateKey}
                onChange={(e) => setRuleForm({ ...ruleForm, templateKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="nr-sev" label="Severity">
              <SelectInput
                value={ruleForm.severity}
                onChange={(e) => setRuleForm({ ...ruleForm, severity: e.target.value })}
              >
                {NOTIFICATION_SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="nr-pri" label="Priority">
              <SelectInput
                value={ruleForm.priority}
                onChange={(e) => setRuleForm({ ...ruleForm, priority: e.target.value })}
              >
                {NOTIFICATION_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="nr-cd" label="Cooldown Seconds">
              <TextInput
                type="number"
                value={ruleForm.cooldownSeconds}
                onChange={(e) => setRuleForm({ ...ruleForm, cooldownSeconds: e.target.value })}
              />
            </FormField>
            <FormField id="nr-mand" label="Mandatory Compliance">
              <SelectInput
                value={ruleForm.isMandatory}
                onChange={(e) => setRuleForm({ ...ruleForm, isMandatory: e.target.value })}
              >
                <option value="false">Optional (User Preference)</option>
                <option value="true">Mandatory (Non-Mutable)</option>
              </SelectInput>
            </FormField>
          </div>
          <FormField id="nr-roles" label="Recipient Role Codes (comma-separated)">
            <TextInput
              value={ruleForm.recipientRolesCsv}
              onChange={(e) => setRuleForm({ ...ruleForm, recipientRolesCsv: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function NotificationsPage() {
  return (
    <RouteAccessGuard anyPermissions={[PERMISSIONS.NOTIFICATIONS_INBOX_VIEW]}>
      <NotificationCenterBody />
    </RouteAccessGuard>
  );
}
