'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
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
import {
  clearSyncedOfflineSales,
  enqueueOfflineSale,
  readOfflineQueue
} from '../../lib/posOfflineQueue';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { masterDataService, posService, warehouseService } from '../../services';
import { PosHardwarePanel } from './PosHardwarePanel';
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

  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [tenders, setTenders] = useState([{ paymentMethod: 'CASH', tenderedAmount: '' }]);
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [activeReceiptTx, setActiveReceiptTx] = useState(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState([]);

  const [closeShiftModalOpen, setCloseShiftModalOpen] = useState(false);
  const [closeCountInput, setCloseCountInput] = useState('0.00');
  const [cashMoveModalOpen, setCashMoveModalOpen] = useState(false);
  const [cashMoveForm, setCashMoveForm] = useState({
    movementType: 'CASH_DROP',
    amount: '50.00',
    reason: 'Mid-shift safe drop'
  });

  const [refundModalOpen, setRefundModalOpen] = useState(false);
  const [refundTargetTx, setRefundTargetTx] = useState(null);
  const [refundForm, setRefundForm] = useState({
    originalLineId: '',
    quantity: '1',
    refundMethod: 'CASH',
    reason: 'Customer return',
    restockInventory: true
  });

  const openCheckoutModal = () => {
    setTenders([{ paymentMethod: 'CASH', tenderedAmount: cartTotals.total || '0.00' }]);
    setCheckoutModalOpen(true);
  };

  const tenderedTotal = useMemo(
    () => tenders.reduce((sum, t) => sum + (Number.parseFloat(t.tenderedAmount || '0') || 0), 0),
    [tenders]
  );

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

  const buildCheckoutPayload = () => ({
    sessionId: activeSession?.id,
    registerId: selectedRegisterId,
    customerId: cartCustomerId || null,
    sourceCartId: sourceCartId || null,
    taxExempt,
    taxExemptReason: taxExempt ? taxExemptReason || 'Customer exemption' : null,
    lines: cartLines.map((l) => ({
      productId: l.productId,
      variantId: l.variantId || null,
      uomId: l.uomId,
      quantity: String(l.quantity),
      unitPrice: String(l.unitPrice),
      discountPct: String(l.discountPct || '0')
    })),
    payments: tenders.map((t) => ({
      paymentMethod: t.paymentMethod,
      tenderedAmount: String(t.tenderedAmount || '0'),
      externalReference: t.externalReference || null,
      tokenLast4: t.tokenLast4 || null
    }))
  });

  const handleCompleteCheckout = async (e) => {
    e.preventDefault();
    if (!tenantContext || !activeSession) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const payload = buildCheckoutPayload();
      if (offlineMode) {
        const nextQ = enqueueOfflineSale(tenantContext.organizationId, payload);
        setOfflineQueue(nextQ);
        notify.success(`Queued sale locally (${nextQ.length} offline item(s) waiting for sync).`);
        setCheckoutModalOpen(false);
        setCartLines([]);
        setSourceCartId(null);
        return;
      }
      const idempotencyKey = `pos-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const tx = await posService.checkoutTransaction(tenantContext, {
        ...payload,
        idempotencyKey
      });
      notify.success(`Completed sale ${tx.transactionNumber} (Change: ${tx.changeDueAmount}).`);
      setActiveReceiptTx(tx);
      setReceiptModalOpen(true);
      setCheckoutModalOpen(false);
      setCartLines([]);
      setSourceCartId(null);
      setTaxExempt(false);
      setTaxExemptReason('');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'POS checkout failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (!tenantContext || offlineQueue.length === 0) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const report = await posService.syncOfflineBatch(tenantContext, {
        transactions: offlineQueue.map(({ queuedAt, ...rest }) => {
          void queuedAt;
          return rest;
        })
      });
      const syncedIds = (report.results || [])
        .filter((r) => r.outcome === 'SYNCED' || r.outcome === 'REPLAYED')
        .map((r) => r.offlineLocalId);
      const remaining = clearSyncedOfflineSales(tenantContext.organizationId, syncedIds);
      setOfflineQueue(remaining);
      notify.success(
        `Offline sync: ${report.syncedCount} synced, ${report.replayedCount} replayed, ${report.conflictCount} conflict(s).`
      );
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Offline batch sync failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSuspendCart = async () => {
    if (!tenantContext || !selectedRegisterId || cartLines.length === 0) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const cart = await posService.suspendCart(tenantContext, {
        registerId: selectedRegisterId,
        sessionId: activeSession?.id || null,
        customerId: cartCustomerId || null,
        taxExempt,
        taxExemptReason: taxExempt ? taxExemptReason || 'Held tax exemption' : null,
        lines: cartLines.map((l) => ({
          productId: l.productId,
          variantId: l.variantId || null,
          uomId: l.uomId,
          quantity: String(l.quantity),
          unitPrice: String(l.unitPrice),
          discountPct: String(l.discountPct || '0')
        }))
      });
      notify.success(`Held bill ${cart.cartNumber}.`);
      setCartLines([]);
      setSourceCartId(null);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to hold POS cart.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecallCart = async (cartRow) => {
    if (!tenantContext) return;
    try {
      const detail = await posService.getCartDetail(tenantContext, cartRow.id);
      setCartLines(
        (detail.lines || []).map((l) => ({
          productId: l.productId,
          variantId: l.variantId || null,
          uomId: l.uomId,
          uomCode: l.uomCode || 'EA',
          sku: l.productSku,
          name: l.productName,
          quantity: Number(l.quantity),
          unitPrice: l.unitPrice,
          discountPct: l.discountPct || '0',
          taxRatePct: l.taxRatePct || '0'
        }))
      );
      setCartCustomerId(detail.customerId || '');
      setTaxExempt(Boolean(detail.taxExempt));
      setTaxExemptReason(detail.taxExemptReason || '');
      setSourceCartId(detail.id);
      setActiveTab('terminal');
      notify.success(`Recalled held bill ${detail.cartNumber}.`);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to recall held bill.');
    }
  };

  const handleAbandonCart = async (cartRow) => {
    if (!tenantContext) return;
    setSubmitting(true);
    try {
      await posService.abandonCart(tenantContext, cartRow.id);
      notify.success(`Abandoned held bill ${cartRow.cartNumber}.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to abandon cart.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseShift = async (e) => {
    e.preventDefault();
    if (!tenantContext || !activeSession) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const closed = await posService.closeSession(tenantContext, activeSession.id, {
        countedCashAmount: closeCountInput || '0',
        expectedVersion: activeSession.version
      });
      notify.success(
        `Closed shift ${closed.sessionNumber} (Variance: ${closed.cashVarianceAmount}).`
      );
      setCloseShiftModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to close shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCashMovement = async (e) => {
    e.preventDefault();
    if (!tenantContext || !activeSession) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await posService.addCashMovement(tenantContext, activeSession.id, cashMoveForm);
      notify.success(`Recorded ${cashMoveForm.movementType} (${cashMoveForm.amount}).`);
      setCashMoveModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to record cash drawer movement.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReconcileSession = async (sessionRow) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await posService.reconcileSession(tenantContext, sessionRow.id, {
        reconciliationNotes: 'Verified and reconciled cleanly',
        expectedVersion: sessionRow.version
      });
      notify.success(`Shift ${sessionRow.sessionNumber} reconciled.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to reconcile shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleInspectReceipt = async (txRow) => {
    if (!tenantContext) return;
    try {
      const detail = await posService.getTransactionDetail(tenantContext, txRow.id);
      setActiveReceiptTx(detail);
      setReceiptModalOpen(true);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load receipt detail.');
    }
  };

  const handleVoidReceipt = async (txRow) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await posService.voidTransaction(tenantContext, txRow.id, {
        reason: 'Voided from POS terminal console',
        restockInventory: true,
        expectedVersion: txRow.version
      });
      notify.success(`Receipt ${txRow.transactionNumber} voided & restocked.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to void POS receipt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenRefundModal = async (txRow) => {
    if (!tenantContext) return;
    try {
      const detail = await posService.getTransactionDetail(tenantContext, txRow.id);
      const refundable = (detail.lines || []).find(
        (l) => Number(l.quantity) - Number(l.refundedQty || 0) > 0
      );
      if (!refundable) {
        setErrorBanner('No remaining refundable quantity on this receipt.');
        return;
      }
      setRefundTargetTx(detail);
      setRefundForm({
        originalLineId: refundable.id,
        quantity: String(Number(refundable.quantity) - Number(refundable.refundedQty || 0)),
        refundMethod: 'CASH',
        reason: 'Customer POS return',
        restockInventory: true
      });
      setRefundModalOpen(true);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to prepare POS refund.');
    }
  };

  const handleSubmitRefund = async (e) => {
    e.preventDefault();
    if (!tenantContext || !refundTargetTx || !activeSession) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const created = await posService.refundTransaction(tenantContext, refundTargetTx.id, {
        sessionId: activeSession.id,
        reason: refundForm.reason,
        refundMethod: refundForm.refundMethod,
        restockInventory: Boolean(refundForm.restockInventory),
        expectedVersion: refundTargetTx.version,
        lines: [{ originalLineId: refundForm.originalLineId, quantity: refundForm.quantity }]
      });
      notify.success(`Posted refund ${created.transactionNumber} (${created.totalAmount}).`);
      setRefundModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'POS refund failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeSession = useMemo(
    () => sessions.find((s) => s.registerId === selectedRegisterId && s.status === 'OPEN') || null,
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
        masterDataService
          .listCustomers(tenantContext, { pageSize: 100 })
          .catch(() => ({ customers: [] })),
        warehouseService
          .listWarehouses(tenantContext, { pageSize: 50 })
          .catch(() => ({ items: [] }))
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
      setOfflineQueue(readOfflineQueue(tenantContext.organizationId));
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
          {activeSession ? (
            <>
              <PermissionGate anyPermissions={[PERMISSIONS.POS_CASH_MOVEMENT_MANAGE]}>
                <Button variant="secondary" onClick={() => setCashMoveModalOpen(true)}>
                  Drawer Cash Move
                </Button>
              </PermissionGate>
              <PermissionGate anyPermissions={[PERMISSIONS.POS_SESSION_CLOSE]}>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setCloseCountInput(activeSession.expectedCashAmount || '0.00');
                    setCloseShiftModalOpen(true);
                  }}
                >
                  Close Shift
                </Button>
              </PermissionGate>
            </>
          ) : null}
          <Button variant="secondary" onClick={loadWorkspaceData} disabled={loading}>
            Refresh
          </Button>
          <label className={posStyles.checkboxLabel}>
            <input
              type="checkbox"
              checked={offlineMode}
              onChange={(e) => setOfflineMode(e.target.checked)}
            />
            Offline Queue Mode ({offlineQueue.length})
          </label>
        </div>
      }
      metrics={
        <div className={posStyles.kpiGrid}>
          <MetricCard
            label="Active Shift"
            value={activeSession ? activeSession.sessionNumber : 'Closed'}
            hint={
              activeSession
                ? `Expected Cash: ${activeSession.expectedCashAmount}`
                : 'Open a shift to bill'
            }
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

      {offlineMode || offlineQueue.length > 0 ? (
        <div className={posStyles.offlineBanner}>
          <div className={posStyles.actionRow}>
            <span>
              <strong>Offline Queue:</strong> {offlineQueue.length} local sale(s) queued in browser
              storage.
            </span>
            {offlineQueue.length > 0 ? (
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={handleSyncOfflineQueue}
              >
                Sync Now ({offlineQueue.length})
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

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
          { id: 'handoffs', label: `Journal Handoffs (${handoffs.length})` },
          { id: 'hardware', label: 'Peripherals & Print' },
          { id: 'storeEod', label: 'Store EOD Close' }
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
                        onClick={() =>
                          updateCartLine(index, { quantity: Number(line.quantity) - 1 })
                        }
                      >
                        -
                      </Button>
                      <strong>{line.quantity}</strong>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          updateCartLine(index, { quantity: Number(line.quantity) + 1 })
                        }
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
                <PermissionGate anyPermissions={[PERMISSIONS.POS_SALE_CREATE]}>
                  <Button
                    variant="primary"
                    disabled={cartLines.length === 0 || !activeSession || submitting}
                    onClick={openCheckoutModal}
                  >
                    Pay & Checkout ({cartTotals.total})
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={cartLines.length === 0 || !selectedRegisterId || submitting}
                    onClick={handleSuspendCart}
                  >
                    Hold Bill
                  </Button>
                </PermissionGate>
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

      {activeTab === 'held' ? (
        <div className={posStyles.panelCard}>
          {carts.length === 0 ? (
            <EmptyState
              title="No held bills"
              description="Tap Hold Bill on an active cart to suspend a sale for later recall."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'cartNumber',
                  header: 'Held Bill #',
                  render: (r) => <strong>{r.cartNumber}</strong>
                },
                {
                  key: 'customerName',
                  header: 'Customer',
                  render: (r) => r.customerName || 'Walk-in'
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge status={r.status} variant={statusVariant(r.status)} />
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  render: (r) => (
                    <div className={posStyles.actionRow}>
                      <Button size="sm" variant="primary" onClick={() => handleRecallCart(r)}>
                        Recall to Cart
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => handleAbandonCart(r)}>
                        Abandon
                      </Button>
                    </div>
                  )
                }
              ]}
              rows={carts}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )}
        </div>
      ) : null}

      {activeTab === 'receipts' ? (
        <div className={posStyles.panelCard}>
          {transactions.length === 0 ? (
            <EmptyState
              title="No receipts posted yet"
              description="Open a shift and complete a POS checkout to generate receipts."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'transactionNumber',
                  header: 'Receipt #',
                  render: (r) => <strong>{r.transactionNumber}</strong>
                },
                { key: 'transactionType', header: 'Type', render: (r) => r.transactionType },
                {
                  key: 'customerName',
                  header: 'Customer',
                  render: (r) => r.customerName || 'Walk-in'
                },
                {
                  key: 'totalAmount',
                  header: 'Total',
                  render: (r) => `${r.totalAmount} ${r.currencyCode}`
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge status={r.status} variant={statusVariant(r.status)} />
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  render: (r) => (
                    <div className={posStyles.actionRow}>
                      <Button size="sm" variant="secondary" onClick={() => handleInspectReceipt(r)}>
                        Reprint
                      </Button>
                      {r.transactionType === 'SALE' &&
                      ['COMPLETED', 'PARTIALLY_REFUNDED'].includes(r.status) ? (
                        <PermissionGate anyPermissions={[PERMISSIONS.POS_SALE_REFUND]}>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={!activeSession || submitting}
                            onClick={() => handleOpenRefundModal(r)}
                          >
                            Refund
                          </Button>
                        </PermissionGate>
                      ) : null}
                      {r.transactionType === 'SALE' && r.status === 'COMPLETED' ? (
                        <PermissionGate anyPermissions={[PERMISSIONS.POS_SALE_VOID]}>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={submitting}
                            onClick={() => handleVoidReceipt(r)}
                          >
                            Void
                          </Button>
                        </PermissionGate>
                      ) : null}
                    </div>
                  )
                }
              ]}
              rows={transactions}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )}
        </div>
      ) : null}

      {activeTab === 'sessions' ? (
        <div className={posStyles.panelCard}>
          {sessions.length === 0 ? (
            <EmptyState
              title="No cashier shifts recorded"
              description="Open a shift on an active register to track drawer balances."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'sessionNumber',
                  header: 'Shift #',
                  render: (r) => <strong>{r.sessionNumber}</strong>
                },
                { key: 'registerCode', header: 'Register', render: (r) => r.registerCode || '-' },
                {
                  key: 'expectedCashAmount',
                  header: 'Expected Cash',
                  render: (r) => r.expectedCashAmount
                },
                {
                  key: 'countedCashAmount',
                  header: 'Counted Cash',
                  render: (r) => r.countedCashAmount ?? '-'
                },
                {
                  key: 'cashVarianceAmount',
                  header: 'Variance',
                  render: (r) => r.cashVarianceAmount ?? '-'
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge status={r.status} variant={statusVariant(r.status)} />
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  render: (r) =>
                    r.status === 'CLOSED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.POS_SESSION_RECONCILE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={submitting}
                          onClick={() => handleReconcileSession(r)}
                        >
                          Reconcile (SoD)
                        </Button>
                      </PermissionGate>
                    ) : null
                }
              ]}
              rows={sessions}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )}
        </div>
      ) : null}

      {activeTab === 'handoffs' ? (
        <div className={posStyles.panelCard}>
          {handoffs.length === 0 ? (
            <EmptyState
              title="No POS journal handoffs yet"
              description="Completed sales, voids, refunds, and reconciled shifts automatically emit accounting contracts."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'handoffNumber',
                  header: 'Handoff #',
                  render: (r) => <strong>{r.handoffNumber}</strong>
                },
                { key: 'handoffType', header: 'Type', render: (r) => r.handoffType },
                {
                  key: 'grossAmount',
                  header: 'Gross Amount',
                  render: (r) => `${r.grossAmount} ${r.currencyCode}`
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge status={r.status} variant={statusVariant(r.status)} />
                }
              ]}
              rows={handoffs}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )}
        </div>
      ) : null}

      {activeTab === 'hardware' || activeTab === 'storeEod' ? (
        <PosHardwarePanel
          mode={activeTab}
          tenantContext={tenantContext}
          selectedRegisterId={selectedRegisterId}
          activeSession={activeSession}
          warehouses={warehouses}
        />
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

      <Modal
        open={checkoutModalOpen}
        onClose={() => setCheckoutModalOpen(false)}
        title={`Collect Split Payment — Total Due ${cartTotals.total}`}
      >
        <form className={posStyles.panelCard} onSubmit={handleCompleteCheckout}>
          {tenders.map((t, idx) => (
            <div key={idx} className={posStyles.formGrid}>
              <FormField label={`Tender #${idx + 1} Method`}>
                <SelectInput
                  value={t.paymentMethod}
                  onChange={(e) =>
                    setTenders((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, paymentMethod: e.target.value } : row
                      )
                    )
                  }
                >
                  <option value="CASH">Cash</option>
                  <option value="CARD_TERMINAL">Card Terminal (Tokenized)</option>
                  <option value="MOBILE_WALLET">Mobile Wallet</option>
                  <option value="GIFT_CARD">Gift Card</option>
                  <option value="ON_ACCOUNT">Customer Credit (On Account)</option>
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                </SelectInput>
              </FormField>
              <FormField label="Amount Tendered" required>
                <TextInput
                  value={t.tenderedAmount}
                  onChange={(e) =>
                    setTenders((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, tenderedAmount: e.target.value } : row
                      )
                    )
                  }
                />
              </FormField>
            </div>
          ))}
          <div className={posStyles.actionRow}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() =>
                setTenders((prev) => [
                  ...prev,
                  { paymentMethod: 'CARD_TERMINAL', tenderedAmount: '0.00' }
                ])
              }
            >
              + Add Split Tender
            </Button>
            {tenders.length > 1 ? (
              <Button
                type="button"
                size="sm"
                variant="danger"
                onClick={() => setTenders((prev) => prev.slice(0, -1))}
              >
                Remove Last
              </Button>
            ) : null}
          </div>
          <div>
            Tendered: <strong>{tenderedTotal.toFixed(2)}</strong> | Estimated Change:{' '}
            <strong>{Math.max(0, tenderedTotal - Number(cartTotals.total)).toFixed(2)}</strong>
          </div>
          <Button type="submit" variant="primary" disabled={submitting}>
            Post POS Receipt
          </Button>
        </form>
      </Modal>

      <Modal
        open={receiptModalOpen}
        onClose={() => setReceiptModalOpen(false)}
        title={activeReceiptTx ? `Receipt ${activeReceiptTx.transactionNumber}` : 'POS Receipt'}
      >
        {activeReceiptTx ? (
          <div className={posStyles.panelCard}>
            <div className={posStyles.receiptPaper}>
              {`${activeReceiptTx.receiptPayload?.headerText || 'UDS7 POS RECEIPT'}\n`}
              {`Receipt: ${activeReceiptTx.transactionNumber} (${activeReceiptTx.transactionType})\n`}
              {`Register: ${activeReceiptTx.registerCode || '-'} | Shift: ${activeReceiptTx.sessionNumber || '-'}\n`}
              {`Status: ${activeReceiptTx.status}\n`}
              {`----------------------------------------\n`}
              {(activeReceiptTx.lines || [])
                .map(
                  (l) =>
                    `${l.productName || l.productId} x${l.quantity} @ ${l.unitPrice} = ${l.lineTotal}`
                )
                .join('\n')}
              {`\n----------------------------------------\n`}
              {`Subtotal: ${activeReceiptTx.subtotalAmount}\n`}
              {`Discount: -${activeReceiptTx.discountAmount}\n`}
              {`Tax: ${activeReceiptTx.taxAmount}\n`}
              {`TOTAL: ${activeReceiptTx.totalAmount} ${activeReceiptTx.currencyCode}\n`}
              {`Paid: ${activeReceiptTx.paidAmount} | Change: ${activeReceiptTx.changeDueAmount}\n`}
              {activeReceiptTx.receiptPayload?.footerText || ''}
            </div>
            <div className={posStyles.actionRow}>
              <Button
                variant="secondary"
                onClick={() => typeof window !== 'undefined' && window.print()}
              >
                Print / Save Receipt
              </Button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={cashMoveModalOpen}
        onClose={() => setCashMoveModalOpen(false)}
        title="Drawer Cash Pay-In / Safe Drop"
      >
        <form className={posStyles.panelCard} onSubmit={handleCashMovement}>
          <div className={posStyles.formGrid}>
            <FormField label="Movement Type">
              <SelectInput
                value={cashMoveForm.movementType}
                onChange={(e) => setCashMoveForm((p) => ({ ...p, movementType: e.target.value }))}
              >
                <option value="PAY_IN">Pay In (+)</option>
                <option value="CASH_DROP">Cash Drop (-)</option>
                <option value="SAFE_DROP">Safe Drop (-)</option>
                <option value="PETTY_CASH_OUT">Petty Cash Out (-)</option>
              </SelectInput>
            </FormField>
            <FormField label="Amount" required>
              <TextInput
                value={cashMoveForm.amount}
                onChange={(e) => setCashMoveForm((p) => ({ ...p, amount: e.target.value }))}
              />
            </FormField>
            <FormField label="Reason" required>
              <TextInput
                value={cashMoveForm.reason}
                onChange={(e) => setCashMoveForm((p) => ({ ...p, reason: e.target.value }))}
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={submitting}>
            Record Drawer Movement
          </Button>
        </form>
      </Modal>

      <Modal
        open={closeShiftModalOpen}
        onClose={() => setCloseShiftModalOpen(false)}
        title={activeSession ? `Close Shift ${activeSession.sessionNumber}` : 'Close Shift'}
      >
        <form className={posStyles.panelCard} onSubmit={handleCloseShift}>
          <div>
            Expected Drawer Cash: <strong>{activeSession?.expectedCashAmount || '0.00'}</strong>
          </div>
          <FormField label="Counted Cash in Drawer" required>
            <TextInput
              value={closeCountInput}
              onChange={(e) => setCloseCountInput(e.target.value)}
            />
          </FormField>
          <Button type="submit" variant="primary" disabled={submitting}>
            Confirm Close Shift
          </Button>
        </form>
      </Modal>

      <Modal
        open={refundModalOpen}
        onClose={() => setRefundModalOpen(false)}
        title={refundTargetTx ? `Refund ${refundTargetTx.transactionNumber}` : 'POS Refund'}
      >
        <form className={posStyles.panelCard} onSubmit={handleSubmitRefund}>
          <div className={posStyles.formGrid}>
            <FormField label="Receipt Item" required>
              <SelectInput
                value={refundForm.originalLineId}
                onChange={(e) => setRefundForm((p) => ({ ...p, originalLineId: e.target.value }))}
              >
                {(refundTargetTx?.lines || []).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.productSku || l.productId} (Sold {l.quantity}, Refunded {l.refundedQty})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Refund Quantity" required>
              <TextInput
                value={refundForm.quantity}
                onChange={(e) => setRefundForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField label="Refund Method">
              <SelectInput
                value={refundForm.refundMethod}
                onChange={(e) => setRefundForm((p) => ({ ...p, refundMethod: e.target.value }))}
              >
                <option value="CASH">Cash Refund</option>
                <option value="CARD_TERMINAL">Card Terminal Refund</option>
                <option value="GIFT_CARD">Store Gift Card</option>
              </SelectInput>
            </FormField>
            <FormField label="Reason" required>
              <TextInput
                value={refundForm.reason}
                onChange={(e) => setRefundForm((p) => ({ ...p, reason: e.target.value }))}
              />
            </FormField>
          </div>
          <label className={posStyles.checkboxLabel}>
            <input
              type="checkbox"
              checked={refundForm.restockInventory}
              onChange={(e) => setRefundForm((p) => ({ ...p, restockInventory: e.target.checked }))}
            />
            Restock refunded item into inventory
          </label>
          <Button type="submit" variant="primary" disabled={submitting}>
            Authorize & Post Refund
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
