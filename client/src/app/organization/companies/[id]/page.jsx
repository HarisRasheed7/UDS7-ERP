'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  ErrorRetryState,
  ForbiddenState,
  LoadingState,
  RouteAccessGuard,
  StatusBadge
} from '../../../../components';
import { useOrganization } from '../../../../hooks/useOrganization';
import { DetailWorkspaceTemplate } from '../../../../layouts';
import { ApiClientError, organizationService } from '../../../../services';
import styles from '../../../workspace.module.css';

const { PERMISSIONS } = shared;

function CompanyDetailBody({ companyId }) {
  const { activeOrganization, branches } = useOrganization();
  const [state, setState] = useState({ status: 'loading', company: null, error: null });
  const [activeTab, setActiveTab] = useState('overview');

  const fetchCompany = useCallback(async () => {
    if (!activeOrganization?.id || !companyId) return;
    setState({ status: 'loading', company: null, error: null });
    try {
      const company = await organizationService.getCompanyById(
        { organizationId: activeOrganization.id },
        companyId
      );
      setState({ status: 'ready', company, error: null });
    } catch (err) {
      if (err instanceof ApiClientError && err.isForbidden) {
        setState({ status: 'forbidden', company: null, error: err });
        return;
      }
      setState({ status: 'error', company: null, error: err });
    }
  }, [activeOrganization?.id, companyId]);

  useEffect(() => {
    fetchCompany();
  }, [fetchCompany]);

  if (state.status === 'loading') {
    return <LoadingState title="Loading Company Record" />;
  }

  if (state.status === 'forbidden') {
    return <ForbiddenState requiredPermission={PERMISSIONS.ORGANIZATION_COMPANIES_VIEW} />;
  }

  if (state.status === 'error') {
    return (
      <ErrorRetryState
        title="Unable to load company details"
        error={state.error}
        onRetry={fetchCompany}
        backHref="/organization"
        backLabel="Return to Organization Hierarchy"
      />
    );
  }

  const company = state.company;
  const companyBranches = branches.filter((b) => b.company_id === company?.id);

  return (
    <DetailWorkspaceTemplate
      title={company?.name || 'Company Detail'}
      subtitle="Legal entity profile, base accounting currency, and assigned operating branches."
      entityLabel={company?.code || 'Company'}
      statusBadge={<StatusBadge label={company?.status || 'ACTIVE'} variant="success" showDot />}
      actions={
        <Link href="/organization" className={styles.secondaryBtn}>
          ← Back to Hierarchy
        </Link>
      }
      summaryFields={[
        { label: 'Company Code', value: company?.code || '—' },
        { label: 'Base Currency', value: company?.base_currency || 'USD' },
        { label: 'Timezone', value: company?.timezone || 'UTC' },
        { label: 'Branches', value: String(companyBranches.length) }
      ]}
      tabs={[
        { id: 'overview', label: 'Overview' },
        { id: 'branches', label: `Branches (${companyBranches.length})` }
      ]}
      activeTabId={activeTab}
      onSelectTab={setActiveTab}
      mainContent={
        activeTab === 'overview' ? (
          <div className={styles.fieldStack}>
            <h2 className={styles.sectionHeading}>Legal Entity Metadata</h2>
            <p className={styles.mutedCopy}>
              Legal Name: <strong>{company?.legal_name || company?.name}</strong>
            </p>
            <p className={styles.mutedCopy}>
              Record UUID: <code className={styles.mono}>{company?.id}</code>
            </p>
            <p className={styles.mutedCopy}>
              Default Organization Company: <strong>{company?.is_default ? 'Yes' : 'No'}</strong>
            </p>
          </div>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Branch Code</th>
                  <th>Branch Name</th>
                  <th>Type</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {companyBranches.map((b) => (
                  <tr key={b.id}>
                    <td className={styles.mono}>{b.code}</td>
                    <td>{b.name}</td>
                    <td>{b.branch_type}</td>
                    <td>
                      <StatusBadge label={b.status || 'ACTIVE'} variant="info" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      relatedContent={
        <div className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>ABAC Scope Isolation</h2>
          <p className={styles.mutedCopy}>
            This detail endpoint enforces <code>organization.companies.view</code> scoped cleanly to
            this record&apos;s company ID and active organization boundary.
          </p>
        </div>
      }
    />
  );
}

export default function CompanyDetailPage() {
  const params = useParams();
  const companyId = Array.isArray(params?.id) ? params.id[0] : params?.id;

  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Company Detail"
      anyPermissions={[PERMISSIONS.ORGANIZATION_COMPANIES_VIEW]}
    >
      <CompanyDetailBody companyId={companyId} />
    </RouteAccessGuard>
  );
}
