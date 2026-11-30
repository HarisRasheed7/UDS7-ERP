'use client';

import Link from 'next/link';
import shared from '@platform/shared';
import { getClientConfig } from '../config/environment';
import { RouteAccessGuard, StatusBadge, PermissionGate } from '../components';
import { useAuth } from '../hooks/useAuth';
import { useOrganization } from '../hooks/useOrganization';
import { usePermissions } from '../hooks/usePermissions';
import { DashboardTemplate } from '../layouts';
import styles from './page.module.css';
import workspaceStyles from './workspace.module.css';

const { PERMISSIONS } = shared;

function UnauthenticatedWelcome() {
  const config = getClientConfig();

  return (
    <section className={styles.entryPanel} aria-labelledby="platform-title">
      <span className={styles.badge}>Phase 10 Shared Application Shell</span>
      <h1 id="platform-title" className={styles.title}>
        Multi-Organization ERP &amp; Business Management Platform
      </h1>
      <p className={styles.subtitle}>
        Sign in to access your multi-company hierarchy, permission-aware workspaces, and active
        tenant controls backed by PostgreSQL Row-Level Security and default-deny RBAC/ABAC.
      </p>

      <div className={styles.actionsRow}>
        <Link href="/login" className={workspaceStyles.primaryBtn}>
          Sign In to Workspace
        </Link>
        <Link href="/register" className={workspaceStyles.secondaryBtn}>
          Create Account
        </Link>
      </div>

      <div className={styles.metaGrid}>
        <div className={styles.metaItem}>
          <span className={styles.metaLabel}>Runtime Environment</span>
          <code className={styles.metaValue}>{config.NODE_ENV}</code>
        </div>
        <div className={styles.metaItem}>
          <span className={styles.metaLabel}>Configured API Base URL</span>
          <code className={styles.metaValue}>{config.NEXT_PUBLIC_API_BASE_URL}</code>
        </div>
      </div>
    </section>
  );
}

export default function WorkspaceOverviewPage() {
  const { user } = useAuth();
  const {
    activeOrganization,
    organizations,
    companies,
    branches,
    departments,
    locations,
    fiscalYears
  } = useOrganization();
  const { roles, effectivePermissions, sodConflicts } = usePermissions();

  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Workspace Overview"
      unauthenticatedFallback={<UnauthenticatedWelcome />}
    >
      <DashboardTemplate
        title={activeOrganization ? `${activeOrganization.name} Overview` : 'Workspace Overview'}
        subtitle="Role-aware operational overview across active organization entities, scopes, and security posture."
        statusBadge={
          <StatusBadge label={activeOrganization?.status || 'ACTIVE'} variant="success" showDot />
        }
        actions={
          <Link href="/organization/new" className={workspaceStyles.secondaryBtn}>
            + Provision Organization
          </Link>
        }
        metrics={[
          {
            id: 'metric-companies',
            label: 'Legal Companies',
            value: companies.length,
            hint: `${branches.length} operating branch(es)`
          },
          {
            id: 'metric-units',
            label: 'Departments & Locations',
            value: `${departments.length} / ${locations.length}`,
            hint: `${fiscalYears.length} fiscal calendar(s)`
          },
          {
            id: 'metric-roles',
            label: 'Active Roles',
            value: roles.length,
            hint: `${effectivePermissions.length} effective permissions`
          },
          {
            id: 'metric-orgs',
            label: 'Tenant Memberships',
            value: organizations.length,
            hint: sodConflicts.length > 0 ? `${sodConflicts.length} SoD alerts` : '0 SoD alerts'
          }
        ]}
        primaryContent={
          <div className={styles.sectionCard}>
            <h2 className={workspaceStyles.sectionHeading}>Permitted Quick Actions</h2>
            <p className={workspaceStyles.mutedCopy}>
              Actions below reflect effective permissions resolved via{' '}
              <code>/api/v1/authorization/me</code>. Backend APIs remain strictly authoritative.
            </p>

            <div className={workspaceStyles.linkList}>
              <PermissionGate
                anyPermissions={[
                  PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
                  PERMISSIONS.ORGANIZATION_BRANCHES_VIEW
                ]}
              >
                <Link href="/organization" className={workspaceStyles.actionTile}>
                  <div>
                    <strong>Explore Organization Hierarchy</strong>
                    <div className={workspaceStyles.mutedCopy}>
                      Inspect companies, branches, departments, warehouses, and fiscal periods
                    </div>
                  </div>
                  <StatusBadge label="Permitted" variant="info" />
                </Link>
              </PermissionGate>

              <PermissionGate
                anyPermissions={[
                  PERMISSIONS.USERS_ROLES_VIEW,
                  PERMISSIONS.USERS_PERMISSIONS_PREVIEW
                ]}
              >
                <Link href="/access-control" className={workspaceStyles.actionTile}>
                  <div>
                    <strong>Inspect Roles, Scopes &amp; SoD Policies</strong>
                    <div className={workspaceStyles.mutedCopy}>
                      Evaluate ABAC permissions and maker-checker rules server-side
                    </div>
                  </div>
                  <StatusBadge label="RBAC" variant="info" />
                </Link>
              </PermissionGate>

              <PermissionGate permission={PERMISSIONS.ORGANIZATION_SETTINGS_VIEW}>
                <Link href="/settings" className={workspaceStyles.actionTile}>
                  <div>
                    <strong>Organization Configuration &amp; ETag Settings</strong>
                    <div className={workspaceStyles.mutedCopy}>
                      Default currency ({activeOrganization?.defaultCurrency}), timezone (
                      {activeOrganization?.timezone}), and localization
                    </div>
                  </div>
                  <StatusBadge label="Settings" variant="neutral" />
                </Link>
              </PermissionGate>

              <Link href="/settings/security" className={workspaceStyles.actionTile}>
                <div>
                  <strong>Account Security, Sessions &amp; MFA</strong>
                  <div className={workspaceStyles.mutedCopy}>
                    Signed in as {user?.email} ({user?.mfaEnabled ? 'MFA Enabled' : 'MFA Disabled'})
                  </div>
                </div>
                <StatusBadge
                  label={user?.mfaEnabled ? 'MFA Active' : 'Review MFA'}
                  variant={user?.mfaEnabled ? 'success' : 'warning'}
                />
              </Link>
            </div>
          </div>
        }
        secondaryContent={
          <div className={styles.sectionCard}>
            <h2 className={workspaceStyles.sectionHeading}>Active Role Assignments</h2>
            {roles.length === 0 ? (
              <p className={workspaceStyles.mutedCopy}>
                No scoped role assignments are currently active for your account in this
                organization.
              </p>
            ) : (
              <div className={workspaceStyles.linkList}>
                {roles.map((assignment) => (
                  <div key={assignment.id} className={workspaceStyles.actionTile}>
                    <div>
                      <strong>{assignment.roleName || assignment.roleCode}</strong>
                      <div className={workspaceStyles.mono}>Scope: {assignment.scopeType}</div>
                    </div>
                    <StatusBadge label={assignment.roleCode || 'ROLE'} variant="info" />
                  </div>
                ))}
              </div>
            )}
          </div>
        }
      />
    </RouteAccessGuard>
  );
}
