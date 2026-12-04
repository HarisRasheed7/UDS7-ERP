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
  TextArea,
  TextInput,
  ValidationSummary
} from '../../../components';
import { useNotifications } from '../../../hooks/useNotifications';
import { useOrganization } from '../../../hooks/useOrganization';
import { usePermissions } from '../../../hooks/usePermissions';
import { ListWorkspaceTemplate } from '../../../layouts';
import { masterDataService } from '../../../services';
import hubStyles from '../../../modules/master-data/components/MasterDataHubNav.module.css';
import { MasterDataHubNav } from '../../../modules/master-data/components/MasterDataHubNav';
import { RecordAttachmentsPanel } from '../../../modules/documents/components/RecordAttachmentsPanel';
import { CustomFieldsPanel } from '../../../modules/customization/components/CustomFieldsPanel';
import styles from '../../workspace.module.css';

const { PERMISSIONS, PRODUCT_TYPES, TRACKING_TYPES } = shared;

function createEmptyProductForm(defaultCurrency = 'USD', defaultUomId = '') {
  return {
    sku: '',
    name: '',
    description: '',
    productType: PRODUCT_TYPES.STOCK_ITEM,
    trackingType: TRACKING_TYPES.NONE,
    defaultUomId,
    categoryId: '',
    brandId: '',
    taxProfileId: '',
    currencyCode: defaultCurrency,
    sellingPrice: '0.0000',
    standardCost: '',
    barcodeValue: ''
  };
}

function ProductsCatalogBody() {
  const { activeOrganization, activeCompanyId, activeBranchId } = useOrganization();
  const { can } = usePermissions();
  const { pushNotification } = useNotifications();

  const canViewCost = can(PERMISSIONS.PRODUCTS_COST_VIEW);
  const canEditCost = can(PERMISSIONS.PRODUCTS_COST_EDIT);

  const [products, setProducts] = useState([]);
  const [uoms, setUoms] = useState([]);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);
  const [taxProfiles, setTaxProfiles] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [form, setForm] = useState(() =>
    createEmptyProductForm(activeOrganization?.defaultCurrency || 'USD')
  );

  const [detailProduct, setDetailProduct] = useState(null);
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

  const loadCatalog = useCallback(async () => {
    const ctx = buildCtx();
    if (!ctx) return;
    setLoading(true);
    setError(null);
    try {
      const [prodRes, uomRes, catRes, brandRes, taxRes] = await Promise.all([
        masterDataService.listProducts(ctx, {
          q: searchQuery.trim() || undefined,
          productType: typeFilter || undefined,
          status: statusFilter || undefined,
          includeArchived: statusFilter === 'ARCHIVED' ? 'true' : undefined,
          pageSize: 50
        }),
        masterDataService.listUoms(ctx, { pageSize: 100 }).catch(() => ({ uoms: [] })),
        masterDataService.listCategories(ctx, { pageSize: 100 }).catch(() => []),
        masterDataService.listBrands(ctx, { pageSize: 100 }).catch(() => []),
        masterDataService.listTaxProfiles(ctx, { pageSize: 100 }).catch(() => [])
      ]);
      setProducts(prodRes.products);
      setUoms(uomRes.uoms || []);
      setCategories(catRes || []);
      setBrands(brandRes || []);
      setTaxProfiles(taxRes || []);
      setForm((prev) => ({
        ...prev,
        defaultUomId: prev.defaultUomId || uomRes.uoms?.[0]?.id || ''
      }));
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [buildCtx, searchQuery, statusFilter, typeFilter]);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  async function handleInspectProduct(id) {
    const ctx = buildCtx();
    if (!ctx) return;
    try {
      const res = await masterDataService.getProduct(ctx, id);
      setDetailProduct(res.product);
      setDetailEtag(res.etag || null);
    } catch (err) {
      pushNotification({
        title: 'Failed to inspect product',
        message: err.message,
        tone: 'danger'
      });
    }
  }

  async function handleCreateProduct(event) {
    event.preventDefault();
    const ctx = buildCtx();
    if (!ctx) return;

    setSubmitting(true);
    setFormError(null);
    try {
      const payload = {
        ...(activeCompanyId ? { companyId: activeCompanyId } : {}),
        ...(activeBranchId ? { branchId: activeBranchId } : {}),
        sku: form.sku.trim(),
        name: form.name.trim(),
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
        productType: form.productType,
        trackingType: form.trackingType,
        defaultUomId: form.defaultUomId,
        ...(form.categoryId ? { categoryId: form.categoryId } : {}),
        ...(form.brandId ? { brandId: form.brandId } : {}),
        ...(form.taxProfileId ? { taxProfileId: form.taxProfileId } : {}),
        currencyCode: form.currencyCode.trim().toUpperCase() || 'USD',
        sellingPrice: form.sellingPrice || '0.0000',
        ...(canEditCost && form.standardCost.trim()
          ? { standardCost: form.standardCost.trim() }
          : {}),
        ...(form.barcodeValue.trim()
          ? {
              barcodes: [
                {
                  barcodeType: 'CODE128',
                  barcodeValue: form.barcodeValue.trim(),
                  isPrimary: true
                }
              ]
            }
          : {})
      };

      await masterDataService.createProduct(ctx, payload);
      pushNotification({ title: 'Product created cleanly', tone: 'success' });
      setCreateOpen(false);
      setForm(
        createEmptyProductForm(activeOrganization?.defaultCurrency || 'USD', uoms[0]?.id || '')
      );
      await loadCatalog();
    } catch (err) {
      setFormError({
        message: err.message || 'Could not create product.',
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
      const versionTag =
        detailEtag && detailProduct?.id === confirmTarget.id
          ? detailEtag
          : `"v${confirmTarget.version}"`;
      if (confirmTarget.status === 'ARCHIVED') {
        await masterDataService.restoreProduct(ctx, confirmTarget.id, versionTag);
        pushNotification({ title: 'Product restored', tone: 'success' });
      } else {
        await masterDataService.archiveProduct(ctx, confirmTarget.id, versionTag);
        pushNotification({ title: 'Product archived', tone: 'warning' });
      }
      setConfirmTarget(null);
      setDetailProduct(null);
      await loadCatalog();
    } catch (err) {
      pushNotification({ title: 'Action failed', message: err.message, tone: 'danger' });
    } finally {
      setConfirming(false);
    }
  }

  const columns = [
    {
      key: 'sku',
      label: 'SKU',
      sortable: true,
      render: (r) => <span className={styles.mono}>{r.sku}</span>
    },
    { key: 'name', label: 'Product / Service', sortable: true },
    {
      key: 'productType',
      label: 'Type',
      render: (r) => <StatusBadge label={r.productType} variant="neutral" />
    },
    { key: 'defaultUomCode', label: 'Base UOM', render: (r) => r.defaultUomCode || '—' },
    {
      key: 'sellingPrice',
      label: 'Selling Price',
      render: (r) => `${r.currencyCode} ${r.sellingPrice}`
    }
  ];

  if (canViewCost) {
    columns.push({
      key: 'standardCost',
      label: 'Standard Cost',
      render: (r) =>
        r.costVisible && r.standardCost !== undefined
          ? `${r.currencyCode} ${r.standardCost}`
          : 'Restricted'
    });
  }

  columns.push(
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (r) => (
        <StatusBadge
          label={r.status}
          variant={
            r.status === 'ACTIVE' ? 'success' : r.status === 'ARCHIVED' ? 'warning' : 'neutral'
          }
        />
      )
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (r) => (
        <div className={styles.inlineRow}>
          <Button size="sm" variant="secondary" onClick={() => handleInspectProduct(r.id)}>
            Details
          </Button>
          <PermissionGate permission={PERMISSIONS.PRODUCTS_CATALOG_ARCHIVE}>
            <Button size="sm" variant="secondary" onClick={() => setConfirmTarget(r)}>
              {r.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
            </Button>
          </PermissionGate>
        </div>
      )
    }
  );

  return (
    <ListWorkspaceTemplate
      title="Products & Services Catalog"
      subtitle="Single source of truth for SKUs, categories, variants, barcodes, UOMs, and permission-separated pricing vs cost."
      statusBadge={
        <StatusBadge
          label={
            canViewCost ? `${products.length} Items (Cost Visible)` : `${products.length} Items`
          }
          variant="info"
          showDot
        />
      }
      actions={
        <PermissionGate permission={PERMISSIONS.PRODUCTS_CATALOG_CREATE}>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            New Product / Service
          </Button>
        </PermissionGate>
      }
      toolbar={
        <div className={styles.fieldStack}>
          <MasterDataHubNav />
          <FilterBar
            searchId="products-catalog-search"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Search by SKU, name, or description..."
            hasActiveFilters={Boolean(searchQuery || typeFilter || statusFilter)}
            onResetFilters={() => {
              setSearchQuery('');
              setTypeFilter('');
              setStatusFilter('');
            }}
            filters={
              <div className={styles.inlineRow}>
                <SelectInput
                  id="products-type-filter"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  aria-label="Filter by product type"
                >
                  <option value="">All Item Types</option>
                  {Object.values(PRODUCT_TYPES).map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}
                    </option>
                  ))}
                </SelectInput>
                <SelectInput
                  id="products-status-filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Filter by lifecycle status"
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
      onRetry={loadCatalog}
      isEmpty={products.length === 0}
      emptyState={
        <EmptyState
          eyebrow="Shared Catalog"
          title="No products or services found"
          description="Configure a Unit of Measure in Reference Data first, then create catalog items."
        />
      }
    >
      <DataTable
        caption="Shared organization product and service catalog"
        rows={products}
        columns={columns}
      />

      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Product / Service"
        subtitle="Define SKU, classification, UOM, pricing, and barcodes."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="product-create-form" variant="primary" loading={submitting}>
              Save Item
            </Button>
          </>
        }
      >
        <form id="product-create-form" className={styles.fieldStack} onSubmit={handleCreateProduct}>
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}

          <section className={hubStyles.groupSection}>
            <h3 className={hubStyles.groupTitle}>Catalog Identity</h3>
            <div className={styles.formGrid}>
              <FormField id="prod-sku" label="SKU" required>
                <TextInput
                  value={form.sku}
                  onChange={(e) => setForm({ ...form, sku: e.target.value })}
                  required
                />
              </FormField>
              <FormField id="prod-name" label="Item Name" required>
                <TextInput
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                />
              </FormField>
              <FormField id="prod-type" label="Product Type">
                <SelectInput
                  value={form.productType}
                  onChange={(e) => setForm({ ...form, productType: e.target.value })}
                >
                  {Object.values(PRODUCT_TYPES).map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="prod-tracking" label="Stock Tracking">
                <SelectInput
                  value={form.trackingType}
                  onChange={(e) => setForm({ ...form, trackingType: e.target.value })}
                >
                  {Object.values(TRACKING_TYPES).map((tt) => (
                    <option key={tt} value={tt}>
                      {tt}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
            </div>
            <FormField id="prod-desc" label="Description">
              <TextArea
                rows={2}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </FormField>
          </section>

          <section className={hubStyles.groupSection}>
            <h3 className={hubStyles.groupTitle}>Classification, UOM &amp; Barcodes</h3>
            <div className={styles.formGrid}>
              <FormField id="prod-uom" label="Default Unit of Measure" required>
                <SelectInput
                  value={form.defaultUomId}
                  onChange={(e) => setForm({ ...form, defaultUomId: e.target.value })}
                  required
                >
                  <option value="">Select UOM...</option>
                  {uoms.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {u.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="prod-category" label="Category">
                <SelectInput
                  value={form.categoryId}
                  onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
                >
                  <option value="">Uncategorized</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="prod-brand" label="Brand">
                <SelectInput
                  value={form.brandId}
                  onChange={(e) => setForm({ ...form, brandId: e.target.value })}
                >
                  <option value="">No Brand</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="prod-tax" label="Tax Profile">
                <SelectInput
                  value={form.taxProfileId}
                  onChange={(e) => setForm({ ...form, taxProfileId: e.target.value })}
                >
                  <option value="">No Default Tax</option>
                  {taxProfiles.map((tp) => (
                    <option key={tp.id} value={tp.id}>
                      {tp.code} ({tp.ratePercent}%)
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField id="prod-barcode" label="Primary Barcode (CODE128)">
                <TextInput
                  value={form.barcodeValue}
                  onChange={(e) => setForm({ ...form, barcodeValue: e.target.value })}
                />
              </FormField>
            </div>
          </section>

          <section className={hubStyles.groupSection}>
            <h3 className={hubStyles.groupTitle}>Pricing &amp; Cost Controls</h3>
            <div className={styles.formGrid}>
              <FormField id="prod-currency" label="Currency">
                <TextInput
                  value={form.currencyCode}
                  onChange={(e) => setForm({ ...form, currencyCode: e.target.value })}
                  maxLength={3}
                />
              </FormField>
              <FormField id="prod-selling-price" label="Selling Price">
                <TextInput
                  value={form.sellingPrice}
                  onChange={(e) => setForm({ ...form, sellingPrice: e.target.value })}
                />
              </FormField>
              {canEditCost ? (
                <FormField id="prod-standard-cost" label="Standard Cost (Restricted)">
                  <TextInput
                    value={form.standardCost}
                    onChange={(e) => setForm({ ...form, standardCost: e.target.value })}
                    placeholder="0.0000"
                  />
                </FormField>
              ) : null}
            </div>
          </section>
        </form>
      </Modal>

      <Drawer
        isOpen={Boolean(detailProduct)}
        onClose={() => setDetailProduct(null)}
        title={detailProduct ? `${detailProduct.sku} — ${detailProduct.name}` : 'Product Detail'}
        subtitle="Catalog metadata, variants, barcodes, and server-enforced cost visibility"
      >
        {detailProduct ? (
          <div className={styles.fieldStack}>
            <div className={styles.inlineRow}>
              <StatusBadge label={detailProduct.status} variant="info" />
              <StatusBadge label={detailProduct.productType} variant="neutral" />
              <StatusBadge label={detailProduct.trackingType} variant="neutral" />
            </div>
            <p className={styles.mutedCopy}>
              Selling Price:{' '}
              <strong>
                {detailProduct.currencyCode} {detailProduct.sellingPrice}
              </strong>{' '}
              · Base UOM: {detailProduct.defaultUomCode} · Version: {detailProduct.version}
            </p>
            {detailProduct.costVisible ? (
              <p className={styles.mutedCopy}>
                Standard Cost:{' '}
                <strong>
                  {detailProduct.currencyCode} {detailProduct.standardCost}
                </strong>{' '}
                · Unit Margin:{' '}
                <strong>
                  {detailProduct.currencyCode} {detailProduct.unitMargin}
                </strong>
              </p>
            ) : (
              <p className={styles.mutedCopy}>
                Cost &amp; margin fields withheld (`products.cost.view` not granted).
              </p>
            )}
            <h3 className={hubStyles.groupTitle}>
              Barcodes ({detailProduct.barcodes?.length || 0})
            </h3>
            <ul className={styles.fieldStack}>
              {(detailProduct.barcodes || []).map((b) => (
                <li key={b.id} className={styles.actionTile}>
                  <strong>{b.barcodeType}</strong>
                  <span className={styles.mono}>{b.barcodeValue}</span>
                </li>
              ))}
            </ul>
            <h3 className={hubStyles.groupTitle}>
              Variants ({detailProduct.variants?.length || 0})
            </h3>
            <ul className={styles.fieldStack}>
              {(detailProduct.variants || []).map((v) => (
                <li key={v.id} className={styles.actionTile}>
                  <strong>{v.variantSku}</strong>
                  <span>{v.name}</span>
                </li>
              ))}
            </ul>
            <RecordAttachmentsPanel
              entityType="PRODUCT"
              entityId={detailProduct.id}
              entityLabel={detailProduct.name}
            />
            <CustomFieldsPanel
              entityType="PRODUCT"
              entityId={detailProduct.id}
              entityStatus={detailProduct.status}
              entityLabel={detailProduct.name}
            />
          </div>
        ) : null}
      </Drawer>

      <ConfirmationDialog
        isOpen={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        onConfirm={handleArchiveOrRestore}
        title={confirmTarget?.status === 'ARCHIVED' ? 'Restore Product' : 'Archive Product'}
        message={
          confirmTarget?.status === 'ARCHIVED'
            ? `Restore SKU ${confirmTarget?.sku} (${confirmTarget?.name}) back to active status?`
            : `Archive SKU ${confirmTarget?.sku} (${confirmTarget?.name}) instead of deleting so historical stock/invoice links stay valid?`
        }
        confirmLabel={confirmTarget?.status === 'ARCHIVED' ? 'Restore SKU' : 'Archive SKU'}
        destructive={confirmTarget?.status !== 'ARCHIVED'}
        confirming={confirming}
      />
    </ListWorkspaceTemplate>
  );
}

export default function ProductsCatalogPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Products & Services Catalog"
      anyPermissions={[PERMISSIONS.PRODUCTS_CATALOG_VIEW]}
    >
      <ProductsCatalogBody />
    </RouteAccessGuard>
  );
}
