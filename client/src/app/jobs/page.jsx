'use client';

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
import { jobService } from '../../services';
import styles from '../workspace.module.css';
import jobStyles from './jobs.module.css';

const { JOB_QUEUES, PERMISSIONS } = shared;

const LIFECYCLE_STATUSES = Object.freeze([
  'QUEUED',
  'RUNNING',
  'RETRY_SCHEDULED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
  'DEAD_LETTER'
]);

function toneForJobStatus(status) {
  switch (String(status || '').toUpperCase()) {
    case 'COMPLETED':
    case 'ACTIVE':
    case 'SUCCEEDED':
    case 'RESOLVED':
      return 'success';
    case 'RUNNING':
    case 'REQUEUED':
      return 'info';
    case 'RETRY_SCHEDULED':
    case 'PAUSED':
    case 'SKIPPED':
      return 'warning';
    case 'FAILED':
    case 'DEAD_LETTER':
    case 'OPEN':
    case 'TIMED_OUT':
      return 'danger';
    default:
      return 'neutral';
  }
}

function JobsOperationsBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('jobs');
  const [queueFilter, setQueueFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [metrics, setMetrics] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [deadLetters, setDeadLetters] = useState([]);
  const [registry, setRegistry] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Detail modal
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailData, setDetailData] = useState(null);

  // Enqueue modal
  const [enqueueModalOpen, setEnqueueModalOpen] = useState(false);
  const [enqueueForm, setEnqueueForm] = useState({
    jobType: 'consistency.ledger.check',
    queueName: '',
    priority: '50',
    idempotencyKey: '',
    payloadJson: '{}'
  });
  const [enqueueSubmitting, setEnqueueSubmitting] = useState(false);
  const [enqueueError, setEnqueueError] = useState(null);

  // Schedule modal
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleForm, setScheduleForm] = useState({
    scheduleKey: '',
    name: '',
    jobType: 'consistency.ledger.check',
    intervalSeconds: '300',
    cronExpression: '',
    payloadJson: '{}'
  });
  const [scheduleSubmitting, setScheduleSubmitting] = useState(false);
  const [scheduleError, setScheduleError] = useState(null);

  const loadWorkspace = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [metricsRes, jobsRes, regRes, schedRes, dlqRes] = await Promise.allSettled([
        jobService.getJobMetrics(),
        jobService.listJobs({
          queueName: queueFilter || undefined,
          status: statusFilter || undefined,
          pageSize: 50
        }),
        jobService.listJobRegistry(),
        jobService.listJobSchedules(),
        jobService.listDeadLetters({ pageSize: 50 })
      ]);

      if (metricsRes.status === 'fulfilled') setMetrics(metricsRes.value.data || null);
      if (jobsRes.status === 'fulfilled') setJobs(jobsRes.value.data || []);
      if (regRes.status === 'fulfilled') setRegistry(regRes.value.data?.items || []);
      if (schedRes.status === 'fulfilled') setSchedules(schedRes.value.data?.items || []);
      if (dlqRes.status === 'fulfilled') setDeadLetters(dlqRes.value.data || []);

      if (jobsRes.status === 'rejected') {
        setError(jobsRes.reason?.message || 'Unable to load background job queue.');
      }
    } catch (err) {
      setError(err.message || 'Unable to load background jobs workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, queueFilter, statusFilter]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  async function handleInspectJob(jobId) {
    try {
      const res = await jobService.getJobDetail(jobId);
      setDetailData(res.data || null);
      setDetailModalOpen(true);
    } catch (err) {
      notify.error('Could not load job detail', err.message);
    }
  }

  async function handleRunWorkerCycle() {
    try {
      const res = await jobService.processWorkerBatch({
        limit: 25,
        reclaimStaleLeases: true,
        includeDueSchedules: true,
        promoteOutbox: true
      });
      const summary = res.data || {};
      notify.success(
        'Worker batch completed',
        `Processed ${summary.processedCount || 0} job(s), triggered ${summary.schedulesTriggered || 0} schedule(s), reclaimed ${summary.reclaimedCount || 0} lease(s).`
      );
      await loadWorkspace();
    } catch (err) {
      notify.error('Worker execution failed', err.message);
    }
  }

  async function handleCancelJob(jobId) {
    try {
      await jobService.cancelJob(jobId, { reason: 'Cancelled from Background Jobs console' });
      notify.success('Job cancellation updated');
      await loadWorkspace();
    } catch (err) {
      notify.error('Cancellation failed', err.message);
    }
  }

  async function handleRetryJob(jobId) {
    try {
      await jobService.retryJob(jobId, { note: 'Manual requeue triggered from Jobs UI' });
      notify.success('Job requeued safely (applied effect locks preserved)');
      await loadWorkspace();
    } catch (err) {
      notify.error('Retry failed', err.message);
    }
  }

  async function handleResolveDeadLetter(dlqId, action) {
    try {
      await jobService.resolveDeadLetter(dlqId, {
        action,
        note: `Operator action: ${action}`
      });
      notify.success(`Dead-letter ${action.toLowerCase()} completed`);
      await loadWorkspace();
    } catch (err) {
      notify.error('Dead-letter triage failed', err.message);
    }
  }

  async function handleToggleSchedule(scheduleRow) {
    const nextStatus = scheduleRow.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      await jobService.updateJobScheduleStatus(scheduleRow.id, { status: nextStatus });
      notify.success(`Schedule marked ${nextStatus}`);
      await loadWorkspace();
    } catch (err) {
      notify.error('Schedule update failed', err.message);
    }
  }

  async function handleEnqueueSubmit(event) {
    event.preventDefault();
    setEnqueueSubmitting(true);
    setEnqueueError(null);
    try {
      let parsedPayload = {};
      if (enqueueForm.payloadJson.trim()) {
        parsedPayload = JSON.parse(enqueueForm.payloadJson);
      }
      const res = await jobService.enqueueJob({
        jobType: enqueueForm.jobType,
        queueName: enqueueForm.queueName || undefined,
        priority: Number(enqueueForm.priority || 50),
        idempotencyKey: enqueueForm.idempotencyKey.trim() || undefined,
        payload: parsedPayload
      });
      notify.success(
        res.data?.replayed ? 'Existing idempotent job returned' : 'Background job queued',
        `Job ID: ${res.data?.jobId} (status: ${res.data?.status})`
      );
      setEnqueueModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setEnqueueError({
        message: err.message || 'Unable to enqueue job.',
        details: err.details || []
      });
    } finally {
      setEnqueueSubmitting(false);
    }
  }

  async function handleScheduleSubmit(event) {
    event.preventDefault();
    setScheduleSubmitting(true);
    setScheduleError(null);
    try {
      let parsedPayload = {};
      if (scheduleForm.payloadJson.trim()) {
        parsedPayload = JSON.parse(scheduleForm.payloadJson);
      }
      await jobService.createJobSchedule({
        scheduleKey: scheduleForm.scheduleKey.trim(),
        name: scheduleForm.name.trim(),
        jobType: scheduleForm.jobType,
        intervalSeconds: scheduleForm.cronExpression.trim()
          ? null
          : Number(scheduleForm.intervalSeconds || 300),
        cronExpression: scheduleForm.cronExpression.trim() || null,
        payload: parsedPayload
      });
      notify.success('Recurring schedule created');
      setScheduleModalOpen(false);
      await loadWorkspace();
    } catch (err) {
      setScheduleError({
        message: err.message || 'Unable to create job schedule.',
        details: err.details || []
      });
    } finally {
      setScheduleSubmitting(false);
    }
  }

  const jobColumns = [
    {
      key: 'jobType',
      label: 'Job & Identity',
      render: (row) => (
        <div>
          <strong>{row.jobType}</strong>
          <div className={styles.mono}>
            {row.queueName} · {row.serviceIdentity} · Attempts {row.attemptCount}/{row.maxAttempts}
          </div>
        </div>
      )
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} tone={toneForJobStatus(row.status)} />
    },
    {
      key: 'progressPercent',
      label: 'Progress',
      render: (row) => (
        <div>
          <div className={jobStyles.progressTrack}>
            <div
              className={jobStyles.progressFill}
              style={{ width: `${row.progressPercent || 0}%` }}
            />
          </div>
          <div className={styles.helpText}>{row.progressPercent || 0}%</div>
        </div>
      )
    },
    {
      key: 'createdAt',
      label: 'Queued At',
      render: (row) => (row.createdAt ? new Date(row.createdAt).toLocaleString() : '—')
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (row) => (
        <div className={jobStyles.actionRow}>
          <Button size="sm" variant="secondary" onClick={() => handleInspectJob(row.id)}>
            Inspect
          </Button>
          {['QUEUED', 'RETRY_SCHEDULED', 'RUNNING'].includes(row.status) ? (
            <PermissionGate permission={PERMISSIONS.JOBS_QUEUE_ENQUEUE}>
              <Button size="sm" variant="secondary" onClick={() => handleCancelJob(row.id)}>
                Cancel
              </Button>
            </PermissionGate>
          ) : null}
          {['DEAD_LETTER', 'FAILED', 'CANCELLED'].includes(row.status) ? (
            <PermissionGate permission={PERMISSIONS.JOBS_DEADLETTER_MANAGE}>
              <Button size="sm" variant="primary" onClick={() => handleRetryJob(row.id)}>
                Retry
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  const scheduleColumns = [
    {
      key: 'name',
      label: 'Schedule',
      render: (row) => (
        <div>
          <strong>{row.name}</strong>
          <div className={styles.mono}>
            {row.scheduleKey} · {row.jobType}
          </div>
        </div>
      )
    },
    {
      key: 'cadence',
      label: 'Cadence',
      render: (row) =>
        row.cronExpression ? `cron: ${row.cronExpression}` : `every ${row.intervalSeconds}s`
    },
    {
      key: 'nextRunAt',
      label: 'Next Run',
      render: (row) => (row.nextRunAt ? new Date(row.nextRunAt).toLocaleString() : '—')
    },
    {
      key: 'status',
      label: 'State',
      render: (row) => <StatusBadge label={row.status} tone={toneForJobStatus(row.status)} />
    },
    {
      key: 'toggle',
      label: 'Control',
      render: (row) =>
        row.status !== 'ARCHIVED' ? (
          <PermissionGate permission={PERMISSIONS.JOBS_SCHEDULES_MANAGE}>
            <Button size="sm" variant="secondary" onClick={() => handleToggleSchedule(row)}>
              {row.status === 'ACTIVE' ? 'Pause' : 'Activate'}
            </Button>
          </PermissionGate>
        ) : null
    }
  ];

  const dlqColumns = [
    {
      key: 'jobType',
      label: 'Failed Job',
      render: (row) => (
        <div>
          <strong>{row.jobType}</strong>
          <div className={styles.mono}>
            {row.queueName} · {row.failureCategory} · Attempts {row.attemptCount}
          </div>
        </div>
      )
    },
    {
      key: 'failureReason',
      label: 'Error Detail'
    },
    {
      key: 'status',
      label: 'DLQ State',
      render: (row) => <StatusBadge label={row.status} tone={toneForJobStatus(row.status)} />
    },
    {
      key: 'triage',
      label: 'Recovery',
      render: (row) =>
        row.status === 'OPEN' ? (
          <PermissionGate permission={PERMISSIONS.JOBS_DEADLETTER_MANAGE}>
            <div className={jobStyles.actionRow}>
              <Button
                size="sm"
                variant="primary"
                onClick={() => handleResolveDeadLetter(row.id, 'REQUEUE')}
              >
                Requeue
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => handleResolveDeadLetter(row.id, 'DISCARD')}
              >
                Discard
              </Button>
            </div>
          </PermissionGate>
        ) : null
    }
  ];

  const registryColumns = [
    {
      key: 'jobType',
      label: 'Job Type',
      render: (row) => (
        <div>
          <strong>{row.jobType}</strong>
          <div className={styles.helpText}>{row.description}</div>
        </div>
      )
    },
    { key: 'queueName', label: 'Queue' },
    { key: 'serviceIdentity', label: 'Service Identity' },
    { key: 'executionIdentityMode', label: 'Auth Mode' },
    { key: 'requiredPermission', label: 'Required Permission' }
  ];

  return (
    <ListWorkspaceTemplate
      header={{
        eyebrow: 'Reliability & Async Workers',
        title: 'Background Jobs Console',
        subtitle:
          'Durable tenant-isolated job queues, recurring schedules, at-most-once side-effect locking, lease recovery, and dead-letter replay.',
        actions: (
          <div className={jobStyles.actionRow}>
            <PermissionGate permission={PERMISSIONS.JOBS_WORKER_EXECUTE}>
              <Button variant="secondary" onClick={handleRunWorkerCycle}>
                Run Worker Batch
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.JOBS_SCHEDULES_MANAGE}>
              <Button variant="secondary" onClick={() => setScheduleModalOpen(true)}>
                New Schedule
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.JOBS_QUEUE_ENQUEUE}>
              <Button variant="primary" onClick={() => setEnqueueModalOpen(true)}>
                Enqueue Job
              </Button>
            </PermissionGate>
          </div>
        )
      }}
      metrics={[
        { label: 'Queue Depth', value: String(metrics?.queueDepth ?? 0) },
        { label: 'Active Running', value: String(metrics?.runningCount ?? 0) },
        { label: 'Completed (24h)', value: String(metrics?.completedLast24h ?? 0) },
        { label: 'Open Dead Letters', value: String(metrics?.deadLetterCount ?? 0) }
      ]}
      toolbar={
        <div className={styles.fieldStack}>
          <div className={jobStyles.metaBanner}>
            <div>
              <strong>Transport Mode:</strong>{' '}
              <span className={styles.mono}>{metrics?.transportMode || 'POSTGRES_DURABLE'}</span> ·{' '}
              <strong>Oldest Queued Age:</strong> {metrics?.oldestQueuedAgeSeconds ?? 0}s ·{' '}
              <strong>Total Retries:</strong> {metrics?.totalRetries ?? 0}
            </div>
          </div>
          <div className={jobStyles.tabBar} role="tablist" aria-label="Background Jobs Sections">
            {[
              { id: 'jobs', label: `Jobs Queue (${jobs.length})` },
              { id: 'schedules', label: `Schedules (${schedules.length})` },
              { id: 'dlq', label: `Dead-Letter Queue (${deadLetters.length})` },
              { id: 'registry', label: `Worker Registry (${registry.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${jobStyles.tabBtn} ${activeTab === tab.id ? jobStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'jobs' ? (
            <FilterBar
              actions={
                <Button variant="secondary" onClick={loadWorkspace} disabled={loading}>
                  Refresh
                </Button>
              }
            >
              <FormField id="job-q-filter" label="Queue">
                <SelectInput value={queueFilter} onChange={(e) => setQueueFilter(e.target.value)}>
                  <option value="">All Queues</option>
                  {JOB_QUEUES.map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="job-s-filter" label="Lifecycle Status">
                <SelectInput value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="">All Statuses</option>
                  {LIFECYCLE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
            </FilterBar>
          ) : null}
        </div>
      }
    >
      {error ? <ValidationSummary message={error} /> : null}

      {activeTab === 'jobs' ? (
        <DataTable
          columns={jobColumns}
          rows={jobs}
          loading={loading}
          emptyState={
            <EmptyState
              icon="queue"
              title="No Background Jobs Yet"
              description="Queued exports, notification outbox syncs, workflow escalations, and scheduled tasks appear here."
            />
          }
        />
      ) : null}

      {activeTab === 'schedules' ? (
        <DataTable
          columns={scheduleColumns}
          rows={schedules}
          loading={loading}
          emptyState={
            <EmptyState
              icon="calendar"
              title="No Recurring Schedules"
              description="Configure interval or cron schedules to run tenant maintenance and SLA checks reliably."
            />
          }
        />
      ) : null}

      {activeTab === 'dlq' ? (
        <DataTable
          columns={dlqColumns}
          rows={deadLetters}
          loading={loading}
          emptyState={
            <EmptyState
              icon="check"
              title="Dead-Letter Queue Is Empty"
              description="Jobs that exhaust retry limits or encounter permanent failures will appear here for inspection and safe replay."
            />
          }
        />
      ) : null}

      {activeTab === 'registry' ? (
        <DataTable
          columns={registryColumns}
          rows={registry}
          loading={loading}
          emptyState={
            <EmptyState
              icon="settings"
              title="No Registered Workloads"
              description="Registered worker definitions and least-privilege service identities appear here."
            />
          }
        />
      ) : null}

      {/* Job Detail Modal */}
      <Modal
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        title={`Job Inspection: ${detailData?.job?.jobType || ''}`}
        subtitle={`Status: ${detailData?.lifecycleStatus || ''} (${detailData?.status || ''}) · ID: ${detailData?.jobId || ''}`}
        footer={
          <Button variant="secondary" onClick={() => setDetailModalOpen(false)}>
            Close
          </Button>
        }
      >
        {detailData ? (
          <div className={styles.fieldStack}>
            <div>
              <strong>Execution Metadata</strong>
              <div className={styles.helpText}>
                Service Identity: {detailData.job.serviceIdentity} · Auth Mode:{' '}
                {detailData.job.executionIdentityMode} · Attempts: {detailData.job.attemptCount}/
                {detailData.job.maxAttempts}
              </div>
            </div>
            <div>
              <strong>Attempt History ({detailData.attempts?.length || 0})</strong>
              <pre className={jobStyles.detailBlock}>
                {JSON.stringify(detailData.attempts || [], null, 2)}
              </pre>
            </div>
            <div>
              <strong>Idempotent Business Effect Ledger ({detailData.effects?.length || 0})</strong>
              <pre className={jobStyles.detailBlock}>
                {JSON.stringify(detailData.effects || [], null, 2)}
              </pre>
            </div>
            <div>
              <strong>Payload & Result</strong>
              <pre className={jobStyles.detailBlock}>
                {JSON.stringify(
                  {
                    payload: detailData.job.payload,
                    result: detailData.job.result,
                    lastErrorMessage: detailData.job.lastErrorMessage
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Enqueue Job Modal */}
      <Modal
        isOpen={enqueueModalOpen}
        onClose={() => setEnqueueModalOpen(false)}
        title="Enqueue Background Job"
        subtitle="Submits an asynchronous tenant job returning HTTP 202 Accepted."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setEnqueueModalOpen(false)}
              disabled={enqueueSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="enqueue-job-form"
              variant="primary"
              loading={enqueueSubmitting}
            >
              Queue Job
            </Button>
          </>
        }
      >
        <form id="enqueue-job-form" className={styles.fieldStack} onSubmit={handleEnqueueSubmit}>
          {enqueueError ? (
            <ValidationSummary message={enqueueError.message} details={enqueueError.details} />
          ) : null}
          <FormField id="ej-type" label="Registered Job Type" required>
            <SelectInput
              value={enqueueForm.jobType}
              onChange={(e) => setEnqueueForm({ ...enqueueForm, jobType: e.target.value })}
            >
              {(registry.length > 0
                ? registry
                : [{ jobType: 'consistency.ledger.check' }, { jobType: 'exports.dataset.generate' }]
              ).map((def) => (
                <option key={def.jobType} value={def.jobType}>
                  {def.jobType}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <div className={styles.formGrid}>
            <FormField id="ej-queue" label="Queue Override">
              <SelectInput
                value={enqueueForm.queueName}
                onChange={(e) => setEnqueueForm({ ...enqueueForm, queueName: e.target.value })}
              >
                <option value="">Use Default Queue</option>
                {JOB_QUEUES.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="ej-prio" label="Priority (1-100)">
              <TextInput
                type="number"
                value={enqueueForm.priority}
                onChange={(e) => setEnqueueForm({ ...enqueueForm, priority: e.target.value })}
              />
            </FormField>
          </div>
          <FormField id="ej-idem" label="Idempotency Key (Optional)">
            <TextInput
              placeholder="unique-op-ref-001"
              value={enqueueForm.idempotencyKey}
              onChange={(e) => setEnqueueForm({ ...enqueueForm, idempotencyKey: e.target.value })}
            />
          </FormField>
          <FormField id="ej-payload" label="JSON Payload">
            <TextArea
              value={enqueueForm.payloadJson}
              onChange={(e) => setEnqueueForm({ ...enqueueForm, payloadJson: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      {/* Schedule Modal */}
      <Modal
        isOpen={scheduleModalOpen}
        onClose={() => setScheduleModalOpen(false)}
        title="Create Recurring Schedule"
        subtitle="Scheduled tasks inherit strict tenant ownership and run deterministically without duplicate slot execution."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setScheduleModalOpen(false)}
              disabled={scheduleSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-schedule-form"
              variant="primary"
              loading={scheduleSubmitting}
            >
              Save Schedule
            </Button>
          </>
        }
      >
        <form
          id="create-schedule-form"
          className={styles.fieldStack}
          onSubmit={handleScheduleSubmit}
        >
          {scheduleError ? (
            <ValidationSummary message={scheduleError.message} details={scheduleError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="js-key" label="Schedule Key" required>
              <TextInput
                placeholder="nightly_consistency_sweep"
                value={scheduleForm.scheduleKey}
                onChange={(e) => setScheduleForm({ ...scheduleForm, scheduleKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="js-name" label="Schedule Name" required>
              <TextInput
                placeholder="Nightly Consistency Check"
                value={scheduleForm.name}
                onChange={(e) => setScheduleForm({ ...scheduleForm, name: e.target.value })}
                required
              />
            </FormField>
          </div>
          <FormField id="js-type" label="Job Type" required>
            <SelectInput
              value={scheduleForm.jobType}
              onChange={(e) => setScheduleForm({ ...scheduleForm, jobType: e.target.value })}
            >
              {(registry.length > 0 ? registry : [{ jobType: 'consistency.ledger.check' }]).map(
                (def) => (
                  <option key={def.jobType} value={def.jobType}>
                    {def.jobType}
                  </option>
                )
              )}
            </SelectInput>
          </FormField>
          <div className={styles.formGrid}>
            <FormField id="js-int" label="Interval Seconds (or leave Cron below)">
              <TextInput
                type="number"
                value={scheduleForm.intervalSeconds}
                onChange={(e) =>
                  setScheduleForm({ ...scheduleForm, intervalSeconds: e.target.value })
                }
              />
            </FormField>
            <FormField id="js-cron" label="Optional UTC 5-Field Cron">
              <TextInput
                placeholder="*/15 * * * *"
                value={scheduleForm.cronExpression}
                onChange={(e) =>
                  setScheduleForm({ ...scheduleForm, cronExpression: e.target.value })
                }
              />
            </FormField>
          </div>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function JobsPage() {
  return (
    <RouteAccessGuard anyPermissions={[PERMISSIONS.JOBS_QUEUE_VIEW]}>
      <JobsOperationsBody />
    </RouteAccessGuard>
  );
}
