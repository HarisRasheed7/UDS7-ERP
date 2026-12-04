'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  ConfirmationDialog,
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
  TextInput,
  ValidationSummary
} from '../../../components';
import { useNotifications } from '../../../hooks/useNotifications';
import { useOrganization } from '../../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../../layouts';
import { masterDataService } from '../../../services';
import workspaceStyles from '../../../app/workspace.module.css';
import hubStyles from './MasterDataHubNav.module.css';
import { MasterDataHubNav } from './MasterDataHubNav';
import { RecordAttachmentsPanel } from '../../documents/components/RecordAttachmentsPanel';
import { CustomFieldsPanel } from '../../customization/components/CustomFieldsPanel';

const { PARTY_TYPES, PERMISSIONS } = shared;

const PARTY_CONFIG = Object.freeze({
  CUSTOMER: {
    title: 'Customers Directory',
    subtitle: 'Shared tenant customer master profiles, credit limits, contacts, and addresses.',
    singular: 'Customer',
    codeLabel: 'Customer Code',
    codeField: 'customerCode',
    typeField: 'customerType',
    groupField: 'customerGroup',
    groupLabel: 'Customer Group',
    viewPermission: PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
    createPermission: PERMISSIONS.CUSTOMERS_PROFILE_CREATE,
    editPermission: PERMISSIONS.CUSTOMERS_PROFILE_EDIT,
    archivePermission: PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE,
    listFn: (ctx, query) => masterDataService.listCustomers(ctx, query),
    getFn: (ctx, id) => masterDataService.getCustomer(ctx, id),
    createFn: (ctx, payload) => masterDataService.createCustomer(ctx, payload),
    archiveFn: (ctx, id, ifMatch) => masterDataService.archiveCustomer(ctx, id, ifMatch),
    restoreFn: (ctx, id, ifMatch) => masterDataService.restoreCustomer(ctx, id, ifMatch)
  },
  SUPPLIER: {
    title: 'Suppliers Directory',
    subtitle: 'Shared tenant supplier master profiles, payment terms, lead times, and contacts.',
    singular: 'Supplier',
    codeLabel: 'Supplier Code',
    codeField: 'supplierCode',
    typeField: 'supplierType',
    groupField: 'supplierCategory',
    groupLabel: 'Supplier Category',
    viewPermission: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
    createPermission: PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
    editPermission: PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
    archivePermission: PERMISSIONS.SUPPLIERS_PROFILE_ARCHIVE,
    listFn: (ctx, query) => masterDataService.listSuppliers(ctx, query),
    getFn: (ctx, id) => masterDataService.getSupplier(ctx, id),
    createFn: (ctx, payload) => masterDataService.createSupplier(ctx, payload),
    archiveFn: (ctx, id, ifMatch) => masterDataService.archiveSupplier(ctx, id, ifMatch),
    restoreFn: (ctx, id, ifMatch) => masterDataService.restoreSupplier(ctx, id, ifMatch)
  }
});

function createInitialFormState(defaultCurrency = 'USD') {
  return {
    code: '',
    name: '',
    partyType: PARTY_TYPES.COMPANY,
    groupValue: '',
    email: '',
    phone: '',
    taxNumber: '',
    currencyCode: defaultCurrency,
    creditLimit: '0.0000',
    leadTimeDays: '0',
    contactFirstName: '',
    contactEmail: '',
    addressLine1: '',
    addressCity: '',
    addressCountryCode: 'US'
  };
}

function PartyDirectoryInner({ partyKind }) {
  const cfg = PARTY_CONFIG[partyKind];
  const { activeOrganization, activeCompanyId, activeBranchId } = useOrganization();
  const { pushNotification } = useNotifications();

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [form, setForm] = useState(() =>
    createInitialFormState(activeOrganization?.defaultCurrency || 'USD')
  );

  const [detailParty, setDetailParty] = useState(null);
  const [detailEtag, setDetailEtag] = useState(null);
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [confirming, setConfirming] = useState(false);

  const buildCtx = useCallback(() => {
    if (!activeOrganization?.id) return null;
    return {
      organizationId: activeOrganization.id,
      companyId: activeCompanyId || null,
      branchId: activeBranchId || null
    };
  }, [activeOrganization?.id, activeCompanyId, activeBranchId]);

  const loadParties = useCallback(async () => {
    const ctx = buildCtx();
    if (!ctx) return;
    setLoading(true);
    setError(null);
    try {
      const res = await cfg.listFn(ctx, {
        q: searchQuery.trim() || undefined,
        status: statusFilter || undefined,
        includeArchived: statusFilter === 'ARCHIVED' ? 'true' : undefined,
        pageSize: 50
      });
      setRows(partyKind === 'CUSTOMER' ? res.customers : res.suppliers);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [buildCtx, cfg, partyKind, searchQuery, statusFilter]);

  useEffect(() => {
    loadParties();
  }, [loadParties]);

  async function handleInspect(id) {
    const ctx = buildCtx();
    if (!ctx) return;
    try {
      const res = await cfg.getFn(ctx, id);
      setDetailParty(partyKind === 'CUSTOMER' ? res.customer : res.supplier);
      setDetailEtag(res.etag || null);
    } catch (err) {
      pushNotification({
        title: `Failed to load ${cfg.singular}`,
        message: err.message,
        tone: 'danger'
      });
    }
  }

  async function handleCreateSubmit(event) {
    event.preventDefault();
    const ctx = buildCtx();
    if (!ctx) return;

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        ...(activeCompanyId ? { companyId: activeCompanyId } : {}),
        ...(activeBranchId ? { branchId: activeBranchId } : {}),
        [cfg.codeField]: form.code.trim(),
        name: form.name.trim(),
        [cfg.typeField]: form.partyType,
        ...(form.groupValue.trim() ? { [cfg.groupField]: form.groupValue.trim() } : {}),
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
        ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
        ...(form.taxNumber.trim() ? { taxNumber: form.taxNumber.trim() } : {}),
        currencyCode: form.currencyCode.trim().toUpperCase() || 'USD',
        ...(partyKind === 'CUSTOMER'
          ? { creditLimit: form.creditLimit || '0.0000' }
          : { leadTimeDays: Number(form.leadTimeDays || 0) }),
        ...(form.contactFirstName.trim()
          ? {
              primaryContact: {
                firstName: form.contactFirstName.trim(),
                ...(form.contactEmail.trim() ? { email: form.contactEmail.trim() } : {})
              }
            }
          : {}),
        ...(form.addressLine1.trim() && form.addressCity.trim()
          ? {
              billingAddress: {
                addressType: 'BILLING',
                line1: form.addressLine1.trim(),
                city: form.addressCity.trim(),
                countryCode: form.addressCountryCode.trim().toUpperCase() || 'US'
              }
            }
          : {})
      };

      await cfg.createFn(ctx, payload);
      pushNotification({ title: `${cfg.singular} created`, tone: 'success' });
      setCreateOpen(false);
      setForm(createInitialFormState(activeOrganization?.defaultCurrency || 'USD'));
      await loadParties();
    } catch (err) {
      setFormError({
        message: err.message || `Could not save ${cfg.singular}.`,
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleArchiveOrRestore() {
    if (!confirmTarget) return;
    const ctx = buildCtx();
    if (!ctx) return;

    setConfirming(true);
    try {
      const isArchived = confirmTarget.status === 'ARCHIVED';
      const versionTag =
        detailEtag && detailParty?.id === confirmTarget.id
          ? detailEtag
          : `"v${confirmTarget.version}"`;
      if (isArchived) {
        await cfg.restoreFn(ctx, confirmTarget.id, versionTag);
        pushNotification({ title: `${cfg.singular} restored`, tone: 'success' });
      } else {
        await cfg.archiveFn(ctx, confirmTarget.id, versionTag);
        pushNotification({ title: `${cfg.singular} archived`, tone: 'warning' });
      }
      setConfirmTarget(null);
      setDetailParty(null);
      await loadParties();
    } catch (err) {
      pushNotification({ title: 'Action failed', message: err.message, tone: 'danger' });
    } finally {
      setConfirming(false);
    }
  }

  return (
    <ListWorkspaceTemplate
      title={cfg.title}
      subtitle={cfg.subtitle}
      statusBadge={<StatusBadge label={`${rows.length} Records`} variant="info" showDot />}
      actions={
        <PermissionGate permission={cfg.createPermission}>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            New {cfg.singular}
          </Button>
        </PermissionGate>
      }
      toolbar={
        <div className={workspaceStyles.fieldStack}>
          <MasterDataHubNav />
          <FilterBar
            searchId={`${partyKind.toLowerCase()}-search`}
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder={`Search ${cfg.singular.toLowerCase()} by code, name, tax ID, or email...`}
            hasActiveFilters={Boolean(searchQuery || statusFilter)}
            onResetFilters={() => {
              setSearchQuery('');
              setStatusFilter('');
            }}
            filters={
              <div>
                <label htmlFor={`${partyKind.toLowerCase()}-status-filter`} className="srOnly">
                  Lifecycle status filter
                </label>
                <SelectInput
                  id={`${partyKind.toLowerCase()}-status-filter`}
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="">Active &amp; Inactive</option>
                  <option value="ACTIVE">Active Only</option>
                  <option value="INACTIVE">Inactive Only</option>
                  <option value="ARCHIVED">Archived Only</option>
                </SelectInput>
              </div>
            }
          />
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadParties}
      isEmpty={rows.length === 0}
      emptyState={
        <EmptyState
          eyebrow="Shared Party Foundation"
          title={`No ${cfg.singular.toLowerCase()} records matched`}
          description={`Create reusable ${cfg.singular.toLowerCase()} profiles without duplicating records across Sales, Purchasing, and Finance.`}
        />
      }
    >
      <DataTable
        caption={`${cfg.title} table`}
        rows={rows}
        columns={[
          {
            key: cfg.codeField,
            label: 'Code',
            sortable: true,
            render: (r) => <span className={workspaceStyles.mono}>{r[cfg.codeField]}</span>
          },
          { key: 'name', label: 'Name', sortable: true },
          {
            key: cfg.typeField,
            label: 'Type',
            render: (r) => <StatusBadge label={r[cfg.typeField]} variant="neutral" />
          },
          { key: 'currencyCode', label: 'Currency' },
          {
            key: partyKind === 'CUSTOMER' ? 'creditLimit' : 'leadTimeDays',
            label: partyKind === 'CUSTOMER' ? 'Credit Limit' : 'Lead Days',
            render: (r) =>
              partyKind === 'CUSTOMER' ? `${r.currencyCode} ${r.creditLimit}` : `${r.leadTimeDays}d`
          },
          {
            key: 'status',
            label: 'Status',
            sortable: true,
            render: (r) => (
              <StatusBadge
                label={r.status}
                variant={
                  r.status === 'ACTIVE'
                    ? 'success'
                    : r.status === 'ARCHIVED'
                      ? 'warning'
                      : 'neutral'
                }
              />
            )
          },
          {
            key: 'actions',
            label: 'Actions',
            render: (r) => (
              <div className={workspaceStyles.inlineRow}>
                <Button size="sm" variant="secondary" onClick={() => handleInspect(r.id)}>
                  Details
                </Button>
                <PermissionGate permission={cfg.archivePermission}>
                  <Button size="sm" variant="secondary" onClick={() => setConfirmTarget(r)}>
                    {r.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
                  </Button>
                </PermissionGate>
              </div>
            )
          }
        ]}
      />

      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title={`Create ${cfg.singular}`}
        subtitle="Normalized identity, credit/payment settings, and reusable contact + address."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="party-create-form" variant="primary" loading={submitting}>
              Save {cfg.singular}
            </Button>
          </>
        }
      >
        <form
          id="party-create-form"
          className={workspaceStyles.fieldStack}
          onSubmit={handleCreateSubmit}
        >
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}

          <section className={hubStyles.groupSection}>
            <h3 className={hubStyles.groupTitle}>Identity &amp; Commercial Defaults</h3>
            <div className={workspaceStyles.formGrid}>
              <FormField id="party-code" label={cfg.codeLabel} required>
                <TextInput
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value })}
                  required
                />
              </FormField>
              <FormField id="party-name" label="Legal / Display Name" required>
                <TextInput
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                />
              </FormField>
              <FormField id="party-type" label="Entity Type">
                <SelectInput
                  value={form.partyType}
                  onChange={(e) => setForm({ ...form, partyType: e.target.value })}
                >
                  <option value="COMPANY">Company</option>
                  <option value="INDIVIDUAL">Individual</option>
                  <option value="ORGANIZATION">Organization</option>
                  <option value="GROUP">Group</option>
                </SelectInput>
              </FormField>
              <FormField id="party-group" label={cfg.groupLabel}>
                <TextInput
                  value={form.groupValue}
                  onChange={(e) => setForm({ ...form, groupValue: e.target.value })}
                />
              </FormField>
              <FormField id="party-tax" label="Tax Registration Number">
                <TextInput
                  value={form.taxNumber}
                  onChange={(e) => setForm({ ...form, taxNumber: e.target.value })}
                />
              </FormField>
              <FormField id="party-currency" label="Currency (ISO 3)">
                <TextInput
                  value={form.currencyCode}
                  onChange={(e) => setForm({ ...form, currencyCode: e.target.value })}
                  maxLength={3}
                />
              </FormField>
              {partyKind === 'CUSTOMER' ? (
                <FormField id="party-credit-limit" label="Credit Limit">
                  <TextInput
                    value={form.creditLimit}
                    onChange={(e) => setForm({ ...form, creditLimit: e.target.value })}
                  />
                </FormField>
              ) : (
                <FormField id="party-lead-days" label="Default Lead Time (Days)">
                  <TextInput
                    type="number"
                    min="0"
                    value={form.leadTimeDays}
                    onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })}
                  />
                </FormField>
              )}
            </div>
          </section>

          <section className={hubStyles.groupSection}>
            <h3 className={hubStyles.groupTitle}>Primary Contact &amp; Billing Address</h3>
            <div className={workspaceStyles.formGrid}>
              <FormField id="party-contact-name" label="Contact First Name">
                <TextInput
                  value={form.contactFirstName}
                  onChange={(e) => setForm({ ...form, contactFirstName: e.target.value })}
                />
              </FormField>
              <FormField id="party-email" label="Primary Email">
                <TextInput
                  type="email"
                  value={form.email}
                  onChange={(e) =>
                    setForm({ ...form, email: e.target.value, contactEmail: e.target.value })
                  }
                />
              </FormField>
              <FormField id="party-phone" label="Phone">
                <TextInput
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </FormField>
              <FormField id="party-addr-line1" label="Billing Street Line 1">
                <TextInput
                  value={form.addressLine1}
                  onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
                />
              </FormField>
              <FormField id="party-addr-city" label="City">
                <TextInput
                  value={form.addressCity}
                  onChange={(e) => setForm({ ...form, addressCity: e.target.value })}
                />
              </FormField>
              <FormField id="party-addr-country" label="Country (ISO 2)">
                <TextInput
                  value={form.addressCountryCode}
                  onChange={(e) => setForm({ ...form, addressCountryCode: e.target.value })}
                  maxLength={2}
                />
              </FormField>
            </div>
          </section>
        </form>
      </Modal>

      <Drawer
        isOpen={Boolean(detailParty)}
        onClose={() => setDetailParty(null)}
        title={detailParty ? `${detailParty[cfg.codeField]} — ${detailParty.name}` : cfg.singular}
        subtitle="Normalized contacts, addresses, and commercial settings"
      >
        {detailParty ? (
          <div className={workspaceStyles.fieldStack}>
            <div className={workspaceStyles.inlineRow}>
              <StatusBadge label={detailParty.status} variant="info" />
              <StatusBadge label={detailParty[cfg.typeField]} variant="neutral" />
            </div>
            <p className={workspaceStyles.mutedCopy}>
              Tax ID: {detailParty.taxNumber || '—'} · Currency: {detailParty.currencyCode} ·
              Version: {detailParty.version}
            </p>
            <h3 className={hubStyles.groupTitle}>
              Linked Reusable Contacts ({detailParty.contacts?.length || 0})
            </h3>
            <ul className={workspaceStyles.fieldStack}>
              {(detailParty.contacts || []).map((c) => (
                <li key={c.id} className={workspaceStyles.actionTile}>
                  <strong>{c.fullName}</strong>
                  <span>{c.email || c.phone || 'No contact endpoint'}</span>
                </li>
              ))}
            </ul>
            <h3 className={hubStyles.groupTitle}>
              Linked Reusable Addresses ({detailParty.addresses?.length || 0})
            </h3>
            <ul className={workspaceStyles.fieldStack}>
              {(detailParty.addresses || []).map((a) => (
                <li key={a.id} className={workspaceStyles.actionTile}>
                  <strong>{a.addressType}</strong>
                  <span>
                    {a.line1}, {a.city} ({a.countryCode})
                  </span>
                </li>
              ))}
            </ul>
            <RecordAttachmentsPanel
              entityType={partyKind}
              entityId={detailParty.id}
              entityLabel={detailParty.name}
            />
            <CustomFieldsPanel
              entityType={partyKind}
              entityId={detailParty.id}
              entityStatus={detailParty.status}
              entityLabel={detailParty.name}
            />
          </div>
        ) : null}
      </Drawer>

      <ConfirmationDialog
        isOpen={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        onConfirm={handleArchiveOrRestore}
        title={
          confirmTarget?.status === 'ARCHIVED'
            ? `Restore ${cfg.singular}`
            : `Archive ${cfg.singular}`
        }
        message={
          confirmTarget?.status === 'ARCHIVED'
            ? `Restore "${confirmTarget?.name}" back to active catalog use?`
            : `Archive "${confirmTarget?.name}" instead of deleting so historical orders and ledgers remain intact?`
        }
        confirmLabel={confirmTarget?.status === 'ARCHIVED' ? 'Restore Record' : 'Archive Record'}
        destructive={confirmTarget?.status !== 'ARCHIVED'}
        confirming={confirming}
      />
    </ListWorkspaceTemplate>
  );
}

export function PartyDirectoryWorkspace({ partyKind }) {
  const cfg = PARTY_CONFIG[partyKind];
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title={cfg.title}
      anyPermissions={[cfg.viewPermission]}
    >
      <PartyDirectoryInner partyKind={partyKind} />
    </RouteAccessGuard>
  );
}
