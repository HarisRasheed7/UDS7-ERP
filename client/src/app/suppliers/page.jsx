'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  FilterBar,
  FormField,
  MetricCard,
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
import { masterDataService, supplierService } from '../../services';
import styles from '../workspace.module.css';
import supStyles from './suppliers.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
    case 'ACTIVE':
    case 'VERIFIED':
    case 'LOW':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'PENDING':
    case 'MEDIUM':
    case 'DRAFT':
      return 'warning';
    case 'REJECTED':
    case 'SUSPENDED':
    case 'EXPIRED':
    case 'HIGH':
    case 'CRITICAL':
      return 'danger';
    default:
      return 'neutral';
  }
}

function SuppliersWorkspaceBody() {
  const { activeOrganization, activeScope } = useOrganization();
  const notify = useNotifications();

  const tenantContext = useMemo(
    () =>
      activeOrganization
        ? {
            organizationId: activeOrganization.id,
            companyId: activeScope?.companyId || null,
            branchId: activeScope?.branchId || null
          }
        : null,
    [activeOrganization, activeScope]
  );

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorBanner, setErrorBanner] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [suppliersList, setSuppliersList] = useState([]);
  const [products, setProducts] = useState([]);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [detailTab, setDetailTab] = useState('governance');
  const [supplierDetail, setSupplierDetail] = useState(null);

  const [dupModalOpen, setDupModalOpen] = useState(false);
  const [dupForm, setDupForm] = useState({ name: '', taxNumber: '', iban: '' });
  const [dupResult, setDupResult] = useState(null);

  const [govForm, setGovForm] = useState({
    riskTier: 'LOW',
    creditLimit: '0.0000',
    creditHold: false,
    holdReason: '',
    bankName: '',
    bankAccountNumber: '',
    iban: '',
    withholdingTaxRatePct: '0.0000'
  });

  const [contactForm, setContactForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    roleLabel: 'COMMERCIAL',
    isPrimary: true
  });

  const [catalogForm, setCatalogForm] = useState({
    productId: '',
    supplierSku: '',
    agreedUnitPrice: '25.00',
    minOrderQty: '1',
    contractLeadTimeDays: '7',
    isPreferred: true
  });

  const [docForm, setDocForm] = useState({
    docType: 'TAX_CERT',
    title: '',
    referenceNumber: '',
    expiryDate: ''
  });

  const [reviewForm, setReviewForm] = useState({
    reviewPeriod: '2026-Q4',
    onTimeScore: '95',
    qualityScore: '96',
    costScore: '90',
    responsivenessScore: '92',
    reviewNotes: ''
  });

  const loadDirectory = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [supRes, prodRes] = await Promise.all([
        supplierService.listSuppliers(tenantContext, {
          pageSize: 50,
          q: searchQuery || undefined
        }),
        masterDataService
          .listProducts(tenantContext, { pageSize: 100 })
          .catch(() => ({ items: [] }))
      ]);
      setSuppliersList(supRes.items || []);
      setProducts(prodRes.items || []);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load supplier governance directory.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, searchQuery]);

  useEffect(() => {
    loadDirectory();
  }, [loadDirectory]);

  const loadDetail = useCallback(
    async (supplierId) => {
      if (!tenantContext || !supplierId) return;
      try {
        const detail = await supplierService.getSupplierDetail(tenantContext, supplierId);
        setSupplierDetail(detail);
        const g = detail.governance || {};
        setGovForm({
          riskTier: g.riskTier || detail.riskTier || 'LOW',
          creditLimit: g.creditLimit || '0.0000',
          creditHold: Boolean(g.creditHold),
          holdReason: g.holdReason || '',
          bankName: g.bankName || '',
          bankAccountNumber: g.bankAccountNumber || '',
          iban: g.iban || '',
          withholdingTaxRatePct: g.withholdingTaxRatePct || '0.0000'
        });
        setCatalogForm((prev) => ({
          ...prev,
          productId: prev.productId || products[0]?.id || ''
        }));
      } catch (err) {
        setErrorBanner(err.message || 'Unable to load supplier 360 detail.');
      }
    },
    [tenantContext, products]
  );

  const openSupplier360 = async (row) => {
    setDetailTab('governance');
    await loadDetail(row.id);
    setDetailModalOpen(true);
  };

  const handleDuplicateCheck = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await supplierService.checkDuplicates(tenantContext, {
        name: dupForm.name || undefined,
        taxNumber: dupForm.taxNumber || undefined,
        iban: dupForm.iban || undefined
      });
      setDupResult(res);
    } catch (err) {
      setErrorBanner(err.message || 'Duplicate check failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveGovernance = async (e) => {
    e.preventDefault();
    if (!supplierDetail) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await supplierService.upsertGovernance(tenantContext, supplierDetail.id, {
        riskTier: govForm.riskTier,
        creditLimit: govForm.creditLimit,
        creditHold: govForm.creditHold,
        holdReason: govForm.holdReason || null,
        bankName: govForm.bankName || null,
        bankAccountNumber: govForm.bankAccountNumber || null,
        iban: govForm.iban || null,
        withholdingTaxRatePct: govForm.withholdingTaxRatePct
      });
      notify.success('Supplier governance and terms updated.');
      await loadDirectory();
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to update supplier governance.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLifecycleAction = async (action) => {
    if (!supplierDetail) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      if (action === 'SUBMIT') {
        await supplierService.submitForApproval(tenantContext, supplierDetail.id);
      } else {
        await supplierService.decideApproval(tenantContext, supplierDetail.id, {
          decision: action,
          reason: `Updated via supplier lifecycle console (${action})`
        });
      }
      notify.success(`Supplier ${supplierDetail.supplierCode} lifecycle updated (${action}).`);
      await loadDirectory();
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Lifecycle transition failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddContact = async (e) => {
    e.preventDefault();
    if (!supplierDetail) return;
    setSubmitting(true);
    try {
      await supplierService.attachContact(tenantContext, supplierDetail.id, contactForm);
      notify.success('Supplier contact attached.');
      setContactForm({
        fullName: '',
        email: '',
        phone: '',
        roleLabel: 'COMMERCIAL',
        isPrimary: false
      });
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to add contact.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCatalogItem = async (e) => {
    e.preventDefault();
    if (!supplierDetail) return;
    setSubmitting(true);
    try {
      await supplierService.upsertCatalogItem(tenantContext, supplierDetail.id, catalogForm);
      notify.success('Supplier catalog price agreement saved.');
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to save catalog contract.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddDoc = async (e) => {
    e.preventDefault();
    if (!supplierDetail) return;
    setSubmitting(true);
    try {
      await supplierService.addComplianceDoc(tenantContext, supplierDetail.id, {
        docType: docForm.docType,
        title: docForm.title,
        referenceNumber: docForm.referenceNumber || null,
        expiryDate: docForm.expiryDate || null
      });
      notify.success('Compliance document registered.');
      setDocForm({ docType: 'TAX_CERT', title: '', referenceNumber: '', expiryDate: '' });
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to register compliance doc.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishReview = async (e) => {
    e.preventDefault();
    if (!supplierDetail) return;
    setSubmitting(true);
    try {
      await supplierService.createPerformanceReview(tenantContext, supplierDetail.id, reviewForm);
      notify.success('Supplier scorecard review published.');
      await loadDetail(supplierDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to publish performance review.');
    } finally {
      setSubmitting(false);
    }
  };

  const approvedCount = suppliersList.filter((s) => s.onboardingStatus === 'APPROVED').length;
  const pendingCount = suppliersList.filter(
    (s) => s.onboardingStatus === 'PENDING_APPROVAL'
  ).length;
  const holdCount = suppliersList.filter((s) => s.creditHold).length;

  const productOptions = useMemo(
    () =>
      products.map((p) => ({
        value: p.id,
        label: `${p.sku} · ${p.name}`
      })),
    [products]
  );

  return (
    <ListWorkspaceTemplate
      title="Supplier Relationship & Governance"
      subtitle="Unified supplier identities connected to Purchasing & AP: onboarding approvals, credit holds, restricted banking access, catalog pricing, compliance, and live scorecards."
      statusBadge={<StatusBadge label="Phase 24 · Active Engine" variant="success" />}
      primaryAction={
        <Button type="button" variant="secondary" onClick={() => setDupModalOpen(true)}>
          Run Duplicate Scan
        </Button>
      }
      filterBar={
        <FilterBar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Filter supplier code, name, or email..."
          actions={
            <Button type="button" variant="secondary" onClick={loadDirectory}>
              Refresh
            </Button>
          }
        />
      }
    >
      {errorBanner ? <ValidationSummary errors={[{ message: errorBanner }]} /> : null}

      <div className={supStyles.kpiGrid}>
        <MetricCard label="Unified Suppliers" value={String(suppliersList.length)} />
        <MetricCard label="Approved Vendors" value={String(approvedCount)} />
        <MetricCard label="Pending Approval" value={String(pendingCount)} />
        <MetricCard label="Credit / Purchasing Holds" value={String(holdCount)} />
      </div>

      <div className={supStyles.panelCard}>
        <h2 className={supStyles.panelTitle}>Supplier Governance Directory</h2>
        {suppliersList.length === 0 && !loading ? (
          <EmptyState
            eyebrow="No Suppliers"
            title="No supplier profiles found"
            description="Onboard suppliers in Master Data Hub and manage approvals, banking, catalog pricing, and scorecards here."
          />
        ) : (
          <DataTable
            rows={suppliersList}
            loading={loading}
            columns={[
              { key: 'supplierCode', header: 'Code' },
              { key: 'name', header: 'Supplier Name' },
              {
                key: 'onboardingStatus',
                header: 'Onboarding',
                render: (r) => (
                  <StatusBadge
                    label={r.onboardingStatus}
                    variant={statusVariant(r.onboardingStatus)}
                  />
                )
              },
              {
                key: 'creditHold',
                header: 'Credit Status',
                render: (r) => (
                  <StatusBadge
                    label={r.creditHold ? 'CREDIT HOLD' : 'CLEAR'}
                    variant={r.creditHold ? 'danger' : 'success'}
                  />
                )
              },
              { key: 'paymentTermCode', header: 'Terms' },
              { key: 'leadTimeDays', header: 'Lead (Days)' },
              {
                key: 'actions',
                header: 'Actions',
                render: (r) => (
                  <Button type="button" variant="secondary" onClick={() => openSupplier360(r)}>
                    Open Supplier 360
                  </Button>
                )
              }
            ]}
          />
        )}
      </div>

      {/* Duplicate Detection Modal */}
      <Modal
        open={dupModalOpen}
        onClose={() => setDupModalOpen(false)}
        title="Duplicate Supplier Check"
      >
        <form className={styles.formStack} onSubmit={handleDuplicateCheck}>
          <div className={supStyles.formGrid}>
            <FormField label="Legal Name">
              <TextInput
                value={dupForm.name}
                onChange={(e) => setDupForm({ ...dupForm, name: e.target.value })}
              />
            </FormField>
            <FormField label="Tax Number">
              <TextInput
                value={dupForm.taxNumber}
                onChange={(e) => setDupForm({ ...dupForm, taxNumber: e.target.value })}
              />
            </FormField>
            <FormField label="IBAN">
              <TextInput
                value={dupForm.iban}
                onChange={(e) => setDupForm({ ...dupForm, iban: e.target.value })}
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={submitting}>
            Scan Organization Suppliers
          </Button>
          {dupResult ? (
            <div className={supStyles.hintBanner}>
              {dupResult.hasDuplicates
                ? `Found ${dupResult.matches.length} potential duplicate(s): ${dupResult.matches.map((m) => `${m.supplierCode} (${m.name})`).join(', ')}`
                : 'No matching active suppliers found.'}
            </div>
          ) : null}
        </form>
      </Modal>

      {/* Supplier 360 Modal */}
      <Modal
        open={detailModalOpen && Boolean(supplierDetail)}
        onClose={() => setDetailModalOpen(false)}
        title={
          supplierDetail
            ? `${supplierDetail.supplierCode} · ${supplierDetail.name}`
            : 'Supplier 360'
        }
      >
        {supplierDetail ? (
          <div className={styles.formStack}>
            <div className={supStyles.hintBanner}>
              Onboarding: <strong>{supplierDetail.onboardingStatus}</strong> · Credit Hold:{' '}
              <strong>{supplierDetail.creditHold ? 'ON HOLD' : 'CLEAR'}</strong> · Financial Fields:{' '}
              <strong>
                {supplierDetail.restrictedFieldsRedacted ? 'Redacted (Restricted)' : 'Unlocked'}
              </strong>
            </div>

            <div className={supStyles.tabBar} role="tablist" aria-label="Supplier 360 Sections">
              {[
                { key: 'governance', label: 'Governance & Financial' },
                { key: 'contacts', label: `Contacts (${supplierDetail.contacts?.length || 0})` },
                { key: 'catalog', label: `Catalog (${supplierDetail.catalogItems?.length || 0})` },
                {
                  key: 'docs',
                  label: `Compliance (${supplierDetail.complianceDocuments?.length || 0})`
                },
                { key: 'performance', label: 'KPIs & Scorecards' },
                { key: 'history', label: `History (${supplierDetail.history?.length || 0})` }
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={detailTab === t.key}
                  className={`${supStyles.tabBtn} ${detailTab === t.key ? supStyles.tabBtnActive : ''}`}
                  onClick={() => setDetailTab(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {detailTab === 'governance' ? (
              <div className={styles.formStack}>
                <div className={supStyles.actionRow}>
                  {['DRAFT', 'REJECTED'].includes(supplierDetail.onboardingStatus) ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_EDIT]}>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={submitting}
                        onClick={() => handleLifecycleAction('SUBMIT')}
                      >
                        Submit for Approval
                      </Button>
                    </PermissionGate>
                  ) : null}
                  {supplierDetail.onboardingStatus === 'PENDING_APPROVAL' ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_APPROVE]}>
                      <Button
                        type="button"
                        variant="primary"
                        disabled={submitting}
                        onClick={() => handleLifecycleAction('APPROVE')}
                      >
                        Approve Vendor (SoD)
                      </Button>
                    </PermissionGate>
                  ) : null}
                  {supplierDetail.onboardingStatus === 'APPROVED' ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_APPROVE]}>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={submitting}
                        onClick={() => handleLifecycleAction('SUSPEND')}
                      >
                        Suspend Supplier
                      </Button>
                    </PermissionGate>
                  ) : null}
                  {supplierDetail.onboardingStatus === 'SUSPENDED' ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_APPROVE]}>
                      <Button
                        type="button"
                        variant="primary"
                        disabled={submitting}
                        onClick={() => handleLifecycleAction('REACTIVATE')}
                      >
                        Reactivate Supplier
                      </Button>
                    </PermissionGate>
                  ) : null}
                </div>

                <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_FINANCIAL_MANAGE]}>
                  <form className={styles.formStack} onSubmit={handleSaveGovernance}>
                    <div className={supStyles.formGrid}>
                      <FormField label="Risk Tier">
                        <SelectInput
                          value={govForm.riskTier}
                          options={[
                            { value: 'LOW', label: 'Low Risk' },
                            { value: 'MEDIUM', label: 'Medium Risk' },
                            { value: 'HIGH', label: 'High Risk' },
                            { value: 'CRITICAL', label: 'Critical' }
                          ]}
                          onChange={(e) => setGovForm({ ...govForm, riskTier: e.target.value })}
                        />
                      </FormField>
                      <FormField label="Credit Limit">
                        <TextInput
                          value={govForm.creditLimit}
                          onChange={(e) => setGovForm({ ...govForm, creditLimit: e.target.value })}
                        />
                      </FormField>
                      <FormField label="Bank Name">
                        <TextInput
                          value={govForm.bankName}
                          onChange={(e) => setGovForm({ ...govForm, bankName: e.target.value })}
                        />
                      </FormField>
                      <FormField label="Account Number (Restricted)">
                        <TextInput
                          value={govForm.bankAccountNumber}
                          onChange={(e) =>
                            setGovForm({ ...govForm, bankAccountNumber: e.target.value })
                          }
                        />
                      </FormField>
                      <FormField label="IBAN (Restricted)">
                        <TextInput
                          value={govForm.iban}
                          onChange={(e) => setGovForm({ ...govForm, iban: e.target.value })}
                        />
                      </FormField>
                      <FormField label="Withholding Tax %">
                        <TextInput
                          value={govForm.withholdingTaxRatePct}
                          onChange={(e) =>
                            setGovForm({ ...govForm, withholdingTaxRatePct: e.target.value })
                          }
                        />
                      </FormField>
                    </div>
                    <Checkbox
                      label="Place Supplier on Credit Hold (Blocks New POs)"
                      checked={govForm.creditHold}
                      onChange={(e) => setGovForm({ ...govForm, creditHold: e.target.checked })}
                    />
                    {govForm.creditHold ? (
                      <FormField label="Hold Reason">
                        <TextInput
                          value={govForm.holdReason}
                          onChange={(e) => setGovForm({ ...govForm, holdReason: e.target.value })}
                        />
                      </FormField>
                    ) : null}
                    <Button type="submit" variant="primary" disabled={submitting}>
                      Save Restricted Financial & Risk Terms
                    </Button>
                  </form>
                </PermissionGate>
              </div>
            ) : null}

            {detailTab === 'contacts' ? (
              <div className={styles.formStack}>
                <DataTable
                  rows={supplierDetail.contacts || []}
                  columns={[
                    { key: 'fullName', header: 'Name' },
                    { key: 'roleLabel', header: 'Role' },
                    { key: 'email', header: 'Email' },
                    { key: 'phone', header: 'Phone' }
                  ]}
                />
                <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_EDIT]}>
                  <form className={supStyles.formGrid} onSubmit={handleAddContact}>
                    <FormField label="Full Name" required>
                      <TextInput
                        value={contactForm.fullName}
                        onChange={(e) =>
                          setContactForm({ ...contactForm, fullName: e.target.value })
                        }
                        required
                      />
                    </FormField>
                    <FormField label="Email">
                      <TextInput
                        value={contactForm.email}
                        onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                      />
                    </FormField>
                    <FormField label="Role">
                      <TextInput
                        value={contactForm.roleLabel}
                        onChange={(e) =>
                          setContactForm({ ...contactForm, roleLabel: e.target.value })
                        }
                      />
                    </FormField>
                    <Button type="submit" variant="primary" disabled={submitting}>
                      Attach Contact
                    </Button>
                  </form>
                </PermissionGate>
              </div>
            ) : null}

            {detailTab === 'catalog' ? (
              <div className={styles.formStack}>
                <DataTable
                  rows={supplierDetail.catalogItems || []}
                  columns={[
                    { key: 'productSku', header: 'Product SKU' },
                    { key: 'supplierSku', header: 'Vendor SKU' },
                    { key: 'agreedUnitPrice', header: 'Contract Price' },
                    { key: 'minOrderQty', header: 'MOQ' },
                    { key: 'contractLeadTimeDays', header: 'Lead (Days)' }
                  ]}
                />
                <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_CATALOG_MANAGE]}>
                  <form className={supStyles.formGrid} onSubmit={handleSaveCatalogItem}>
                    <FormField label="Product" required>
                      <SelectInput
                        value={catalogForm.productId}
                        options={productOptions}
                        onChange={(e) =>
                          setCatalogForm({ ...catalogForm, productId: e.target.value })
                        }
                      />
                    </FormField>
                    <FormField label="Vendor SKU">
                      <TextInput
                        value={catalogForm.supplierSku}
                        onChange={(e) =>
                          setCatalogForm({ ...catalogForm, supplierSku: e.target.value })
                        }
                      />
                    </FormField>
                    <FormField label="Agreed Price" required>
                      <TextInput
                        value={catalogForm.agreedUnitPrice}
                        onChange={(e) =>
                          setCatalogForm({ ...catalogForm, agreedUnitPrice: e.target.value })
                        }
                      />
                    </FormField>
                    <Button type="submit" variant="primary" disabled={submitting}>
                      Save SKU Contract
                    </Button>
                  </form>
                </PermissionGate>
              </div>
            ) : null}

            {detailTab === 'docs' ? (
              <div className={styles.formStack}>
                <DataTable
                  rows={supplierDetail.complianceDocuments || []}
                  columns={[
                    { key: 'docType', header: 'Type' },
                    { key: 'title', header: 'Title' },
                    { key: 'expiryDate', header: 'Expiry' },
                    {
                      key: 'verificationStatus',
                      header: 'Status',
                      render: (r) => (
                        <StatusBadge
                          label={r.verificationStatus}
                          variant={statusVariant(r.verificationStatus)}
                        />
                      )
                    }
                  ]}
                />
                <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_DOCUMENTS_MANAGE]}>
                  <form className={supStyles.formGrid} onSubmit={handleAddDoc}>
                    <FormField label="Doc Type">
                      <SelectInput
                        value={docForm.docType}
                        options={[
                          { value: 'TAX_CERT', label: 'Tax Certificate' },
                          { value: 'INSURANCE', label: 'Insurance' },
                          { value: 'ISO_CERT', label: 'ISO / Quality Cert' },
                          { value: 'CONTRACT_SLA', label: 'Contract / SLA' }
                        ]}
                        onChange={(e) => setDocForm({ ...docForm, docType: e.target.value })}
                      />
                    </FormField>
                    <FormField label="Document Title" required>
                      <TextInput
                        value={docForm.title}
                        onChange={(e) => setDocForm({ ...docForm, title: e.target.value })}
                        required
                      />
                    </FormField>
                    <FormField label="Expiry Date (YYYY-MM-DD)">
                      <TextInput
                        value={docForm.expiryDate}
                        onChange={(e) => setDocForm({ ...docForm, expiryDate: e.target.value })}
                      />
                    </FormField>
                    <Button type="submit" variant="primary" disabled={submitting}>
                      Register Document
                    </Button>
                  </form>
                </PermissionGate>
              </div>
            ) : null}

            {detailTab === 'performance' ? (
              <div className={styles.formStack}>
                {supplierDetail.performance ? (
                  <div className={supStyles.kpiGrid}>
                    <MetricCard
                      label="Total POs"
                      value={String(supplierDetail.performance.totalOrders)}
                    />
                    <MetricCard
                      label="Total Spend"
                      value={String(supplierDetail.performance.totalSpend)}
                    />
                    <MetricCard
                      label="On-Time %"
                      value={`${supplierDetail.performance.onTimeDeliveryRatePct}%`}
                    />
                    <MetricCard
                      label="Rejection Rate %"
                      value={`${supplierDetail.performance.rejectionRatePct}%`}
                    />
                  </div>
                ) : null}
                <PermissionGate anyPermissions={[PERMISSIONS.SUPPLIERS_PERFORMANCE_MANAGE]}>
                  <form className={styles.formStack} onSubmit={handlePublishReview}>
                    <div className={supStyles.formGrid}>
                      <FormField label="Period" required>
                        <TextInput
                          value={reviewForm.reviewPeriod}
                          onChange={(e) =>
                            setReviewForm({ ...reviewForm, reviewPeriod: e.target.value })
                          }
                        />
                      </FormField>
                      <FormField label="On-Time (0-100)">
                        <TextInput
                          value={reviewForm.onTimeScore}
                          onChange={(e) =>
                            setReviewForm({ ...reviewForm, onTimeScore: e.target.value })
                          }
                        />
                      </FormField>
                      <FormField label="Quality (0-100)">
                        <TextInput
                          value={reviewForm.qualityScore}
                          onChange={(e) =>
                            setReviewForm({ ...reviewForm, qualityScore: e.target.value })
                          }
                        />
                      </FormField>
                    </div>
                    <FormField label="Review Notes">
                      <TextArea
                        value={reviewForm.reviewNotes}
                        onChange={(e) =>
                          setReviewForm({ ...reviewForm, reviewNotes: e.target.value })
                        }
                      />
                    </FormField>
                    <Button type="submit" variant="primary" disabled={submitting}>
                      Publish Scorecard Review
                    </Button>
                  </form>
                </PermissionGate>
              </div>
            ) : null}

            {detailTab === 'history' ? (
              <ul className={supStyles.timelineList}>
                {(supplierDetail.history || []).map((ev) => (
                  <li key={ev.id} className={supStyles.timelineItem}>
                    <strong>{ev.eventType}</strong> — {ev.summary}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function SuppliersGovernancePage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Supplier Relationship & Governance"
      anyPermissions={[PERMISSIONS.SUPPLIERS_PROFILE_VIEW]}
    >
      <SuppliersWorkspaceBody />
    </RouteAccessGuard>
  );
}
