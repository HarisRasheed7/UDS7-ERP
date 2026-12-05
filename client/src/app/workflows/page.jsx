'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  Drawer,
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
import { workflowService } from '../../services';
import wfStyles from './workflows.module.css';
import styles from '../workspace.module.css';

const { APPROVAL_MODES, PERMISSIONS, WORKFLOW_ENTITY_TYPES } = shared;

function toneForStatus(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
    case 'COMPLETED':
    case 'PUBLISHED':
    case 'ACTIVE':
      return 'success';
    case 'PENDING':
    case 'PENDING_APPROVAL':
    case 'WAITING':
      return 'warning';
    case 'REJECTED':
    case 'CANCELLED':
    case 'REVOKED':
    case 'EXPIRED':
      return 'danger';
    default:
      return 'neutral';
  }
}

function WorkflowWorkspaceBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('approvals');
  const [searchQuery, setSearchQuery] = useState('');
  const [inboxScope, setInboxScope] = useState('MINE');

  const [approvals, setApprovals] = useState([]);
  const [instances, setInstances] = useState([]);
  const [definitions, setDefinitions] = useState([]);
  const [delegations, setDelegations] = useState([]);
  const [limits, setLimits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Decision Modal
  const [decisionTarget, setDecisionTarget] = useState(null);
  const [decisionType, setDecisionType] = useState('APPROVE');
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionComment, setDecisionComment] = useState('');
  const [decisionSubmitting, setDecisionSubmitting] = useState(false);
  const [decisionError, setDecisionError] = useState(null);

  // Start Instance Modal
  const [startModalOpen, setStartModalOpen] = useState(false);
  const [startForm, setStartForm] = useState({
    entityType: 'PURCHASE_ORDER',
    workflowKey: '',
    referenceCode: '',
    title: '',
    amount: '25000',
    currency: 'USD',
    autoTransitionKey: 'submit'
  });
  const [startSubmitting, setStartSubmitting] = useState(false);
  const [startError, setStartError] = useState(null);

  // Create Workflow Definition Modal
  const [defModalOpen, setDefModalOpen] = useState(false);
  const [defForm, setDefForm] = useState({
    workflowKey: '',
    name: '',
    entityType: 'PURCHASE_ORDER',
    approvalMode: 'SEQUENTIAL',
    quorumRequired: '1',
    roleCode: 'FINANCE_MANAGER',
    slaHours: '48',
    enforceMakerChecker: 'true'
  });
  const [defSubmitting, setDefSubmitting] = useState(false);
  const [defError, setDefError] = useState(null);

  // Delegation Modal
  const [delModalOpen, setDelModalOpen] = useState(false);
  const [delForm, setDelForm] = useState({
    delegateUserId: '',
    scopeType: 'ORGANIZATION',
    maxAmount: '',
    hoursValid: '72',
    reason: ''
  });
  const [delSubmitting, setDelSubmitting] = useState(false);
  const [delError, setDelError] = useState(null);

  // Authority Limit Modal
  const [limitModalOpen, setLimitModalOpen] = useState(false);
  const [limitForm, setLimitForm] = useState({
    subjectType: 'ROLE',
    roleCode: 'FINANCE_MANAGER',
    userId: '',
    entityType: 'ALL',
    currency: 'USD',
    maxAmount: '100000'
  });
  const [limitSubmitting, setLimitSubmitting] = useState(false);
  const [limitError, setLimitError] = useState(null);

  // Instance Detail Drawer
  const [drawerDetail, setDrawerDetail] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [transitionSubmitting, setTransitionSubmitting] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [appRes, instRes, defRes, delRes, limRes] = await Promise.all([
        workflowService.listApprovals({ scope: inboxScope }),
        workflowService.listInstances(),
        workflowService.listDefinitions(),
        workflowService.listDelegations(),
        workflowService.listLimits()
      ]);
      setApprovals(appRes.data?.approvals || []);
      setInstances(instRes.data?.instances || []);
      setDefinitions(defRes.data?.definitions || []);
      setDelegations(delRes.data?.delegations || []);
      setLimits(limRes.data?.limits || []);
    } catch (err) {
      setError(err.message || 'Unable to load workflow and approvals workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, inboxScope]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  async function handleInspectInstance(instanceId) {
    try {
      const res = await workflowService.getInstanceDetail(instanceId);
      setDrawerDetail(res.data || null);
      setDrawerOpen(true);
    } catch (err) {
      notify.error('Load failed', err.message || 'Could not load workflow instance detail.');
    }
  }

  async function handleSubmitDecision(event) {
    event.preventDefault();
    if (!decisionTarget) return;
    setDecisionSubmitting(true);
    setDecisionError(null);
    try {
      const idempotencyKey = `wf-dec-${decisionTarget.id}-${decisionType}-${Date.now()}`;
      await workflowService.decideApproval(
        decisionTarget.id,
        {
          decision: decisionType,
          reason: decisionReason.trim() || null,
          comment: decisionComment.trim() || null
        },
        { idempotencyKey }
      );
      notify.success('Decision recorded', `${decisionType} applied to ${decisionTarget.step_key}.`);
      setDecisionTarget(null);
      setDecisionReason('');
      setDecisionComment('');
      await loadWorkspace();
    } catch (err) {
      setDecisionError({
        message: err.message || 'Approval decision blocked.',
        details: err.details || []
      });
    } finally {
      setDecisionSubmitting(false);
    }
  }

  async function handleProcessEscalations() {
    try {
      const res = await workflowService.processEscalations();
      const count = res.data?.processedCount || 0;
      notify.success('SLA check complete', `Processed ${count} overdue approval task(s).`);
      await loadWorkspace();
    } catch (err) {
      notify.error('Escalation sweep failed', err.message);
    }
  }

  async function handleStartInstance(event) {
    event.preventDefault();
    setStartSubmitting(true);
    setStartError(null);
    try {
      const generatedEntityId = crypto.randomUUID();
      await workflowService.startInstance({
        entityType: startForm.entityType,
        entityId: generatedEntityId,
        workflowKey: startForm.workflowKey.trim() || undefined,
        referenceCode: startForm.referenceCode.trim() || undefined,
        title: startForm.title.trim() || `${startForm.entityType} Workflow`,
        amount: startForm.amount ? Number(startForm.amount) : undefined,
        currency: startForm.currency.trim().toUpperCase() || 'USD',
        autoTransitionKey: startForm.autoTransitionKey.trim() || undefined
      });
      notify.success('Workflow started', `Initialized workflow for ${startForm.entityType}.`);
      setStartModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setStartError({
        message: err.message || 'Unable to start workflow instance.',
        details: err.details || []
      });
    } finally {
      setStartSubmitting(false);
    }
  }

  async function handleCreateDefinition(event) {
    event.preventDefault();
    setDefSubmitting(true);
    setDefError(null);
    try {
      await workflowService.createDefinition({
        workflowKey: defForm.workflowKey.trim().toLowerCase(),
        name: defForm.name.trim(),
        entityType: defForm.entityType,
        initialState: 'DRAFT',
        enforceMakerChecker: defForm.enforceMakerChecker === 'true',
        publishImmediately: true,
        states: [
          { key: 'DRAFT', label: 'Draft', category: 'INITIAL', editableByInitiator: true },
          { key: 'PENDING_APPROVAL', label: 'Pending Approval', category: 'APPROVAL' },
          { key: 'APPROVED', label: 'Approved', category: 'TERMINAL_SUCCESS', isTerminal: true },
          {
            key: 'RETURNED',
            label: 'Returned for Correction',
            category: 'RETURNED',
            editableByInitiator: true
          },
          { key: 'REJECTED', label: 'Rejected', category: 'TERMINAL_NEGATIVE', isTerminal: true }
        ],
        transitions: [
          {
            key: 'submit',
            label: 'Submit for Approval',
            fromState: 'DRAFT',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'default_approval_rule'
          },
          {
            key: 'resubmit',
            label: 'Resubmit Corrected Record',
            fromState: 'RETURNED',
            toState: 'PENDING_APPROVAL',
            requiresApproval: true,
            approvalRuleKey: 'default_approval_rule'
          }
        ],
        approvalRules: [
          {
            ruleKey: 'default_approval_rule',
            name: 'Standard Governance Approval',
            targetTransitionKey: 'submit',
            approvalMode: defForm.approvalMode,
            quorumRequired: Number(defForm.quorumRequired || 1),
            approvedNextState: 'APPROVED',
            rejectedNextState: 'REJECTED',
            returnedNextState: 'RETURNED',
            requireCommentOnReject: true,
            steps: [
              {
                stepKey: 'primary_review',
                levelNumber: 1,
                assignmentType: 'ROLE',
                roleCode: defForm.roleCode.trim() || 'FINANCE_MANAGER',
                slaHours: Number(defForm.slaHours || 48),
                timeoutAction: 'ESCALATE',
                escalateToRoleCode: 'ORG_ADMIN'
              }
            ]
          }
        ]
      });
      notify.success('Workflow published', `Published "${defForm.name.trim()}" (v1).`);
      setDefModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setDefError({
        message: err.message || 'Unable to create workflow definition.',
        details: err.details || []
      });
    } finally {
      setDefSubmitting(false);
    }
  }

  async function handleCreateDelegation(event) {
    event.preventDefault();
    setDelSubmitting(true);
    setDelError(null);
    try {
      const now = new Date();
      const ends = new Date(now.getTime() + Number(delForm.hoursValid || 72) * 3600 * 1000);
      await workflowService.createDelegation({
        delegateUserId: delForm.delegateUserId.trim(),
        scopeType: delForm.scopeType,
        maxAmount: delForm.maxAmount ? Number(delForm.maxAmount) : null,
        startsAt: now.toISOString(),
        endsAt: ends.toISOString(),
        reason: delForm.reason.trim()
      });
      notify.success('Delegation active', 'Time-bounded approval delegation recorded cleanly.');
      setDelModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setDelError({
        message: err.message || 'Failed to create delegation.',
        details: err.details || []
      });
    } finally {
      setDelSubmitting(false);
    }
  }

  async function handleUpsertLimit(event) {
    event.preventDefault();
    setLimitSubmitting(true);
    setLimitError(null);
    try {
      await workflowService.upsertLimit({
        subjectType: limitForm.subjectType,
        roleCode: limitForm.subjectType === 'ROLE' ? limitForm.roleCode.trim() : null,
        userId: limitForm.subjectType === 'USER' ? limitForm.userId.trim() : null,
        entityType: limitForm.entityType,
        currency: limitForm.currency.trim().toUpperCase() || 'USD',
        maxAmount: Number(limitForm.maxAmount)
      });
      notify.success('Authority limit saved', 'Approval threshold updated.');
      setLimitModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setLimitError({
        message: err.message || 'Failed to save limit.',
        details: err.details || []
      });
    } finally {
      setLimitSubmitting(false);
    }
  }

  async function handleDrawerTransition(transitionKey) {
    if (!drawerDetail?.instance) return;
    setTransitionSubmitting(true);
    try {
      await workflowService.transitionInstance(
        drawerDetail.instance.id,
        { transitionKey },
        { ifMatch: drawerDetail.etag }
      );
      notify.success('Transition executed', `Applied "${transitionKey}".`);
      await handleInspectInstance(drawerDetail.instance.id);
      await loadWorkspace();
    } catch (err) {
      notify.error('Transition blocked', err.message || 'Unable to apply workflow transition.');
    } finally {
      setTransitionSubmitting(false);
    }
  }

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredApprovals = approvals.filter((item) => {
    if (!normalizedSearch) return true;
    return (
      String(item.entity_type || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(item.reference_code || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(item.step_key || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(item.assigned_role_code || '')
        .toLowerCase()
        .includes(normalizedSearch)
    );
  });

  const filteredInstances = instances.filter((inst) => {
    if (!normalizedSearch) return true;
    return (
      String(inst.workflow_key || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(inst.entity_type || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(inst.reference_code || '')
        .toLowerCase()
        .includes(normalizedSearch) ||
      String(inst.current_state || '')
        .toLowerCase()
        .includes(normalizedSearch)
    );
  });

  const approvalColumns = [
    {
      key: 'step_key',
      label: 'Checkpoint',
      render: (row) => (
        <div>
          <strong>{row.title || row.reference_code || row.entity_type}</strong>
          <div className={styles.mono}>
            {row.step_key} · Level {row.level_number} ({row.approval_mode})
          </div>
        </div>
      )
    },
    {
      key: 'assignee',
      label: 'Assignee',
      render: (row) => row.assigned_role_code || row.assigned_user_id || row.assigned_type
    },
    {
      key: 'amount',
      label: 'Amount',
      render: (row) =>
        row.amount !== null ? `${row.currency} ${Number(row.amount).toLocaleString()}` : '—'
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForStatus(row.status)} />
    },
    {
      key: 'actions',
      label: 'Decision',
      render: (row) => (
        <div className={wfStyles.actionRow}>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => handleInspectInstance(row.workflow_instance_id)}
          >
            History
          </Button>
          {row.status === 'PENDING' ? (
            <PermissionGate permission={PERMISSIONS.WORKFLOW_APPROVALS_DECIDE}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setDecisionTarget(row);
                  setDecisionType('APPROVE');
                  setDecisionError(null);
                }}
              >
                Decide
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  const instanceColumns = [
    {
      key: 'workflow_key',
      label: 'Workflow & Record',
      render: (row) => (
        <div>
          <strong>{row.title || row.reference_code || row.entity_id}</strong>
          <div className={styles.mono}>
            {row.workflow_key} · v{row.version_number} · {row.entity_type}
          </div>
        </div>
      )
    },
    {
      key: 'current_state',
      label: 'State',
      render: (row) => <StatusBadge label={row.current_state} tone={toneForStatus(row.status)} />
    },
    {
      key: 'amount',
      label: 'Value',
      render: (row) =>
        row.amount !== null ? `${row.currency} ${Number(row.amount).toLocaleString()}` : '—'
    },
    {
      key: 'status',
      label: 'Lifecycle',
      render: (row) => <StatusBadge label={row.status} tone={toneForStatus(row.status)} />
    },
    {
      key: 'inspect',
      label: 'Audit & Controls',
      render: (row) => (
        <Button size="sm" variant="secondary" onClick={() => handleInspectInstance(row.id)}>
          Inspect Timeline
        </Button>
      )
    }
  ];

  const definitionColumns = [
    {
      key: 'workflow_key',
      label: 'Workflow Definition',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <div className={styles.mono}>
            {row.workflow_key} ({row.entity_type})
          </div>
        </div>
      )
    },
    {
      key: 'active_version_number',
      label: 'Active Version',
      render: (row) =>
        row.active_version_number ? `v${row.active_version_number}` : 'Unpublished Draft'
    },
    {
      key: 'makerChecker',
      label: 'Maker-Checker',
      render: (row) => (row.enforce_maker_checker !== false ? 'Enforced' : 'Disabled')
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForStatus(row.status)} />
    }
  ];

  const delegationColumns = [
    {
      key: 'delegate_user_id',
      label: 'Delegate User ID',
      render: (row) => <span className={styles.mono}>{row.delegate_user_id}</span>
    },
    {
      key: 'scope_type',
      label: 'Scope',
      render: (row) =>
        `${row.scope_type}${row.max_amount ? ` (<= ${row.currency} ${row.max_amount})` : ''}`
    },
    {
      key: 'ends_at',
      label: 'Expires',
      render: (row) => new Date(row.ends_at).toLocaleString()
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForStatus(row.status)} />
    },
    {
      key: 'action',
      label: 'Actions',
      render: (row) =>
        row.status === 'ACTIVE' ? (
          <PermissionGate permission={PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE}>
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                await workflowService.revokeDelegation(row.id);
                notify.success('Delegation revoked');
                await loadWorkspace();
              }}
            >
              Revoke
            </Button>
          </PermissionGate>
        ) : null
    }
  ];

  const limitColumns = [
    {
      key: 'subject',
      label: 'Subject',
      render: (row) => `${row.subject_type}: ${row.role_code || row.user_id}`
    },
    { key: 'entity_type', label: 'Entity Scope' },
    {
      key: 'max_amount',
      label: 'Authority Cap',
      render: (row) => `${row.currency} ${Number(row.max_amount).toLocaleString()}`
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForStatus(row.status)} />
    }
  ];

  return (
    <ListWorkspaceTemplate
      header={{
        eyebrow: 'Process Governance',
        title: 'Workflow & Approval Engine',
        subtitle:
          'Manage approval checkpoints, version-pinned state machines, maker-checker rules, delegations, and monetary authority limits.',
        actions: (
          <div className={wfStyles.actionRow}>
            <PermissionGate permission={PERMISSIONS.WORKFLOW_APPROVALS_ESCALATE}>
              <Button variant="secondary" onClick={handleProcessEscalations}>
                Process Due Escalations
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.WORKFLOW_INSTANCES_START}>
              <Button variant="secondary" onClick={() => setStartModalOpen(true)}>
                Start Workflow
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.WORKFLOW_DEFINITIONS_MANAGE}>
              <Button variant="primary" onClick={() => setDefModalOpen(true)}>
                + New Workflow Definition
              </Button>
            </PermissionGate>
          </div>
        )
      }}
      metrics={[
        {
          label: 'Pending Inbox Tasks',
          value: String(approvals.filter((a) => a.status === 'PENDING').length)
        },
        {
          label: 'Active Instances',
          value: String(
            instances.filter((i) => i.status === 'PENDING_APPROVAL' || i.status === 'ACTIVE').length
          )
        },
        {
          label: 'Published Workflows',
          value: String(definitions.filter((d) => Boolean(d.active_version_id)).length)
        },
        {
          label: 'Active Delegations',
          value: String(delegations.filter((d) => d.status === 'ACTIVE').length)
        }
      ]}
      toolbar={
        <div className={styles.fieldStack}>
          <div className={wfStyles.tabBar} role="tablist" aria-label="Workflow Workspace Sections">
            {[
              { id: 'approvals', label: `Approvals Inbox (${approvals.length})` },
              { id: 'instances', label: `Workflow Instances (${instances.length})` },
              { id: 'definitions', label: `Definitions (${definitions.length})` },
              { id: 'governance', label: 'Delegations & Limits' }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${wfStyles.tabBtn} ${activeTab === tab.id ? wfStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <FilterBar
            searchId="wf-search-input"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search by workflow key, entity, reference code, or state..."
            hasActiveFilters={Boolean(searchQuery || inboxScope !== 'MINE')}
            onResetFilters={() => {
              setSearchQuery('');
              setInboxScope('MINE');
            }}
            filters={
              activeTab === 'approvals' ? (
                <SelectInput
                  aria-label="Inbox Scope"
                  value={inboxScope}
                  onChange={(e) => setInboxScope(e.target.value)}
                >
                  <option value="MINE">My Actionable Approvals</option>
                  <option value="ALL">All Tenant Approvals</option>
                </SelectInput>
              ) : null
            }
          />
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadWorkspace}
      isEmpty={
        (activeTab === 'approvals' && filteredApprovals.length === 0) ||
        (activeTab === 'instances' && filteredInstances.length === 0) ||
        (activeTab === 'definitions' && definitions.length === 0)
      }
      emptyState={
        <EmptyState
          eyebrow="Workflow Engine"
          title="No workflow records match this view"
          description="Create a workflow definition, start an instance, or inspect all tenant approvals cleanly."
        />
      }
    >
      {activeTab === 'approvals' ? (
        <DataTable
          caption="Approval inbox checkpoints"
          rows={filteredApprovals}
          columns={approvalColumns}
        />
      ) : null}
      {activeTab === 'instances' ? (
        <DataTable
          caption="Workflow instances"
          rows={filteredInstances}
          columns={instanceColumns}
        />
      ) : null}
      {activeTab === 'definitions' ? (
        <DataTable caption="Workflow definitions" rows={definitions} columns={definitionColumns} />
      ) : null}
      {activeTab === 'governance' ? (
        <div className={wfStyles.sectionGrid}>
          <section className={wfStyles.panelCard}>
            <div className={wfStyles.panelHeader}>
              <h2 className={wfStyles.panelTitle}>Time-Bounded Approval Delegations</h2>
              <PermissionGate permission={PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE}>
                <Button size="sm" variant="primary" onClick={() => setDelModalOpen(true)}>
                  + Add Delegation
                </Button>
              </PermissionGate>
            </div>
            <DataTable
              caption="Approval delegations"
              rows={delegations}
              columns={delegationColumns}
            />
          </section>

          <section className={wfStyles.panelCard}>
            <div className={wfStyles.panelHeader}>
              <h2 className={wfStyles.panelTitle}>Approval Authority Limits</h2>
              <PermissionGate permission={PERMISSIONS.WORKFLOW_LIMITS_MANAGE}>
                <Button size="sm" variant="primary" onClick={() => setLimitModalOpen(true)}>
                  + Configure Limit
                </Button>
              </PermissionGate>
            </div>
            <DataTable caption="Authority limits" rows={limits} columns={limitColumns} />
          </section>
        </div>
      ) : null}

      {/* Decide Approval Modal */}
      <Modal
        isOpen={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        title="Record Approval Decision"
        subtitle={
          decisionTarget
            ? `Checkpoint ${decisionTarget.step_key} (Level ${decisionTarget.level_number})`
            : ''
        }
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDecisionTarget(null)}
              disabled={decisionSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="wf-decide-form"
              variant="primary"
              loading={decisionSubmitting}
            >
              Confirm Decision
            </Button>
          </>
        }
      >
        <form id="wf-decide-form" className={styles.fieldStack} onSubmit={handleSubmitDecision}>
          {decisionError ? (
            <ValidationSummary message={decisionError.message} details={decisionError.details} />
          ) : null}
          <FormField id="wf-decision-type" label="Decision Action" required>
            <SelectInput value={decisionType} onChange={(e) => setDecisionType(e.target.value)}>
              <option value="APPROVE">Approve</option>
              <option value="RETURN">Return for Correction</option>
              <option value="REJECT">Reject</option>
            </SelectInput>
          </FormField>
          <FormField id="wf-decision-reason" label="Reason" required={decisionType !== 'APPROVE'}>
            <TextInput
              placeholder="Audit reason for approval decision"
              value={decisionReason}
              onChange={(e) => setDecisionReason(e.target.value)}
              required={decisionType !== 'APPROVE'}
            />
          </FormField>
          <FormField id="wf-decision-comment" label="Reviewer Comment">
            <TextArea
              placeholder="Optional supporting notes..."
              value={decisionComment}
              onChange={(e) => setDecisionComment(e.target.value)}
            />
          </FormField>
        </form>
      </Modal>

      {/* Start Workflow Instance Modal */}
      <Modal
        isOpen={startModalOpen}
        onClose={() => setStartModalOpen(false)}
        title="Start Workflow Instance"
        subtitle="Binds a record cleanly to the active published workflow version."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setStartModalOpen(false)}
              disabled={startSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="wf-start-form" variant="primary" loading={startSubmitting}>
              Start Instance
            </Button>
          </>
        }
      >
        <form id="wf-start-form" className={styles.fieldStack} onSubmit={handleStartInstance}>
          {startError ? (
            <ValidationSummary message={startError.message} details={startError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="wfs-entity" label="Entity Type" required>
              <SelectInput
                value={startForm.entityType}
                onChange={(e) => setStartForm({ ...startForm, entityType: e.target.value })}
              >
                {WORKFLOW_ENTITY_TYPES.map((et) => (
                  <option key={et} value={et}>
                    {et}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="wfs-key" label="Workflow Key (optional)">
              <TextInput
                placeholder="Uses published default if blank"
                value={startForm.workflowKey}
                onChange={(e) => setStartForm({ ...startForm, workflowKey: e.target.value })}
              />
            </FormField>
            <FormField id="wfs-ref" label="Reference Code">
              <TextInput
                placeholder="e.g. PO-2026-0001"
                value={startForm.referenceCode}
                onChange={(e) => setStartForm({ ...startForm, referenceCode: e.target.value })}
              />
            </FormField>
            <FormField id="wfs-amount" label="Amount">
              <TextInput
                type="number"
                value={startForm.amount}
                onChange={(e) => setStartForm({ ...startForm, amount: e.target.value })}
              />
            </FormField>
            <FormField id="wfs-currency" label="Currency">
              <TextInput
                value={startForm.currency}
                onChange={(e) => setStartForm({ ...startForm, currency: e.target.value })}
              />
            </FormField>
            <FormField id="wfs-transition" label="Initial Auto-Transition">
              <TextInput
                placeholder="submit"
                value={startForm.autoTransitionKey}
                onChange={(e) => setStartForm({ ...startForm, autoTransitionKey: e.target.value })}
              />
            </FormField>
          </div>
          <FormField id="wfs-title" label="Record Title">
            <TextInput
              placeholder="Descriptive workflow subject"
              value={startForm.title}
              onChange={(e) => setStartForm({ ...startForm, title: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      {/* Create Definition Modal */}
      <Modal
        isOpen={defModalOpen}
        onClose={() => setDefModalOpen(false)}
        title="Define Governance Workflow"
        subtitle="Publishes a versioned state machine with maker-checker enforcement."
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDefModalOpen(false)}
              disabled={defSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="wf-def-form" variant="primary" loading={defSubmitting}>
              Create & Publish v1
            </Button>
          </>
        }
      >
        <form id="wf-def-form" className={styles.fieldStack} onSubmit={handleCreateDefinition}>
          {defError ? (
            <ValidationSummary message={defError.message} details={defError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="wfd-key" label="Workflow Key" required>
              <TextInput
                placeholder="e.g. po_standard_approval"
                value={defForm.workflowKey}
                onChange={(e) => setDefForm({ ...defForm, workflowKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="wfd-name" label="Workflow Name" required>
              <TextInput
                placeholder="e.g. Purchase Order Approval"
                value={defForm.name}
                onChange={(e) => setDefForm({ ...defForm, name: e.target.value })}
                required
              />
            </FormField>
            <FormField id="wfd-entity" label="Target Entity" required>
              <SelectInput
                value={defForm.entityType}
                onChange={(e) => setDefForm({ ...defForm, entityType: e.target.value })}
              >
                {WORKFLOW_ENTITY_TYPES.map((et) => (
                  <option key={et} value={et}>
                    {et}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="wfd-mode" label="Approval Mode">
              <SelectInput
                value={defForm.approvalMode}
                onChange={(e) => setDefForm({ ...defForm, approvalMode: e.target.value })}
              >
                {APPROVAL_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="wfd-role" label="Approver Role Code" required>
              <TextInput
                value={defForm.roleCode}
                onChange={(e) => setDefForm({ ...defForm, roleCode: e.target.value })}
                required
              />
            </FormField>
            <FormField id="wfd-sla" label="SLA Hours">
              <TextInput
                type="number"
                value={defForm.slaHours}
                onChange={(e) => setDefForm({ ...defForm, slaHours: e.target.value })}
              />
            </FormField>
          </div>
        </form>
      </Modal>

      {/* Delegation Modal */}
      <Modal
        isOpen={delModalOpen}
        onClose={() => setDelModalOpen(false)}
        title="Configure Time-Bounded Delegation"
        subtitle="Temporarily delegates your eligible approvals without expanding privilege."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setDelModalOpen(false)}
              disabled={delSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="wf-del-form" variant="primary" loading={delSubmitting}>
              Save Delegation
            </Button>
          </>
        }
      >
        <form id="wf-del-form" className={styles.fieldStack} onSubmit={handleCreateDelegation}>
          {delError ? (
            <ValidationSummary message={delError.message} details={delError.details} />
          ) : null}
          <FormField id="wdel-user" label="Delegate User ID (UUID)" required>
            <TextInput
              value={delForm.delegateUserId}
              onChange={(e) => setDelForm({ ...delForm, delegateUserId: e.target.value })}
              required
            />
          </FormField>
          <div className={styles.formGrid}>
            <FormField id="wdel-max" label="Max Amount Cap (optional)">
              <TextInput
                type="number"
                value={delForm.maxAmount}
                onChange={(e) => setDelForm({ ...delForm, maxAmount: e.target.value })}
              />
            </FormField>
            <FormField id="wdel-hours" label="Valid Duration (Hours)" required>
              <TextInput
                type="number"
                value={delForm.hoursValid}
                onChange={(e) => setDelForm({ ...delForm, hoursValid: e.target.value })}
                required
              />
            </FormField>
          </div>
          <FormField id="wdel-reason" label="Reason" required>
            <TextInput
              value={delForm.reason}
              onChange={(e) => setDelForm({ ...delForm, reason: e.target.value })}
              required
            />
          </FormField>
        </form>
      </Modal>

      {/* Limit Modal */}
      <Modal
        isOpen={limitModalOpen}
        onClose={() => setLimitModalOpen(false)}
        title="Configure Approval Authority Limit"
        subtitle="Restricts maximum transaction values an approver role or user may authorize."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setLimitModalOpen(false)}
              disabled={limitSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="wf-limit-form" variant="primary" loading={limitSubmitting}>
              Save Authority Limit
            </Button>
          </>
        }
      >
        <form id="wf-limit-form" className={styles.fieldStack} onSubmit={handleUpsertLimit}>
          {limitError ? (
            <ValidationSummary message={limitError.message} details={limitError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="wlim-subj" label="Subject Type">
              <SelectInput
                value={limitForm.subjectType}
                onChange={(e) => setLimitForm({ ...limitForm, subjectType: e.target.value })}
              >
                <option value="ROLE">Role</option>
                <option value="USER">Specific User</option>
              </SelectInput>
            </FormField>
            {limitForm.subjectType === 'ROLE' ? (
              <FormField id="wlim-role" label="Role Code" required>
                <TextInput
                  value={limitForm.roleCode}
                  onChange={(e) => setLimitForm({ ...limitForm, roleCode: e.target.value })}
                  required
                />
              </FormField>
            ) : (
              <FormField id="wlim-user" label="User UUID" required>
                <TextInput
                  value={limitForm.userId}
                  onChange={(e) => setLimitForm({ ...limitForm, userId: e.target.value })}
                  required
                />
              </FormField>
            )}
            <FormField id="wlim-currency" label="Currency">
              <TextInput
                value={limitForm.currency}
                onChange={(e) => setLimitForm({ ...limitForm, currency: e.target.value })}
              />
            </FormField>
            <FormField id="wlim-amt" label="Maximum Authority Amount" required>
              <TextInput
                type="number"
                value={limitForm.maxAmount}
                onChange={(e) => setLimitForm({ ...limitForm, maxAmount: e.target.value })}
                required
              />
            </FormField>
          </div>
        </form>
      </Modal>

      {/* Instance Timeline & Audit Drawer */}
      <Drawer
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={
          drawerDetail?.instance?.title || drawerDetail?.instance?.workflow_key || 'Workflow Detail'
        }
        subtitle={
          drawerDetail?.instance
            ? `${drawerDetail.instance.entity_type} · Pinned v${drawerDetail.instance.version_number} · State: ${drawerDetail.instance.current_state}`
            : ''
        }
      >
        {drawerDetail ? (
          <div className={wfStyles.sectionGrid}>
            <div className={wfStyles.actionRow}>
              <StatusBadge
                label={drawerDetail.instance.status}
                tone={toneForStatus(drawerDetail.instance.status)}
              />
              {drawerDetail.instance.status === 'ACTIVE' ||
              drawerDetail.instance.status === 'RETURNED' ? (
                <PermissionGate permission={PERMISSIONS.WORKFLOW_INSTANCES_TRANSITION}>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={transitionSubmitting}
                    onClick={() =>
                      handleDrawerTransition(
                        drawerDetail.instance.status === 'RETURNED' ? 'resubmit' : 'submit'
                      )
                    }
                  >
                    {drawerDetail.instance.status === 'RETURNED'
                      ? 'Resubmit for Approval'
                      : 'Submit'}
                  </Button>
                </PermissionGate>
              ) : null}
            </div>

            <section>
              <h3 className={wfStyles.panelTitle}>Approval Checkpoints</h3>
              <ul className={wfStyles.timelineList}>
                {(drawerDetail.approvalRequests || []).map((req) => (
                  <li key={req.id} className={wfStyles.timelineItem}>
                    <strong>
                      {req.step_key} (Level {req.level_number}) — {req.status}
                    </strong>
                    <span className={wfStyles.timelineMeta}>
                      Assignee: {req.assigned_role_code || req.assigned_user_id} · Mode:{' '}
                      {req.approval_mode}
                    </span>
                    {req.decision_reason ? (
                      <span className={wfStyles.timelineMeta}>Reason: {req.decision_reason}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <h3 className={wfStyles.panelTitle}>Immutable Audit Timeline</h3>
              <ul className={wfStyles.timelineList}>
                {(drawerDetail.historyEvents || []).map((ev) => (
                  <li key={ev.id} className={wfStyles.timelineItem}>
                    <strong>
                      {ev.event_type}
                      {ev.to_state ? ` → ${ev.to_state}` : ''}
                    </strong>
                    <span className={wfStyles.timelineMeta}>
                      {new Date(ev.created_at).toLocaleString()}
                      {ev.reason ? ` · ${ev.reason}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        ) : null}
      </Drawer>
    </ListWorkspaceTemplate>
  );
}

export default function WorkflowsPage() {
  return (
    <RouteAccessGuard
      anyPermissions={[
        PERMISSIONS.WORKFLOW_APPROVALS_VIEW,
        PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW,
        PERMISSIONS.WORKFLOW_INSTANCES_VIEW
      ]}
    >
      <WorkflowWorkspaceBody />
    </RouteAccessGuard>
  );
}
