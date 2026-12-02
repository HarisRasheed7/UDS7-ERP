'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge
} from '../../components';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { auditService } from '../../services';
import styles from '../workspace.module.css';

const { PERMISSIONS } = shared;

function AuditTrailBody() {
  const { activeOrganization } = useOrganization();
  const [logs, setLogs] = useState([]);
  const [retention, setRetention] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [selectedEntry, setSelectedEntry] = useState(null);

  const loadAuditHistory = useCallback(async () => {
    if (!activeOrganization?.id) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = { organizationId: activeOrganization.id };
      const [listRes, policy] = await Promise.all([
        auditService.listAuditLogs(ctx, {
          q: searchQuery.trim() || undefined,
          outcome: outcomeFilter || undefined,
          pageSize: 50
        }),
        auditService.getAuditRetentionPolicy(ctx)
      ]);
      setLogs(listRes.auditLogs);
      setRetention(policy);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [activeOrganization?.id, outcomeFilter, searchQuery]);

  useEffect(() => {
    loadAuditHistory();
  }, [loadAuditHistory]);

  return (
    <ListWorkspaceTemplate
      title="Immutable Audit Trail"
      subtitle="Traceable actor, tenant, entity, outcome, correlation ID, and sensitive-field-redacted state history."
      statusBadge={
        <StatusBadge
          label={retention ? `Retention: ${retention.retentionDays}d` : 'Append-Only'}
          variant="info"
          showDot
        />
      }
      actions={
        <PermissionGate permission={PERMISSIONS.AUDIT_LOGS_EXPORT}>
          <a
            href={auditService.getAuditExportUrl({
              format: 'csv',
              outcome: outcomeFilter || undefined
            })}
            className={styles.secondaryBtn}
            target="_blank"
            rel="noreferrer"
          >
            Export CSV
          </a>
        </PermissionGate>
      }
      toolbar={
        <FilterBar
          searchId="audit-search-input"
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Filter by action, entity type, or summary..."
          hasActiveFilters={Boolean(searchQuery || outcomeFilter)}
          onResetFilters={() => {
            setSearchQuery('');
            setOutcomeFilter('');
          }}
          filters={
            <div>
              <label htmlFor="audit-outcome-filter" className="srOnly">
                Outcome filter
              </label>
              <SelectInput
                id="audit-outcome-filter"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value)}
              >
                <option value="">All Outcomes</option>
                <option value="SUCCESS">Success</option>
                <option value="FAILURE">Failure</option>
                <option value="DENIED">Denied</option>
              </SelectInput>
            </div>
          }
          actions={
            <Button variant="secondary" size="sm" onClick={loadAuditHistory}>
              Refresh
            </Button>
          }
        />
      }
      loading={loading}
      error={error}
      onRetry={loadAuditHistory}
      isEmpty={logs.length === 0}
      emptyState={
        <EmptyState
          eyebrow="No Matching Audit Events"
          title="No business audit entries matched your query"
          description="Try broadening your search filters or performing a tracked tenant operation."
        />
      }
    >
      <DataTable
        caption="Immutable tenant business audit log entries"
        rows={logs}
        columns={[
          {
            key: 'createdAt',
            label: 'Timestamp',
            sortable: true,
            render: (row) => (
              <span className={styles.mono}>
                {row.createdAt ? new Date(row.createdAt).toLocaleString() : '—'}
              </span>
            )
          },
          {
            key: 'module',
            label: 'Module',
            sortable: true
          },
          {
            key: 'action',
            label: 'Action',
            sortable: true,
            render: (row) => <span className={styles.mono}>{row.action}</span>
          },
          {
            key: 'outcome',
            label: 'Outcome',
            sortable: true,
            render: (row) => (
              <StatusBadge
                label={row.outcome}
                variant={
                  row.outcome === 'SUCCESS'
                    ? 'success'
                    : row.outcome === 'DENIED'
                      ? 'warning'
                      : 'danger'
                }
              />
            )
          },
          {
            key: 'entityType',
            label: 'Target Entity',
            sortable: true,
            render: (row) => (
              <span className={styles.mono}>
                {row.entityType}
                {row.entityId ? `:${row.entityId.slice(0, 8)}` : ''}
              </span>
            )
          },
          {
            key: 'actionInspect',
            label: 'Details',
            render: (row) => (
              <Button variant="ghost" size="sm" onClick={() => setSelectedEntry(row)}>
                Inspect Diff
              </Button>
            )
          }
        ]}
      />

      <Drawer
        isOpen={Boolean(selectedEntry)}
        onClose={() => setSelectedEntry(null)}
        title={selectedEntry?.action || 'Audit Entry'}
        subtitle={`Correlation ID: ${selectedEntry?.correlationId || 'N/A'} · Request: ${
          selectedEntry?.requestId || 'N/A'
        }`}
        footer={
          <Button variant="primary" onClick={() => setSelectedEntry(null)}>
            Close Inspector
          </Button>
        }
      >
        {selectedEntry ? (
          <div className={styles.fieldStack}>
            <p className={styles.mutedCopy}>
              <strong>Actor:</strong> {selectedEntry.actorUserId || selectedEntry.actorType} ·{' '}
              <strong>Outcome:</strong> {selectedEntry.outcome}
            </p>
            <p className={styles.mutedCopy}>
              <strong>Target:</strong> {selectedEntry.entityType} ({selectedEntry.entityId || 'N/A'}
              )
            </p>
            <div>
              <p className={styles.label}>Redacted Previous State</p>
              <pre className={styles.codePill} style={{ display: 'block', whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(selectedEntry.previousState, null, 2)}
              </pre>
            </div>
            <div>
              <p className={styles.label}>Redacted New State</p>
              <pre className={styles.codePill} style={{ display: 'block', whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(selectedEntry.newState, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </Drawer>
    </ListWorkspaceTemplate>
  );
}

export default function AuditLogsPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Audit Trail & Retention"
      anyPermissions={[PERMISSIONS.AUDIT_LOGS_VIEW]}
    >
      <AuditTrailBody />
    </RouteAccessGuard>
  );
}
