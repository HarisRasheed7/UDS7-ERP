'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  EmptyState,
  PermissionGate,
  RouteAccessGuard,
  StatusBadge,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { organizationService } from '../../services';
import styles from '../workspace.module.css';

const { PERMISSIONS, createCompanySchema } = shared;

export default function OrganizationHierarchyPage() {
  const {
    activeOrganization,
    companies,
    branches,
    departments,
    locations,
    fiscalYears,
    refreshOrganization
  } = useOrganization();
  const { success, error: notifyError } = useNotifications();

  const [activeEntityTab, setActiveEntityTab] = useState('companies');
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateCompany, setShowCreateCompany] = useState(false);
  const [companyCode, setCompanyCode] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [companyCurrency, setCompanyCurrency] = useState('USD');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredRecords = useMemo(() => {
    const collections = {
      companies,
      branches,
      departments,
      locations,
      fiscalYears
    };
    const rows = collections[activeEntityTab] || [];
    if (!normalizedQuery) return rows;
    return rows.filter(
      (row) =>
        String(row.code || '')
          .toLowerCase()
          .includes(normalizedQuery) ||
        String(row.name || '')
          .toLowerCase()
          .includes(normalizedQuery)
    );
  }, [activeEntityTab, branches, companies, departments, fiscalYears, locations, normalizedQuery]);

  async function handleCreateCompany(event) {
    event.preventDefault();
    setFormError(null);

    const parsed = createCompanySchema.safeParse({
      code: companyCode,
      name: companyName,
      baseCurrency: companyCurrency,
      timezone: activeOrganization?.timezone || 'UTC'
    });
    if (!parsed.success) {
      setFormError({
        message: 'Check company fields.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      await organizationService.createCompany(
        { organizationId: activeOrganization.id },
        parsed.data
      );
      success('Company created', `${parsed.data.name} added to organization hierarchy.`);
      setCompanyCode('');
      setCompanyName('');
      setShowCreateCompany(false);
      await refreshOrganization();
    } catch (err) {
      setFormError({
        message: err.message || 'Unable to create company.',
        details: err.details || []
      });
      notifyError('Company creation failed', err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Organization Hierarchy"
      anyPermissions={[
        PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
        PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
        PERMISSIONS.ORGANIZATION_DEPARTMENTS_VIEW,
        PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW,
        PERMISSIONS.ORGANIZATION_FISCAL_VIEW
      ]}
    >
      <ListWorkspaceTemplate
        title="Organization Hierarchy"
        subtitle="Multi-company structure, operating branches, departments, warehouse locations, and fiscal calendars."
        statusBadge={<StatusBadge label={activeOrganization?.code || 'ORG'} variant="info" />}
        actions={
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.ORGANIZATION_COMPANIES_MANAGE}>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={() => setShowCreateCompany((prev) => !prev)}
              >
                {showCreateCompany ? 'Close Company Form' : '+ New Company'}
              </button>
            </PermissionGate>
            <Link href="/organization/new" className={styles.secondaryBtn}>
              + Provision New Tenant
            </Link>
          </div>
        }
        toolbar={
          <>
            <div className={styles.inlineRow} role="tablist" aria-label="Hierarchy Entity Types">
              {[
                { id: 'companies', label: `Companies (${companies.length})` },
                { id: 'branches', label: `Branches (${branches.length})` },
                { id: 'departments', label: `Departments (${departments.length})` },
                { id: 'locations', label: `Locations (${locations.length})` },
                { id: 'fiscalYears', label: `Fiscal Years (${fiscalYears.length})` }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeEntityTab === tab.id}
                  className={activeEntityTab === tab.id ? styles.primaryBtn : styles.secondaryBtn}
                  onClick={() => setActiveEntityTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className={styles.fieldGroup}>
              <label htmlFor="org-hierarchy-search" className="srOnly">
                Filter hierarchy entities
              </label>
              <input
                id="org-hierarchy-search"
                type="search"
                className={styles.input}
                placeholder="Filter by code or name..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
          </>
        }
        isEmpty={!showCreateCompany && filteredRecords.length === 0}
        emptyState={
          <EmptyState
            eyebrow="Empty View"
            title={`No ${activeEntityTab} match your current filter`}
            description="Adjust the search query or switch hierarchy entity tabs to view configured tenant units."
            primaryAction={
              searchQuery ? (
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => setSearchQuery('')}
                >
                  Clear Filter
                </button>
              ) : null
            }
          />
        }
      >
        {showCreateCompany ? (
          <form
            className={styles.fieldStack}
            style={{
              marginBottom: '20px',
              paddingBottom: '20px',
              borderBottom: '1px solid var(--color-border-subtle)'
            }}
            onSubmit={handleCreateCompany}
            noValidate
          >
            <h2 className={styles.sectionHeading}>Create Legal Company</h2>
            {formError ? (
              <ValidationSummary message={formError.message} details={formError.details} />
            ) : null}

            <div className={styles.formGrid}>
              <div className={styles.fieldGroup}>
                <label htmlFor="comp-code" className={styles.label}>
                  Company Code
                </label>
                <input
                  id="comp-code"
                  type="text"
                  className={styles.input}
                  value={companyCode}
                  onChange={(e) => setCompanyCode(e.target.value)}
                  placeholder="SUB01"
                  required
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="comp-name" className={styles.label}>
                  Company Name
                </label>
                <input
                  id="comp-name"
                  type="text"
                  className={styles.input}
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="North America Operations Ltd"
                  required
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="comp-currency" className={styles.label}>
                  Base Currency (ISO)
                </label>
                <input
                  id="comp-currency"
                  type="text"
                  maxLength={3}
                  className={styles.input}
                  value={companyCurrency}
                  onChange={(e) => setCompanyCurrency(e.target.value.toUpperCase())}
                  required
                />
              </div>
            </div>

            <div className={styles.inlineRow}>
              <button type="submit" className={styles.primaryBtn} disabled={submitting}>
                {submitting ? 'Creating...' : 'Save Company'}
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setShowCreateCompany(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Type / Metadata</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredRecords.map((row) => (
                <tr key={row.id}>
                  <td className={styles.mono}>{row.code}</td>
                  <td>
                    <strong>{row.name}</strong>
                  </td>
                  <td className={styles.mutedCopy}>
                    {activeEntityTab === 'companies'
                      ? `${row.base_currency || 'USD'} · ${row.timezone || 'UTC'}`
                      : activeEntityTab === 'branches'
                        ? `${row.branch_type || 'BRANCH'}`
                        : activeEntityTab === 'locations'
                          ? `${row.location_type || 'LOCATION'}`
                          : activeEntityTab === 'fiscalYears'
                            ? `${String(row.start_date || '').slice(0, 10)} → ${String(
                                row.end_date || ''
                              ).slice(0, 10)}`
                            : 'Organizational Unit'}
                  </td>
                  <td>
                    <StatusBadge
                      label={row.status || (row.is_default ? 'DEFAULT' : 'ACTIVE')}
                      variant="success"
                    />
                  </td>
                  <td>
                    {activeEntityTab === 'companies' ? (
                      <Link href={`/organization/companies/${row.id}`}>View Detail →</Link>
                    ) : (
                      <span className={styles.mono}>{row.id.slice(0, 8)}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ListWorkspaceTemplate>
    </RouteAccessGuard>
  );
}
