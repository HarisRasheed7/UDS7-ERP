'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  FormField,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  Tabs,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { masterDataService } from '../../services';
import { MasterDataHubNav } from '../../modules/master-data/components/MasterDataHubNav';
import styles from '../workspace.module.css';

const { PERMISSIONS, TAX_TYPES, UOM_CATEGORIES } = shared;

function ReferenceHubBody() {
  const { activeOrganization } = useOrganization();
  const { pushNotification } = useNotifications();

  const [activeTab, setActiveTab] = useState('uoms');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [uoms, setUoms] = useState([]);
  const [conversions, setConversions] = useState([]);
  const [currencies, setCurrencies] = useState([]);
  const [taxProfiles, setTaxProfiles] = useState([]);
  const [paymentTerms, setPaymentTerms] = useState([]);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);

  const [modalKind, setModalKind] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [formState, setFormState] = useState({});

  const [dupInput, setDupInput] = useState({ entityType: 'PRODUCT', code: '', taxNumber: '' });
  const [dupResult, setDupResult] = useState(null);
  const [importJson, setImportJson] = useState(
    '[{"code":"PCS2","name":"Pieces","uomCategory":"COUNT"}]'
  );
  const [importType, setImportType] = useState('UOMS');
  const [importResult, setImportResult] = useState(null);

  const orgId = activeOrganization?.id;

  const loadAllReferenceData = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    setError(null);
    const ctx = { organizationId: orgId };
    try {
      const [uomData, currList, taxList, termList, catList, brandList] = await Promise.all([
        masterDataService.listUoms(ctx, { pageSize: 100 }),
        masterDataService.listCurrencies(ctx, { pageSize: 100 }),
        masterDataService.listTaxProfiles(ctx, { pageSize: 100 }),
        masterDataService.listPaymentTerms(ctx, { pageSize: 100 }),
        masterDataService.listCategories(ctx, { pageSize: 100 }),
        masterDataService.listBrands(ctx, { pageSize: 100 })
      ]);
      setUoms(uomData.uoms || []);
      setConversions(uomData.conversions || []);
      setCurrencies(currList || []);
      setTaxProfiles(taxList || []);
      setPaymentTerms(termList || []);
      setCategories(catList || []);
      setBrands(brandList || []);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    loadAllReferenceData();
  }, [loadAllReferenceData]);

  function openCreateModal(kind) {
    setFormError(null);
    if (kind === 'uom') {
      setFormState({ code: '', name: '', uomCategory: UOM_CATEGORIES.COUNT, isBase: false });
    } else if (kind === 'currency') {
      setFormState({ code: '', name: '', symbol: '$', decimalPlaces: 2, exchangeRate: '1.000000' });
    } else if (kind === 'tax') {
      setFormState({ code: '', name: '', taxType: TAX_TYPES.BOTH, ratePercent: '0.000000' });
    } else if (kind === 'term') {
      setFormState({ code: '', name: '', dueDays: 30 });
    } else if (kind === 'category') {
      setFormState({ code: '', name: '', parentId: '' });
    } else if (kind === 'brand') {
      setFormState({ code: '', name: '' });
    }
    setModalKind(kind);
  }

  async function handleModalSubmit(event) {
    event.preventDefault();
    if (!orgId) return;
    setSubmitting(true);
    setFormError(null);
    const ctx = { organizationId: orgId };
    try {
      if (modalKind === 'uom') await masterDataService.createUom(ctx, formState);
      if (modalKind === 'currency') await masterDataService.createCurrency(ctx, formState);
      if (modalKind === 'tax') await masterDataService.createTaxProfile(ctx, formState);
      if (modalKind === 'term') await masterDataService.createPaymentTerm(ctx, formState);
      if (modalKind === 'category') {
        await masterDataService.createCategory(ctx, {
          code: formState.code,
          name: formState.name,
          ...(formState.parentId ? { parentId: formState.parentId } : {})
        });
      }
      if (modalKind === 'brand') await masterDataService.createBrand(ctx, formState);
      pushNotification({ title: 'Reference record saved', tone: 'success' });
      setModalKind(null);
      await loadAllReferenceData();
    } catch (err) {
      setFormError({ message: err.message, details: err.details || [] });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunDuplicateCheck(event) {
    event.preventDefault();
    if (!orgId) return;
    try {
      const res = await masterDataService.checkDuplicates(
        { organizationId: orgId },
        {
          entityType: dupInput.entityType,
          ...(dupInput.code.trim() ? { code: dupInput.code.trim() } : {}),
          ...(dupInput.taxNumber.trim() ? { taxNumber: dupInput.taxNumber.trim() } : {})
        }
      );
      setDupResult(res);
    } catch (err) {
      pushNotification({ title: 'Duplicate check failed', message: err.message, tone: 'danger' });
    }
  }

  async function handleRunImport(mode) {
    if (!orgId) return;
    try {
      const parsedRows = JSON.parse(importJson);
      const res = await masterDataService.processImportBatch(
        { organizationId: orgId },
        { entityType: importType, mode, rows: parsedRows }
      );
      setImportResult(res);
      pushNotification({
        title: mode === 'COMMIT' ? 'Import committed cleanly' : 'Validation complete',
        tone: 'success'
      });
      if (mode === 'COMMIT') await loadAllReferenceData();
    } catch (err) {
      pushNotification({ title: 'Import failed', message: err.message, tone: 'danger' });
    }
  }

  return (
    <ListWorkspaceTemplate
      title="Master & Reference Data Foundation"
      subtitle="Shared units of measure, conversions, currencies, taxes, payment terms, categories, brands, duplicate checks, and import validation."
      statusBadge={
        <StatusBadge
          label={`${uoms.length} UOMs · ${currencies.length} Currencies · ${taxProfiles.length} Taxes`}
          variant="info"
          showDot
        />
      }
      toolbar={
        <div className={styles.fieldStack}>
          <MasterDataHubNav />
          <Tabs
            label="Reference Data Categories"
            activeTabId={activeTab}
            onSelectTab={setActiveTab}
            tabs={[
              { id: 'uoms', label: 'Units of Measure', count: uoms.length },
              { id: 'currencies', label: 'Currencies', count: currencies.length },
              { id: 'taxes', label: 'Tax Profiles', count: taxProfiles.length },
              { id: 'terms', label: 'Payment Terms', count: paymentTerms.length },
              {
                id: 'taxonomy',
                label: 'Categories & Brands',
                count: categories.length + brands.length
              },
              { id: 'tools', label: 'Duplicate & Import Tools' }
            ]}
          />
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadAllReferenceData}
    >
      {activeTab === 'uoms' ? (
        <div className={styles.fieldStack}>
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE}>
              <Button variant="primary" onClick={() => openCreateModal('uom')}>
                Add Unit of Measure
              </Button>
            </PermissionGate>
          </div>
          <DataTable
            caption="Units of measure"
            rows={uoms}
            columns={[
              { key: 'code', label: 'Code', sortable: true },
              { key: 'name', label: 'Name', sortable: true },
              { key: 'uomCategory', label: 'Category' },
              { key: 'isBase', label: 'Base Unit', render: (r) => (r.isBase ? 'Yes' : 'No') }
            ]}
          />
          {conversions.length > 0 ? (
            <DataTable
              caption="Explicit UOM conversions"
              rows={conversions}
              columns={[
                { key: 'fromUomCode', label: 'From UOM' },
                { key: 'toUomCode', label: 'To UOM' },
                { key: 'conversionFactor', label: 'Factor' }
              ]}
            />
          ) : null}
        </div>
      ) : null}

      {activeTab === 'currencies' ? (
        <div className={styles.fieldStack}>
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE}>
              <Button variant="primary" onClick={() => openCreateModal('currency')}>
                Add Currency
              </Button>
            </PermissionGate>
          </div>
          <DataTable
            caption="Currencies"
            rows={currencies}
            columns={[
              { key: 'code', label: 'ISO Code', sortable: true },
              { key: 'name', label: 'Name' },
              { key: 'symbol', label: 'Symbol' },
              { key: 'exchangeRate', label: 'Exchange Rate' },
              { key: 'isBase', label: 'Base', render: (r) => (r.isBase ? 'Base' : 'Secondary') }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'taxes' ? (
        <div className={styles.fieldStack}>
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE}>
              <Button variant="primary" onClick={() => openCreateModal('tax')}>
                Add Tax Profile
              </Button>
            </PermissionGate>
          </div>
          <DataTable
            caption="Tax profiles"
            rows={taxProfiles}
            columns={[
              { key: 'code', label: 'Code', sortable: true },
              { key: 'name', label: 'Name' },
              { key: 'taxType', label: 'Applies To' },
              { key: 'ratePercent', label: 'Rate (%)', render: (r) => `${r.ratePercent}%` }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'terms' ? (
        <div className={styles.fieldStack}>
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE}>
              <Button variant="primary" onClick={() => openCreateModal('term')}>
                Add Payment Term
              </Button>
            </PermissionGate>
          </div>
          <DataTable
            caption="Payment terms"
            rows={paymentTerms}
            columns={[
              { key: 'code', label: 'Code', sortable: true },
              { key: 'name', label: 'Name' },
              { key: 'dueDays', label: 'Due Days', render: (r) => `${r.dueDays} days` }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'taxonomy' ? (
        <div className={styles.fieldStack}>
          <div className={styles.inlineRow}>
            <PermissionGate permission={PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE}>
              <Button variant="primary" onClick={() => openCreateModal('category')}>
                Add Category
              </Button>
              <Button variant="secondary" onClick={() => openCreateModal('brand')}>
                Add Brand
              </Button>
            </PermissionGate>
          </div>
          <DataTable
            caption="Hierarchical product categories"
            rows={categories}
            columns={[
              { key: 'code', label: 'Category Code', sortable: true },
              { key: 'name', label: 'Category Name' },
              { key: 'status', label: 'Status' }
            ]}
          />
          <DataTable
            caption="Product brands"
            rows={brands}
            columns={[
              { key: 'code', label: 'Brand Code', sortable: true },
              { key: 'name', label: 'Brand Name' }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'tools' ? (
        <div className={styles.fieldStack}>
          <form className={styles.inlineRow} onSubmit={handleRunDuplicateCheck}>
            <SelectInput
              aria-label="Duplicate entity type"
              value={dupInput.entityType}
              onChange={(e) => setDupInput({ ...dupInput, entityType: e.target.value })}
            >
              <option value="PRODUCT">Product</option>
              <option value="CUSTOMER">Customer</option>
              <option value="SUPPLIER">Supplier</option>
              <option value="TAX_PROFILE">Tax Profile</option>
              <option value="UOM">UOM</option>
            </SelectInput>
            <TextInput
              placeholder="SKU / Code to check"
              value={dupInput.code}
              onChange={(e) => setDupInput({ ...dupInput, code: e.target.value })}
            />
            <TextInput
              placeholder="Tax Number (optional)"
              value={dupInput.taxNumber}
              onChange={(e) => setDupInput({ ...dupInput, taxNumber: e.target.value })}
            />
            <Button type="submit" variant="secondary">
              Check Duplicates
            </Button>
          </form>
          {dupResult ? (
            <StatusBadge
              label={
                dupResult.hasDuplicates
                  ? `Found ${dupResult.matches.length} duplicate match(es)`
                  : 'No duplicate conflicts found'
              }
              variant={dupResult.hasDuplicates ? 'warning' : 'success'}
            />
          ) : null}

          <div className={styles.fieldStack}>
            <SelectInput
              aria-label="Import entity type"
              value={importType}
              onChange={(e) => setImportType(e.target.value)}
            >
              <option value="UOMS">Units of Measure</option>
              <option value="TAX_PROFILES">Tax Profiles</option>
              <option value="PRODUCTS">Products</option>
              <option value="CUSTOMERS">Customers</option>
              <option value="SUPPLIERS">Suppliers</option>
            </SelectInput>
            <TextArea
              aria-label="Import JSON rows"
              rows={4}
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
            />
            <div className={styles.inlineRow}>
              <PermissionGate
                anyPermissions={[
                  PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
                  PERMISSIONS.PRODUCTS_CATALOG_IMPORT,
                  PERMISSIONS.CUSTOMERS_PROFILE_IMPORT,
                  PERMISSIONS.SUPPLIERS_PROFILE_IMPORT
                ]}
              >
                <Button variant="secondary" onClick={() => handleRunImport('VALIDATE_ONLY')}>
                  Dry-Run Validate
                </Button>
                <Button variant="primary" onClick={() => handleRunImport('COMMIT')}>
                  Commit Valid Batch
                </Button>
              </PermissionGate>
            </div>
            {importResult ? (
              <pre className={styles.mono}>{JSON.stringify(importResult, null, 2)}</pre>
            ) : null}
          </div>
        </div>
      ) : null}

      <Modal
        isOpen={Boolean(modalKind)}
        onClose={() => setModalKind(null)}
        title={`Create Reference Record (${modalKind || ''})`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalKind(null)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" form="ref-create-form" variant="primary" loading={submitting}>
              Save Record
            </Button>
          </>
        }
      >
        <form id="ref-create-form" className={styles.fieldStack} onSubmit={handleModalSubmit}>
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}
          <FormField id="ref-code" label="Code" required>
            <TextInput
              value={formState.code || ''}
              onChange={(e) => setFormState({ ...formState, code: e.target.value })}
              required
            />
          </FormField>
          <FormField id="ref-name" label="Name" required>
            <TextInput
              value={formState.name || ''}
              onChange={(e) => setFormState({ ...formState, name: e.target.value })}
              required
            />
          </FormField>
          {modalKind === 'currency' ? (
            <>
              <FormField id="ref-symbol" label="Symbol" required>
                <TextInput
                  value={formState.symbol || ''}
                  onChange={(e) => setFormState({ ...formState, symbol: e.target.value })}
                  required
                />
              </FormField>
              <FormField id="ref-rate" label="Exchange Rate">
                <TextInput
                  value={formState.exchangeRate || ''}
                  onChange={(e) => setFormState({ ...formState, exchangeRate: e.target.value })}
                />
              </FormField>
            </>
          ) : null}
          {modalKind === 'tax' ? (
            <FormField id="ref-tax-rate" label="Rate (%)" required>
              <TextInput
                value={formState.ratePercent || ''}
                onChange={(e) => setFormState({ ...formState, ratePercent: e.target.value })}
                required
              />
            </FormField>
          ) : null}
          {modalKind === 'term' ? (
            <FormField id="ref-due-days" label="Due Days">
              <TextInput
                type="number"
                value={String(formState.dueDays ?? 30)}
                onChange={(e) => setFormState({ ...formState, dueDays: Number(e.target.value) })}
              />
            </FormField>
          ) : null}
          {modalKind === 'uom' ? (
            <FormField id="ref-uom-cat" label="UOM Category">
              <SelectInput
                value={formState.uomCategory || 'COUNT'}
                onChange={(e) => setFormState({ ...formState, uomCategory: e.target.value })}
              >
                {Object.values(UOM_CATEGORIES).map((uc) => (
                  <option key={uc} value={uc}>
                    {uc}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          ) : null}
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function MasterDataReferencePage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Master & Reference Data"
      anyPermissions={[
        PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
        PERMISSIONS.PRODUCTS_CATALOG_VIEW,
        PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
        PERMISSIONS.SUPPLIERS_PROFILE_VIEW
      ]}
    >
      <ReferenceHubBody />
    </RouteAccessGuard>
  );
}
