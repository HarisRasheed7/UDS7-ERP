'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  EmptyState,
  FormField,
  MetricCard,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import {
  masterDataService,
  posService,
  warehouseService
} from '../../services';
import posStyles from './pos.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'OPEN':
    case 'ACTIVE':
    case 'COMPLETED':
    case 'RECONCILED':
      return 'success';
    case 'CLOSED':
    case 'SUSPENDED':
    case 'PARTIALLY_REFUNDED':
    case 'PENDING_POSTING':
      return 'warning';
    case 'VOIDED':
    case 'REFUNDED':
    case 'ABANDONED':
    case 'INACTIVE':
      return 'danger';
    default:
      return 'neutral';
  }
}

function unwrapItems(res, fallbackKey = null) {
  if (!res) return [];
  if (Array.isArray(res.items)) return res.items;
  if (fallbackKey && Array.isArray(res[fallbackKey])) return res[fallbackKey];
  if (Array.isArray(res.data?.items)) return res.data.items;
  if (fallbackKey && Array.isArray(res.data?.[fallbackKey])) return res.data[fallbackKey];
  if (Array.isArray(res.data)) return res.data;
  if (Array.isArray(res)) return res;
  return [];
}

function PosTerminalBody() {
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

  const [activeTab, setActiveTab] = useState('terminal');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorBanner, setErrorBanner] = useState(null);

  const [registers, setRegisters] = useState([]);
  const [selectedRegisterId, setSelectedRegisterId] = useState('');
  const [sessions, setSessions] = useState([]);
  const [catalogItems, setCatalogItems] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [carts, setCarts] = useState([]);
  const [handoffs, setHandoffs] = useState([]);

  const [barcodeInput, setBarcodeInput] = useState('');
  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [registerForm, setRegisterForm] = useState({
    registerCode: 'REG-01',
    name: 'Front Counter Lane 1',
    warehouseId: '',
    defaultOpeningFloat: '150.00',
    receiptHeader: 'UDS7 Retail Store',
    receiptFooter: 'Thank you for your business!'
  });

  const [openShiftModalOpen, setOpenShiftModalOpen] = useState(false);
  const [openingFloatInput, setOpeningFloatInput] = useState('150.00');

  const activeSession = useMemo(
    () =>
      sessions.find(
        (s) => s.registerId === selectedRegisterId && s.status === 'OPEN'
      ) || null,
    [sessions, selectedRegisterId]
  );

  const loadWorkspaceData = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [regRes, sesRes, txRes, cartRes, hfRes, custRes, whRes] = await Promise.all([
        posService.listRegisters(tenantContext, { limit: 50 }).catch(() => ({ items: [] })),
        posService.listSessions(tenantContext, { limit: 50 }).catch(() => ({ items: [] })),
        posService.listTransactions(tenantContext, { limit: 50 }).catch(() => ({ items: [] })),
        posService.listCarts(tenantContext, { limit: 50 }).catch(() => ({ items: [] })),
        posService.listFinancialHandoffs(tenantContext, { limit: 50 }).catch(() => ({ items: [] })),
        masterDataService.listCustomers(tenantContext, { pageSize: 100 }).catch(() => ({ customers: [] })),
        warehouseService.listWarehouses(tenantContext, { pageSize: 50 }).catch(() => ({ items: [] }))
      ]);

      const nextRegs = unwrapItems(regRes);
      const nextWhs = unwrapItems(whRes);
      setRegisters(nextRegs);
      setSessions(unwrapItems(sesRes));
      setTransactions(unwrapItems(txRes));
      setCarts(unwrapItems(cartRes));
      setHandoffs(unwrapItems(hfRes));
      setCustomers(unwrapItems(custRes, 'customers'));
      setWarehouses(nextWhs);

      const effectiveRegId =
        selectedRegisterId && nextRegs.some((r) => r.id === selectedRegisterId)
          ? selectedRegisterId
          : nextRegs[0]?.id || '';
      if (effectiveRegId && effectiveRegId !== selectedRegisterId) {
        setSelectedRegisterId(effectiveRegId);
      }
      if (nextWhs.length > 0) {
        setRegisterForm((p) => (p.warehouseId ? p : { ...p, warehouseId: nextWhs[0].id }));
      }

      const catRes = await posService
        .lookupCatalog(tenantContext, {
          registerId: effectiveRegId || undefined,
          limit: 40
        })
        .catch(() => ({ items: [] }));
      setCatalogItems(unwrapItems(catRes));
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load POS workspace.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, selectedRegisterId]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const handleCreateRegister = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const wh = warehouses.find((w) => w.id === registerForm.warehouseId);
      const locationId = wh?.locationId || wh?.location_id;
      const created = await posService.createRegister(tenantContext, {
        registerCode: registerForm.registerCode,
        name: registerForm.name,
        warehouseId: wh?.id || null,
        locationId,
        defaultOpeningFloat: registerForm.defaultOpeningFloat || '0',
        receiptHeader: registerForm.receiptHeader || null,
        receiptFooter: registerForm.receiptFooter || null
      });
      notify.success(`Register ${created.registerCode} created cleanly.`);
      setSelectedRegisterId(created.id);
      setRegisterModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create POS register.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenShift = async (e) => {
    e.preventDefault();
    if (!tenantContext || !selectedRegisterId) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const opened = await posService.openSession(tenantContext, {
        registerId: selectedRegisterId,
        openingFloat: openingFloatInput || '0'
      });
      notify.success(`Shift ${opened.sessionNumber} opened.`);
      setOpenShiftModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to open cashier shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLookupSearch = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    try {
      const term = barcodeInput.trim();
      const res = await posService.lookupCatalog(tenantContext, {
        registerId: selectedRegisterId || undefined,
        search: term || undefined,
        limit: 40
      });
      setCatalogItems(unwrapItems(res));
    } catch (err) {
      setErrorBanner(err.message || 'Catalog lookup failed.');
    }
  };

  return (
    <ListWorkspaceTemplate
      title="Point of Sale (POS) Terminal"
      subtitle="Keyboard and touch register checkout, barcode lookup, cash drawer shift management, split tenders, hold/recall bills, offline queueing, voids, and refunds."
      actions={
        <div className={posStyles.actionRow}>
          <PermissionGate anyPermissions={[PERMISSIONS.POS_REGISTER_MANAGE]}>
            <Button variant="secondary" onClick={() => setRegisterModalOpen(true)}>
              New Register
            </Button>
          </PermissionGate>
          {selectedRegisterId && !activeSession ? (
            <PermissionGate anyPermissions={[PERMISSIONS.POS_SESSION_OPEN]}>
              <Button variant="primary" onClick={() => setOpenShiftModalOpen(true)}>
                Open Shift
              </Button>
            </PermissionGate>
          ) : null}
          <Button variant="secondary" onClick={loadWorkspaceData} disabled={loading}>
            Refresh
          </Button>
        </div>
      }
      metrics={
        <div className={posStyles.kpiGrid}>
          <MetricCard
            label="Active Shift"
            value={activeSession ? activeSession.sessionNumber : 'Closed'}
            hint={activeSession ? `Expected Cash: ${activeSession.expectedCashAmount}` : 'Open a shift to bill'}
          />
          <MetricCard
            label="Receipts Posted"
            value={String(transactions.length)}
            hint={`${handoffs.length} accounting handoffs`}
          />
          <MetricCard
            label="Held Bills"
            value={String(carts.length)}
            hint="Suspended carts ready for recall"
          />
          <MetricCard
            label="Registers"
            value={String(registers.length)}
            hint={`${customers.length} customers ready`}
          />
        </div>
      }
    >
      {errorBanner ? <ValidationSummary errors={[errorBanner]} /> : null}

      <div className={posStyles.panelCard}>
        <div className={posStyles.formGrid}>
          <FormField label="Active Register Lane">
            <SelectInput
              value={selectedRegisterId}
              onChange={(e) => setSelectedRegisterId(e.target.value)}
            >
              {registers.length === 0 ? (
                <option value="">No registers configured</option>
              ) : (
                registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.registerCode} — {r.name} ({r.currencyCode})
                  </option>
                ))
              )}
            </SelectInput>
          </FormField>
          <form onSubmit={handleLookupSearch}>
            <FormField label="Scan Barcode / Quick Search">
              <div className={posStyles.actionRow}>
                <TextInput
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  placeholder="Scan barcode, SKU, or product name..."
                />
                <Button type="submit" variant="primary">
                  Lookup
                </Button>
              </div>
            </FormField>
          </form>
        </div>
      </div>

      <div className={posStyles.tabBar} role="tablist" aria-label="POS workspace tabs">
        {[
          { id: 'terminal', label: 'Checkout Register' },
          { id: 'receipts', label: `Receipts (${transactions.length})` },
          { id: 'held', label: `Held Bills (${carts.length})` },
          { id: 'sessions', label: `Shifts & Drawer (${sessions.length})` },
          { id: 'handoffs', label: `Journal Handoffs (${handoffs.length})` }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`${posStyles.tabBtn} ${activeTab === t.id ? posStyles.tabBtnActive : ''}`}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'terminal' ? (
        <div className={posStyles.panelCard}>
          {catalogItems.length === 0 ? (
            <EmptyState
              title="No active catalog items found"
              description="Add sellable products in Master Data or adjust your search term."
            />
          ) : (
            <div className={posStyles.tileGrid}>
              {catalogItems.map((item) => (
                <div key={`${item.productId}-${item.variantId || 'base'}`} className={posStyles.productTile}>
                  <div>
                    <strong>{item.name}</strong>
                    <div className={posStyles.tileMeta}>{item.sku}</div>
                  </div>
                  <div className={posStyles.tilePrice}>
                    {item.sellingPrice} ({item.uomCode})
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <Modal
        open={registerModalOpen}
        onClose={() => setRegisterModalOpen(false)}
        title="Register POS Lane"
      >
        <form className={posStyles.panelCard} onSubmit={handleCreateRegister}>
          <div className={posStyles.formGrid}>
            <FormField label="Register Code" required>
              <TextInput
                value={registerForm.registerCode}
                onChange={(e) => setRegisterForm((p) => ({ ...p, registerCode: e.target.value }))}
              />
            </FormField>
            <FormField label="Lane Name" required>
              <TextInput
                value={registerForm.name}
                onChange={(e) => setRegisterForm((p) => ({ ...p, name: e.target.value }))}
              />
            </FormField>
            <FormField label="Store Warehouse" required>
              <SelectInput
                value={registerForm.warehouseId}
                onChange={(e) => setRegisterForm((p) => ({ ...p, warehouseId: e.target.value }))}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Default Opening Float">
              <TextInput
                value={registerForm.defaultOpeningFloat}
                onChange={(e) =>
                  setRegisterForm((p) => ({ ...p, defaultOpeningFloat: e.target.value }))
                }
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={submitting}>
            Save Register
          </Button>
        </form>
      </Modal>

      <Modal
        open={openShiftModalOpen}
        onClose={() => setOpenShiftModalOpen(false)}
        title="Open Cashier Shift"
      >
        <form className={posStyles.panelCard} onSubmit={handleOpenShift}>
          <FormField label="Opening Cash Drawer Float" required>
            <TextInput
              value={openingFloatInput}
              onChange={(e) => setOpeningFloatInput(e.target.value)}
            />
          </FormField>
          <StatusBadge status="OPEN" variant={statusVariant('OPEN')} />
          <Button type="submit" variant="primary" disabled={submitting}>
            Start Cashier Session
          </Button>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function PosPage() {
  return (
    <RouteAccessGuard routePath="/pos">
      <PosTerminalBody />
    </RouteAccessGuard>
  );
}
