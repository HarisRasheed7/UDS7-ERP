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

  const [cartLines, setCartLines] = useState([]);
  const [cartCustomerId, setCartCustomerId] = useState('');
  const [taxExempt, setTaxExempt] = useState(false);
  const [taxExemptReason, setTaxExemptReason] = useState('');
  const [sourceCartId, setSourceCartId] = useState(null);

  const addItemToCart = (item) => {
    setCartLines((prev) => {
      const idx = prev.findIndex(
        (l) => l.productId === item.productId && (l.variantId || null) === (item.variantId || null)
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: Number(next[idx].quantity) + 1 };
        return next;
      }
      return [
        ...prev,
        {
          productId: item.productId,
          variantId: item.variantId || null,
          uomId: item.uomId,
          uomCode: item.uomCode || 'EA',
          sku: item.sku,
          name: item.name,
          quantity: 1,
          unitPrice: item.sellingPrice,
          discountPct: '0',
          taxRatePct: item.taxRatePct || '0'
        }
      ];
    });
  };

  const updateCartLine = (index, patch) => {
    setCartLines((prev) =>
      prev
        .map((l, i) => (i === index ? { ...l, ...patch } : l))
        .filter((l) => Number(l.quantity) > 0)
    );
  };

  const cartTotals = useMemo(() => {
    let subtotal = 0;
    let discount = 0;
    let tax = 0;
    for (const l of cartLines) {
      const lineSub = Number(l.quantity || 0) * Number(l.unitPrice || 0);
      const lineDisc = (lineSub * Number(l.discountPct || 0)) / 100;
      const taxable = lineSub - lineDisc;
      const lineTax = taxExempt ? 0 : (taxable * Number(l.taxRatePct || 0)) / 100;
      subtotal += lineSub;
      discount += lineDisc;
      tax += lineTax;
    }
    const total = subtotal - discount + tax;
    return {
      subtotal: subtotal.toFixed(2),
      discount: discount.toFixed(2),
      tax: tax.toFixed(2),
      total: total.toFixed(2)
    };
  }, [cartLines, taxExempt]);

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
      if (term) {
        const barcodeMatch = await posService
          .lookupCatalog(tenantContext, {
            registerId: selectedRegisterId || undefined,
            barcode: term
          })
          .catch(() => ({ items: [] }));
        const exactItems = unwrapItems(barcodeMatch);
        if (exactItems.length === 1) {
          addItemToCart(exactItems[0]);
          setBarcodeInput('');
          notify.success(`Scanned & added ${exactItems[0].name}.`);
          return;
        }
      }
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
        <div className={posStyles.terminalGrid}>
          <div className={posStyles.panelCard}>
            <h3 className={posStyles.panelTitle}>Quick Product Tiles</h3>
            {catalogItems.length === 0 ? (
              <EmptyState
                title="No active catalog items found"
                description="Add sellable products in Master Data or adjust your search term."
              />
            ) : (
              <div className={posStyles.tileGrid}>
                {catalogItems.map((item) => (
                  <button
                    key={`${item.productId}-${item.variantId || 'base'}`}
                    type="button"
                    className={posStyles.productTile}
                    onClick={() => addItemToCart(item)}
                  >
                    <div>
                      <strong>{item.name}</strong>
                      <div className={posStyles.tileMeta}>{item.sku}</div>
                    </div>
                    <div className={posStyles.tilePrice}>
                      {item.sellingPrice} ({item.uomCode})
                    </div>
                    {item.availableQty !== null ? (
                      <div className={posStyles.tileMeta}>Avail: {item.availableQty}</div>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={posStyles.panelCard}>
            <h3 className={posStyles.panelTitle}>Active Cart ({cartLines.length} items)</h3>
            <FormField label="Customer (Walk-in or Account)">
              <SelectInput
                value={cartCustomerId}
                onChange={(e) => setCartCustomerId(e.target.value)}
              >
                <option value="">Walk-in Retail Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>

            <label className={posStyles.checkboxLabel}>
              <input
                type="checkbox"
                checked={taxExempt}
                onChange={(e) => setTaxExempt(e.target.checked)}
              />
              Apply Tax Exemption (authorized cashiers only)
            </label>
            {taxExempt ? (
              <TextInput
                value={taxExemptReason}
                onChange={(e) => setTaxExemptReason(e.target.value)}
                placeholder="Tax exemption certificate / reason..."
              />
            ) : null}

            {cartLines.length === 0 ? (
              <EmptyState
                title="Cart is empty"
                description="Tap any product tile or scan a barcode to start a sale."
              />
            ) : (
              <ul className={posStyles.cartList}>
                {cartLines.map((line, index) => (
                  <li key={`${line.productId}-${index}`} className={posStyles.cartRow}>
                    <div>
                      <strong>{line.name}</strong>
                      <div className={posStyles.tileMeta}>
                        {line.sku} | Unit: {line.unitPrice} | Disc: {line.discountPct}%
                      </div>
                    </div>
                    <div className={posStyles.actionRow}>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => updateCartLine(index, { quantity: Number(line.quantity) - 1 })}
                      >
                        -
                      </Button>
                      <strong>{line.quantity}</strong>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => updateCartLine(index, { quantity: Number(line.quantity) + 1 })}
                      >
                        +
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => updateCartLine(index, { discountPct: '10' })}
                      >
                        10%
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => updateCartLine(index, { quantity: 0 })}
                      >
                        x
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className={posStyles.panelCard}>
              <div>Subtotal: {cartTotals.subtotal}</div>
              <div>Discounts: -{cartTotals.discount}</div>
              <div>Tax: {cartTotals.tax}</div>
              <div>
                <strong>Total Due: {cartTotals.total}</strong>
              </div>
              {sourceCartId ? (
                <div className={posStyles.tileMeta}>Recalled from suspended cart</div>
              ) : null}
              <div className={posStyles.actionRow}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={cartLines.length === 0}
                  onClick={() => {
                    setCartLines([]);
                    setSourceCartId(null);
                  }}
                >
                  Clear Cart
                </Button>
              </div>
            </div>
          </div>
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
