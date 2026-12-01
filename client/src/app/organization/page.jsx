'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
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
  StatusBadge,
  Tabs,
  TextInput,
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
  const [showCreateModal, setShowCreateModal] = useState(false);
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
      setShowCreateModal(false);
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

  const columns = [
    {
      key: 'code',
      label: 'Code',
      sortable: true,
      render: (row) => <span className={styles.mono}>{row.code}</span>
    },
    {
      key: 'name',
      label: 'Name',
      sortable: true,
      render: (row) => <strong>{row.name}</strong>
    },
    {
      key: 'metadata',
      label: 'Type / Metadata',
      render: (row) => (
        <span className={styles.mutedCopy}>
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
        </span>
      )
    },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (row) => (
        <StatusBadge
          label={row.status || (row.is_default ? 'DEFAULT' : 'ACTIVE')}
          variant="success"
        />
      )
    },
    {
      key: 'action',
      label: 'Action',
      render: (row) =>
        activeEntityTab === 'companies' ? (
          <Link href={`/organization/companies/${row.id}`}>View Detail →</Link>
        ) : (
          <span className={styles.mono}>{row.id.slice(0, 8)}</span>
        )
    }
  ];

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
              <Button variant="primary" onClick={() => setShowCreateModal(true)}>
                + New Company
              </Button>
            </PermissionGate>
            <Button variant="secondary" href="/organization/new">
              + Provision New Tenant
            </Button>
          </div>
        }
        toolbar={
          <div className={styles.fieldStack} style={{ width: '100%' }}>
            <Tabs
              label="Hierarchy Entity Types"
              activeTabId={activeEntityTab}
              onSelectTab={setActiveEntityTab}
              tabs={[
                { id: 'companies', label: 'Companies', count: companies.length },
                { id: 'branches', label: 'Branches', count: branches.length },
                { id: 'departments', label: 'Departments', count: departments.length },
                { id: 'locations', label: 'Locations', count: locations.length },
                { id: 'fiscalYears', label: 'Fiscal Years', count: fiscalYears.length }
              ]}
            />

            <FilterBar
              searchId="org-hierarchy-search"
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Filter hierarchy records by code or name..."
              hasActiveFilters={Boolean(searchQuery)}
              onResetFilters={() => setSearchQuery('')}
            />
          </div>
        }
        isEmpty={filteredRecords.length === 0}
        emptyState={
          <EmptyState
            eyebrow="Empty View"
            title={`No ${activeEntityTab} match your current filter`}
            description="Adjust the search query or switch hierarchy entity tabs to view configured tenant units."
            primaryAction={
              searchQuery ? (
                <Button variant="secondary" onClick={() => setSearchQuery('')}>
                  Clear Filter
                </Button>
              ) : null
            }
          />
        }
      >
        <DataTable
          caption="Organization hierarchy records"
          columns={columns}
          rows={filteredRecords}
        />
      </ListWorkspaceTemplate>

      <Modal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Create Legal Company"
        subtitle="Adds a subsidiary legal entity under the active organization tenant."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setShowCreateModal(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="create-company-form" variant="primary" loading={submitting}>
              {submitting ? 'Creating...' : 'Save Company'}
            </Button>
          </>
        }
      >
        <form
          id="create-company-form"
          className={styles.fieldStack}
          onSubmit={handleCreateCompany}
          noValidate
        >
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}

          <FormField id="comp-code" label="Company Code" required>
            <TextInput
              value={companyCode}
              onChange={(e) => setCompanyCode(e.target.value)}
              placeholder="SUB01"
              required
            />
          </FormField>

          <FormField id="comp-name" label="Company Name" required>
            <TextInput
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="North America Operations Ltd"
              required
            />
          </FormField>

          <FormField id="comp-currency" label="Base Currency (ISO)" required>
            <TextInput
              maxLength={3}
              value={companyCurrency}
              onChange={(e) => setCompanyCurrency(e.target.value.toUpperCase())}
              required
            />
          </FormField>
        </form>
      </Modal>
    </RouteAccessGuard>
  );
}
