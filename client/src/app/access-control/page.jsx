'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import { PermissionGate, RouteAccessGuard, StatusBadge, ValidationSummary } from '../../components';
import { useOrganization } from '../../hooks/useOrganization';
import { usePermissions } from '../../hooks/usePermissions';
import { ListWorkspaceTemplate } from '../../layouts';
import { authorizationService } from '../../services';
import styles from '../workspace.module.css';

const { PERMISSIONS, permissionCheckSchema } = shared;

function AccessControlBody() {
  const { activeOrganization } = useOrganization();
  const {
    roles: myAssignments,
    effectivePermissions,
    deniedPermissions,
    sodConflicts
  } = usePermissions();

  const [roles, setRoles] = useState([]);
  const [sodPolicies, setSodPolicies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [checkCode, setCheckCode] = useState(PERMISSIONS.FINANCE_JOURNAL_APPROVE);
  const [checkResult, setCheckResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState(null);

  const loadRbacData = useCallback(async () => {
    if (!activeOrganization?.id) return;
    setLoading(true);
    setError(null);
    try {
      const ctx = { organizationId: activeOrganization.id };
      const [orgRoles, policies] = await Promise.all([
        authorizationService.listOrganizationRoles(ctx),
        authorizationService.listSodPolicies(ctx)
      ]);
      setRoles(orgRoles);
      setSodPolicies(policies);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [activeOrganization?.id]);

  useEffect(() => {
    loadRbacData();
  }, [loadRbacData]);

  async function handleRunDiagnostic(event) {
    event.preventDefault();
    setCheckError(null);
    setCheckResult(null);

    const parsed = permissionCheckSchema.safeParse({ permissionCode: checkCode });
    if (!parsed.success) {
      setCheckError({
        message: 'Enter a valid canonical dot-notation permission (<module>.<resource>.<action>).',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setChecking(true);
    try {
      const decision = await authorizationService.evaluatePermissionCheck(
        { organizationId: activeOrganization.id },
        parsed.data
      );
      setCheckResult(decision);
    } catch (err) {
      setCheckError({
        message: err.message || 'Authorization evaluation failed.',
        details: err.details || []
      });
    } finally {
      setChecking(false);
    }
  }

  return (
    <ListWorkspaceTemplate
      title="Roles & Access Control"
      subtitle="Default-deny RBAC/ABAC roles, effective permission matrix, and Segregation of Duties (SoD) controls."
      statusBadge={
        <StatusBadge
          label={`${effectivePermissions.length} Effective Allows`}
          variant="info"
          showDot
        />
      }
      loading={loading}
      error={error}
      onRetry={loadRbacData}
    >
      <div className={styles.fieldStack}>
        {sodConflicts.length > 0 ? (
          <ValidationSummary
            title="Active Segregation of Duties (SoD) Conflict Warnings"
            message="Your active role combinations satisfy both sides of protected maker-checker rules:"
            details={sodConflicts.map((c) => ({
              field: c.policyCode,
              message: `${c.name} (${c.permissionA} vs ${c.permissionB})`
            }))}
          />
        ) : null}

        <section className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>
            Your Active Organization Roles &amp; Permissions
          </h2>
          <div className={styles.inlineRow}>
            {myAssignments.map((a) => (
              <StatusBadge
                key={a.id}
                label={`${a.roleName || a.roleCode} (${a.scopeType})`}
                variant="success"
              />
            ))}
          </div>
          <div className={styles.permissionList}>
            {effectivePermissions.map((code) => (
              <code key={code} className={styles.codePill}>
                {code}
              </code>
            ))}
          </div>
          {deniedPermissions.length > 0 ? (
            <p className={styles.mutedCopy}>
              Explicitly Denied: <span className={styles.mono}>{deniedPermissions.join(', ')}</span>
            </p>
          ) : null}
        </section>

        <PermissionGate permission={PERMISSIONS.USERS_ROLES_VIEW}>
          <section className={styles.fieldStack}>
            <h2 className={styles.sectionHeading}>Organization Role Directory ({roles.length})</h2>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Role Name</th>
                    <th>System</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {roles.map((r) => (
                    <tr key={r.id}>
                      <td className={styles.mono}>{r.code}</td>
                      <td>
                        <strong>{r.name}</strong>
                      </td>
                      <td>{r.is_system ? 'System' : 'Custom'}</td>
                      <td>
                        <StatusBadge
                          label={r.status}
                          variant={r.status === 'ACTIVE' ? 'success' : 'neutral'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className={styles.fieldStack}>
            <h2 className={styles.sectionHeading}>
              Segregation of Duties Policies ({sodPolicies.length})
            </h2>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Policy Code</th>
                    <th>Rule Name</th>
                    <th>Permission Pair</th>
                    <th>Mode</th>
                  </tr>
                </thead>
                <tbody>
                  {sodPolicies.map((p) => (
                    <tr key={p.id}>
                      <td className={styles.mono}>{p.code}</td>
                      <td>{p.name}</td>
                      <td className={styles.mono}>
                        {p.permission_a} ↔ {p.permission_b}
                      </td>
                      <td>
                        <StatusBadge label={p.enforcement_mode} variant="warning" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </PermissionGate>

        <section className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>
            Server-Side Permission Diagnostic (/authorization/check)
          </h2>
          {checkError ? (
            <ValidationSummary message={checkError.message} details={checkError.details} />
          ) : null}
          <form className={styles.inlineRow} onSubmit={handleRunDiagnostic} noValidate>
            <label htmlFor="diag-perm-code" className="srOnly">
              Permission code to evaluate server-side
            </label>
            <input
              id="diag-perm-code"
              type="text"
              className={styles.input}
              value={checkCode}
              onChange={(e) => setCheckCode(e.target.value)}
              style={{ minWidth: '280px' }}
            />
            <button type="submit" className={styles.primaryBtn} disabled={checking}>
              {checking ? 'Evaluating...' : 'Evaluate Server Decision'}
            </button>
          </form>

          {checkResult ? (
            <div className={styles.actionTile}>
              <div>
                <strong>Decision for {checkResult.permissionCode}:</strong>{' '}
                <span className={styles.mono}>{checkResult.reason}</span>
              </div>
              <StatusBadge
                label={checkResult.allowed ? 'ALLOWED' : 'DENIED'}
                variant={checkResult.allowed ? 'success' : 'danger'}
                showDot
              />
            </div>
          ) : null}
        </section>
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function AccessControlPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Roles & Access Control"
      anyPermissions={[PERMISSIONS.USERS_ROLES_VIEW, PERMISSIONS.USERS_PERMISSIONS_PREVIEW]}
    >
      <AccessControlBody />
    </RouteAccessGuard>
  );
}
