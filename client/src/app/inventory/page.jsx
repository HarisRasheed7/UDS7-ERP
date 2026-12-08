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
import { inventoryService, masterDataService } from '../../services';
import styles from '../workspace.module.css';
import invStyles from './inventory.module.css';

const { PERMISSIONS } = shared;

function variantForStatus(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
    case 'FULFILLED':
    case 'MATCHED':
    case 'REPAIRED':
    case 'OPEN':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'PARTIALLY_FULFILLED':
    case 'SOFT_LOCKED':
      return 'warning';
    case 'REJECTED':
    case 'REVERSED':
    case 'DISCREPANCY_FOUND':
    case 'LOCKED':
      return 'danger';
    case 'ACTIVE':
      return 'info';
    default:
      return 'neutral';
  }
}

function generateClientIdempotencyKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function InventoryEngineBody() {
  const { activeOrganization, activeScope, locations } = useOrganization();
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

  const [activeTab, setActiveTab] = useState('balances');
  const [searchFilter, setSearchFilter] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [txTypeFilter, setTxTypeFilter] = useState('');

  const [balances, setBalances] = useState([]);
  const [movements, setMovements] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [policyState, setPolicyState] = useState({ effectivePolicy: null, periodLocks: [] });
  const [reconcileRuns, setReconcileRuns] = useState([]);

  const [products, setProducts] = useState([]);
  const [uoms, setUoms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const [txModalMode, setTxModalMode] = useState(null);
  const [txForm, setTxForm] = useState({
    sourceLocationId: '',
    destinationLocationId: '',
    productId: '',
    uomId: '',
    quantity: '1.0000',
    unitCost: '',
    direction: 'INCREASE',
    reasonCode: 'CYCLE_COUNT',
    referenceCode: '',
    notes: ''
  });

  const [reverseTarget, setReverseTarget] = useState(null);
  const [reverseReason, setReverseReason] = useState('');

  const [policyForm, setPolicyForm] = useState({
    allowNegativeStock: false,
    allowBackdating: true,
    maxBackdateDays: 30,
    allowFuturePosting: false,
    requireAdjustmentApproval: true,
    strictPeriodLock: true
  });
  const [lockForm, setLockForm] = useState({
    periodName: '',
    startDate: '',
    endDate: '',
    lockStatus: 'LOCKED',
    allowReversalIntoLocked: false,
    reason: ''
  });

  const activeLocations = useMemo(
    () => (locations || []).filter((l) => l.status === 'ACTIVE'),
    [locations]
  );

  const stockProducts = useMemo(
    () =>
      (products || []).filter(
        (p) =>
          p.status === 'ACTIVE' && p.productType !== 'SERVICE' && p.productType !== 'NON_STOCK_ITEM'
      ),
    [products]
  );

  const loadAll = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setError(null);
    try {
      const [balRes, movRes, txRes, resRes, polRes, recRes, prodRes, uomRes] =
        await Promise.allSettled([
          inventoryService.listBalances(tenantContext, {
            search: searchFilter.trim() || undefined,
            locationId: locationFilter || undefined,
            pageSize: 50
          }),
          inventoryService.listMovements(tenantContext, {
            locationId: locationFilter || undefined,
            pageSize: 50
          }),
          inventoryService.listTransactions(tenantContext, {
            transactionType: txTypeFilter || undefined,
            locationId: locationFilter || undefined,
            search: searchFilter.trim() || undefined,
            pageSize: 50
          }),
          inventoryService.listReservations(tenantContext, {
            locationId: locationFilter || undefined,
            pageSize: 50
          }),
          inventoryService.inspectPolicies(tenantContext, {
            locationId: locationFilter || undefined
          }),
          inventoryService.listReconciliationRuns(tenantContext),
          masterDataService.listProducts(tenantContext, { pageSize: 100 }),
          masterDataService.listUoms(tenantContext)
        ]);

      if (balRes.status === 'fulfilled') setBalances(balRes.value.data || []);
      else setError(balRes.reason?.message || 'Unable to load inventory balances.');

      if (movRes.status === 'fulfilled') setMovements(movRes.value.data || []);
      if (txRes.status === 'fulfilled') setTransactions(txRes.value.data || []);
      if (resRes.status === 'fulfilled') setReservations(resRes.value.data || []);

      if (polRes.status === 'fulfilled') {
        const pData = polRes.value.data || {};
        setPolicyState(pData);
        if (pData.effectivePolicy) {
          setPolicyForm({
            allowNegativeStock: Boolean(pData.effectivePolicy.allowNegativeStock),
            allowBackdating: Boolean(pData.effectivePolicy.allowBackdating),
            maxBackdateDays: pData.effectivePolicy.maxBackdateDays ?? 30,
            allowFuturePosting: Boolean(pData.effectivePolicy.allowFuturePosting),
            requireAdjustmentApproval: Boolean(pData.effectivePolicy.requireAdjustmentApproval),
            strictPeriodLock: Boolean(pData.effectivePolicy.strictPeriodLock)
          });
        }
      }

      if (recRes.status === 'fulfilled') {
        setReconcileRuns(recRes.value.data?.items || []);
      }

      if (prodRes.status === 'fulfilled') setProducts(prodRes.value.products || []);
      if (uomRes.status === 'fulfilled') setUoms(uomRes.value || []);
    } catch (err) {
      setError(err.message || 'Failed loading inventory workspace.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, searchFilter, locationFilter, txTypeFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCommandModal = (mode) => {
    const firstLoc = activeLocations[0]?.id || '';
    const secondLoc = activeLocations[1]?.id || firstLoc;
    const firstProd = stockProducts[0]?.id || '';
    const firstUom = stockProducts[0]?.defaultUomId || uoms[0]?.id || '';
    setTxModalMode(mode);
    setTxForm({
      sourceLocationId: firstLoc,
      destinationLocationId: mode === 'TRANSFER' ? secondLoc : firstLoc,
      productId: firstProd,
      uomId: firstUom,
      quantity: '1.0000',
      unitCost: '',
      direction: 'INCREASE',
      reasonCode: mode === 'ADJUSTMENT' ? 'CYCLE_COUNT' : '',
      referenceCode: '',
      notes: ''
    });
  };

  const handleSubmitCommand = async (e) => {
    e.preventDefault();
    if (!tenantContext || !txModalMode) return;
    setSubmitting(true);
    setError(null);
    const idempotencyKey = generateClientIdempotencyKey(txModalMode.toLowerCase());

    try {
      const lineBase = {
        productId: txForm.productId,
        uomId: txForm.uomId || undefined,
        quantity: txForm.quantity
      };

      if (txModalMode === 'RECEIPT') {
        await inventoryService.postReceipt(
          tenantContext,
          {
            destinationLocationId: txForm.destinationLocationId,
            referenceCode: txForm.referenceCode || undefined,
            notes: txForm.notes || undefined,
            lines: [
              {
                ...lineBase,
                ...(txForm.unitCost !== '' ? { unitCost: txForm.unitCost } : {})
              }
            ]
          },
          idempotencyKey
        );
        notify.success('Receipt Posted', 'Stock receipt posted cleanly.');
      } else if (txModalMode === 'ISSUE') {
        await inventoryService.postIssue(
          tenantContext,
          {
            sourceLocationId: txForm.sourceLocationId,
            referenceCode: txForm.referenceCode || undefined,
            notes: txForm.notes || undefined,
            lines: [lineBase]
          },
          idempotencyKey
        );
        notify.success('Issue Posted', 'Stock issue posted cleanly.');
      } else if (txModalMode === 'TRANSFER') {
        await inventoryService.postTransfer(
          tenantContext,
          {
            sourceLocationId: txForm.sourceLocationId,
            destinationLocationId: txForm.destinationLocationId,
            referenceCode: txForm.referenceCode || undefined,
            notes: txForm.notes || undefined,
            lines: [lineBase]
          },
          idempotencyKey
        );
        notify.success('Transfer Posted', 'Atomic stock transfer completed.');
      } else if (txModalMode === 'ADJUSTMENT') {
        await inventoryService.createAdjustment(
          tenantContext,
          {
            locationId: txForm.destinationLocationId,
            reasonCode: txForm.reasonCode || 'CYCLE_COUNT',
            notes: txForm.notes || undefined,
            lines: [
              {
                ...lineBase,
                direction: txForm.direction,
                ...(txForm.unitCost !== '' ? { unitCost: txForm.unitCost } : {})
              }
            ]
          },
          idempotencyKey
        );
        notify.success('Adjustment Submitted', 'Stock adjustment recorded cleanly.');
      } else if (txModalMode === 'RESERVATION') {
        await inventoryService.createReservation(
          tenantContext,
          {
            locationId: txForm.sourceLocationId,
            productId: txForm.productId,
            uomId: txForm.uomId || undefined,
            quantity: txForm.quantity,
            referenceCode: txForm.referenceCode || undefined,
            notes: txForm.notes || undefined
          },
          idempotencyKey
        );
        notify.success('Reservation Created', 'Available stock committed cleanly.');
      }

      setTxModalMode(null);
      await loadAll();
    } catch (err) {
      setError(err.message || 'Inventory operation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdjustmentDecision = async (txId, action) => {
    if (!tenantContext) return;
    setError(null);
    try {
      await inventoryService.decideAdjustment(tenantContext, txId, { action });
      notify.success(
        'Adjustment Updated',
        `Adjustment ${action === 'APPROVE' ? 'approved & posted' : 'rejected'}.`
      );
      await loadAll();
    } catch (err) {
      setError(err.message || 'Unable to process adjustment decision.');
    }
  };

  const handleConfirmReverse = async (e) => {
    e.preventDefault();
    if (!tenantContext || !reverseTarget) return;
    setSubmitting(true);
    setError(null);
    try {
      await inventoryService.reverseTransaction(
        tenantContext,
        reverseTarget.id,
        { reason: reverseReason.trim() || 'Operational correction' },
        generateClientIdempotencyKey('rev')
      );
      notify.success(
        'Transaction Reversed',
        `Transaction ${reverseTarget.transactionNumber} reversed via contra movement.`
      );
      setReverseTarget(null);
      setReverseReason('');
      await loadAll();
    } catch (err) {
      setError(err.message || 'Reversal failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReservationAction = async (resId, action) => {
    if (!tenantContext) return;
    setError(null);
    try {
      if (action === 'FULFILL') {
        await inventoryService.fulfillReservation(
          tenantContext,
          resId,
          {},
          generateClientIdempotencyKey('fulfill')
        );
        notify.success('Reservation Fulfilled', 'Physical stock issued atomically.');
      } else {
        await inventoryService.releaseReservation(tenantContext, resId, {
          reason: 'Manual release'
        });
        notify.success('Reservation Released', 'Committed stock returned to available balance.');
      }
      await loadAll();
    } catch (err) {
      setError(err.message || 'Reservation update failed.');
    }
  };

  const handleSavePolicy = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setError(null);
    try {
      await inventoryService.upsertPolicy(tenantContext, {
        scopeType: 'ORGANIZATION',
        ...policyForm
      });
      notify.success('Policy Saved', 'Organization inventory policy updated.');
      await loadAll();
    } catch (err) {
      setError(err.message || 'Failed saving inventory policy.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreatePeriodLock = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setError(null);
    try {
      await inventoryService.createPeriodLock(tenantContext, {
        scopeType: 'ORGANIZATION',
        ...lockForm
      });
      notify.success('Period Lock Created', 'Posting window updated cleanly.');
      setLockForm({
        periodName: '',
        startDate: '',
        endDate: '',
        lockStatus: 'LOCKED',
        allowReversalIntoLocked: false,
        reason: ''
      });
      await loadAll();
    } catch (err) {
      setError(err.message || 'Failed creating period lock.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRunReconciliation = async (repairBalances = false) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await inventoryService.reconcileInventory(tenantContext, { repairBalances });
      const run = res.data;
      notify.success(
        `Reconciliation ${run?.status || 'Complete'}`,
        `Checked ${run?.totalBalancesChecked || 0} balances (${run?.discrepancyCount || 0} discrepancies).`
      );
      await loadAll();
    } catch (err) {
      setError(err.message || 'Reconciliation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const pendingAdjustmentsCount = transactions.filter(
    (t) => t.transactionType === 'ADJUSTMENT' && t.status === 'PENDING_APPROVAL'
  ).length;
  const activeReservationsCount = reservations.filter((r) =>
    ['ACTIVE', 'PARTIALLY_FULFILLED'].includes(r.status)
  ).length;
  const latestRun = reconcileRuns[0] || null;

  return (
    <ListWorkspaceTemplate
      title="Inventory Transaction Engine"
      subtitle="Authoritative append-only stock ledger, atomic movements, UOM conversions, reservations, SoD adjustments, and balance reconciliation."
      actions={
        <div className={invStyles.actionRow}>
          <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_TRANSACTIONS_RECEIVE]}>
            <Button size="sm" onClick={() => openCommandModal('RECEIPT')}>
              Receive Stock
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_TRANSACTIONS_ISSUE]}>
            <Button size="sm" variant="secondary" onClick={() => openCommandModal('ISSUE')}>
              Issue Stock
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_TRANSACTIONS_TRANSFER]}>
            <Button size="sm" variant="secondary" onClick={() => openCommandModal('TRANSFER')}>
              Transfer Stock
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE]}>
            <Button size="sm" variant="ghost" onClick={() => openCommandModal('RESERVATION')}>
              Reserve Stock
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_STOCK_ADJUST]}>
            <Button size="sm" variant="ghost" onClick={() => openCommandModal('ADJUSTMENT')}>
              Adjust Stock
            </Button>
          </PermissionGate>
        </div>
      }
      toolbar={
        <FilterBar
          searchValue={searchFilter}
          onSearchChange={setSearchFilter}
          searchPlaceholder="Filter by SKU, location, transaction number..."
          filters={
            <>
              <SelectInput
                aria-label="Filter by location"
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
              >
                <option value="">All locations</option>
                {activeLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} — {l.name}
                  </option>
                ))}
              </SelectInput>
              <SelectInput
                aria-label="Filter by transaction type"
                value={txTypeFilter}
                onChange={(e) => setTxTypeFilter(e.target.value)}
              >
                <option value="">All types</option>
                <option value="RECEIPT">Receipt</option>
                <option value="ISSUE">Issue</option>
                <option value="TRANSFER">Transfer</option>
                <option value="ADJUSTMENT">Adjustment</option>
                <option value="REVERSAL">Reversal</option>
              </SelectInput>
            </>
          }
          actions={
            <Button variant="secondary" size="sm" onClick={loadAll}>
              Refresh
            </Button>
          }
        />
      }
    >
      <div className={styles.sectionBlock}>
        <div className={invStyles.kpiGrid}>
          <MetricCard
            label="Tracked Balance Slots"
            value={balances.length}
            hint="Location x Product x Tracking slots"
          />
          <MetricCard
            label="Active Reservations"
            value={activeReservationsCount}
            hint="Committed quantities held from available stock"
          />
          <MetricCard
            label="Pending Adjustments"
            value={pendingAdjustmentsCount}
            hint="Awaiting separate SoD approver"
          />
          <MetricCard
            label="Last Reconciliation"
            value={latestRun ? latestRun.status : 'NOT_RUN'}
            hint={
              latestRun
                ? `${latestRun.totalBalancesChecked} checked (${latestRun.discrepancyCount} mismatch)`
                : 'Run ledger verification cleanly'
            }
          />
        </div>

        {error ? <ValidationSummary title="Inventory Engine Notice" message={error} /> : null}

        <div className={invStyles.tabBar} role="tablist" aria-label="Inventory Workspace Views">
          {[
            { key: 'balances', label: `Stock Balances (${balances.length})` },
            { key: 'transactions', label: `Transactions (${transactions.length})` },
            { key: 'movements', label: `Immutable Ledger (${movements.length})` },
            { key: 'reservations', label: `Reservations (${reservations.length})` },
            { key: 'policies', label: 'Policies, Locks & Reconciliation' }
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              className={`${invStyles.tabBtn} ${activeTab === tab.key ? invStyles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'balances' && (
          <section className={styles.sectionBlock}>
            {balances.length === 0 && !loading ? (
              <EmptyState
                title="No stock balances recorded yet"
                description="Post a receipt into an active location to initialize your authoritative stock balance and ledger."
              />
            ) : (
              <DataTable
                loading={loading}
                rows={balances}
                columns={[
                  { key: 'sku', label: 'SKU' },
                  { key: 'productName', label: 'Product' },
                  {
                    key: 'locationCode',
                    label: 'Location',
                    render: (row) => `${row.locationCode || ''} — ${row.locationName || ''}`
                  },
                  { key: 'trackingKey', label: 'Lot / Serial Scope' },
                  { key: 'baseUomCode', label: 'Base UOM' },
                  { key: 'onHandQty', label: 'On Hand' },
                  { key: 'reservedQty', label: 'Reserved' },
                  { key: 'availableQty', label: 'Available' },
                  { key: 'valuationCost', label: 'Valuation Cost' }
                ]}
              />
            )}
          </section>
        )}

        {activeTab === 'transactions' && (
          <section className={styles.sectionBlock}>
            <DataTable
              loading={loading}
              rows={transactions}
              columns={[
                { key: 'transactionNumber', label: 'Number' },
                { key: 'transactionType', label: 'Type' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (row) => (
                    <StatusBadge variant={variantForStatus(row.status)}>{row.status}</StatusBadge>
                  )
                },
                { key: 'sourceLocationName', label: 'Source' },
                { key: 'destinationLocationName', label: 'Destination' },
                { key: 'reasonCode', label: 'Reason' },
                {
                  key: 'effectiveAt',
                  label: 'Effective Date',
                  render: (row) => new Date(row.effectiveAt).toLocaleString()
                },
                {
                  key: 'actions',
                  label: 'Actions',
                  render: (row) => (
                    <div className={invStyles.actionRow}>
                      {row.transactionType === 'ADJUSTMENT' &&
                        row.status === 'PENDING_APPROVAL' && (
                          <PermissionGate
                            anyPermissions={[PERMISSIONS.INVENTORY_ADJUSTMENT_APPROVE]}
                          >
                            <Button
                              size="sm"
                              onClick={() => handleAdjustmentDecision(row.id, 'APPROVE')}
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => handleAdjustmentDecision(row.id, 'REJECT')}
                            >
                              Reject
                            </Button>
                          </PermissionGate>
                        )}
                      {row.status === 'POSTED' && row.transactionType !== 'REVERSAL' && (
                        <PermissionGate
                          anyPermissions={[PERMISSIONS.INVENTORY_TRANSACTIONS_REVERSE]}
                        >
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setReverseTarget(row);
                              setReverseReason('');
                            }}
                          >
                            Reverse
                          </Button>
                        </PermissionGate>
                      )}
                    </div>
                  )
                }
              ]}
            />
          </section>
        )}

        {activeTab === 'movements' && (
          <section className={styles.sectionBlock}>
            <DataTable
              loading={loading}
              rows={movements}
              columns={[
                { key: 'sequenceNo', label: 'Seq #' },
                { key: 'transactionNumber', label: 'Transaction' },
                { key: 'movementType', label: 'Movement Type' },
                { key: 'sku', label: 'SKU' },
                { key: 'locationCode', label: 'Location' },
                {
                  key: 'quantityDelta',
                  label: 'Delta (Base)',
                  render: (row) => {
                    const isNeg = String(row.quantityDelta).startsWith('-');
                    return (
                      <span className={isNeg ? invStyles.deltaNegative : invStyles.deltaPositive}>
                        {isNeg ? row.quantityDelta : `+${row.quantityDelta}`}{' '}
                        {row.baseUomCode || ''}
                      </span>
                    );
                  }
                },
                {
                  key: 'balanceAfter',
                  label: 'Before -> After',
                  render: (row) => `${row.balanceBefore} -> ${row.balanceAfter}`
                },
                {
                  key: 'isReversed',
                  label: 'State',
                  render: (row) => (
                    <StatusBadge variant={row.isReversed ? 'danger' : 'success'}>
                      {row.isReversed ? 'REVERSED' : 'IMMUTABLE'}
                    </StatusBadge>
                  )
                }
              ]}
            />
          </section>
        )}

        {activeTab === 'reservations' && (
          <section className={styles.sectionBlock}>
            <DataTable
              loading={loading}
              rows={reservations}
              columns={[
                { key: 'reservationNumber', label: 'Reservation #' },
                { key: 'sku', label: 'SKU' },
                { key: 'locationCode', label: 'Location' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (row) => (
                    <StatusBadge variant={variantForStatus(row.status)}>{row.status}</StatusBadge>
                  )
                },
                { key: 'reservedBaseQty', label: 'Reserved' },
                { key: 'fulfilledBaseQty', label: 'Fulfilled' },
                { key: 'remainingBaseQty', label: 'Remaining' },
                {
                  key: 'actions',
                  label: 'Actions',
                  render: (row) =>
                    ['ACTIVE', 'PARTIALLY_FULFILLED'].includes(row.status) ? (
                      <div className={invStyles.actionRow}>
                        <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_TRANSACTIONS_ISSUE]}>
                          <Button
                            size="sm"
                            onClick={() => handleReservationAction(row.id, 'FULFILL')}
                          >
                            Fulfill Issue
                          </Button>
                        </PermissionGate>
                        <PermissionGate
                          anyPermissions={[PERMISSIONS.INVENTORY_RESERVATIONS_MANAGE]}
                        >
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleReservationAction(row.id, 'RELEASE')}
                          >
                            Release
                          </Button>
                        </PermissionGate>
                      </div>
                    ) : null
                }
              ]}
            />
          </section>
        )}

        {activeTab === 'policies' && (
          <section className={invStyles.splitGrid}>
            <form className={invStyles.panelCard} onSubmit={handleSavePolicy}>
              <h3 className={invStyles.panelTitle}>Stock Control & Backdating Policy</h3>
              <Checkbox
                id="inv-allow-neg"
                label="Allow Negative Stock Balances"
                checked={policyForm.allowNegativeStock}
                onChange={(e) =>
                  setPolicyForm((prev) => ({ ...prev, allowNegativeStock: e.target.checked }))
                }
              />
              <Checkbox
                id="inv-allow-backdate"
                label="Allow Backdated Postings Within Open Periods"
                checked={policyForm.allowBackdating}
                onChange={(e) =>
                  setPolicyForm((prev) => ({ ...prev, allowBackdating: e.target.checked }))
                }
              />
              <FormField id="inv-max-backdate" label="Max Backdate Window (Days)">
                <TextInput
                  type="number"
                  min="0"
                  max="3650"
                  value={policyForm.maxBackdateDays ?? ''}
                  onChange={(e) =>
                    setPolicyForm((prev) => ({
                      ...prev,
                      maxBackdateDays: e.target.value === '' ? null : Number(e.target.value)
                    }))
                  }
                />
              </FormField>
              <Checkbox
                id="inv-require-adj-approval"
                label="Require Dual Approval (SoD) for Stock Adjustments"
                checked={policyForm.requireAdjustmentApproval}
                onChange={(e) =>
                  setPolicyForm((prev) => ({
                    ...prev,
                    requireAdjustmentApproval: e.target.checked
                  }))
                }
              />
              <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_POLICIES_MANAGE]}>
                <Button type="submit" disabled={submitting}>
                  Save Organization Policy
                </Button>
              </PermissionGate>
            </form>

            <div className={invStyles.panelCard}>
              <h3 className={invStyles.panelTitle}>Period Locks & Ledger Reconciliation</h3>
              <form onSubmit={handleCreatePeriodLock} className={invStyles.formGrid}>
                <FormField id="inv-lock-name" label="Period Label" required>
                  <TextInput
                    required
                    placeholder="2026-Q4 Close"
                    value={lockForm.periodName}
                    onChange={(e) => setLockForm((p) => ({ ...p, periodName: e.target.value }))}
                  />
                </FormField>
                <FormField id="inv-lock-start" label="Start Date" required>
                  <TextInput
                    required
                    type="date"
                    value={lockForm.startDate}
                    onChange={(e) => setLockForm((p) => ({ ...p, startDate: e.target.value }))}
                  />
                </FormField>
                <FormField id="inv-lock-end" label="End Date" required>
                  <TextInput
                    required
                    type="date"
                    value={lockForm.endDate}
                    onChange={(e) => setLockForm((p) => ({ ...p, endDate: e.target.value }))}
                  />
                </FormField>
                <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_POLICIES_MANAGE]}>
                  <Button type="submit" size="sm" disabled={submitting}>
                    Add Period Lock
                  </Button>
                </PermissionGate>
              </form>

              <PermissionGate anyPermissions={[PERMISSIONS.INVENTORY_RECONCILE_EXECUTE]}>
                <div className={invStyles.actionRow}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => handleRunReconciliation(false)}
                  >
                    Verify Ledger Integrity
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={submitting}
                    onClick={() => handleRunReconciliation(true)}
                  >
                    Reconcile & Repair Projections
                  </Button>
                </div>
              </PermissionGate>

              <DataTable
                rows={policyState.periodLocks || []}
                columns={[
                  { key: 'periodName', label: 'Period' },
                  { key: 'startDate', label: 'From' },
                  { key: 'endDate', label: 'To' },
                  {
                    key: 'lockStatus',
                    label: 'Lock Status',
                    render: (row) => (
                      <StatusBadge variant={variantForStatus(row.lockStatus)}>
                        {row.lockStatus}
                      </StatusBadge>
                    )
                  }
                ]}
              />
            </div>
          </section>
        )}
      </div>

      <Modal
        isOpen={Boolean(txModalMode)}
        title={txModalMode ? `Execute Inventory ${txModalMode}` : ''}
        onClose={() => setTxModalMode(null)}
      >
        <form onSubmit={handleSubmitCommand} className={styles.sectionBlock}>
          {(txModalMode === 'ISSUE' ||
            txModalMode === 'TRANSFER' ||
            txModalMode === 'RESERVATION') && (
            <FormField id="tx-src-loc" label="Source Location" required>
              <SelectInput
                value={txForm.sourceLocationId}
                onChange={(e) => setTxForm((p) => ({ ...p, sourceLocationId: e.target.value }))}
              >
                {activeLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} — {l.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          )}
          {(txModalMode === 'RECEIPT' ||
            txModalMode === 'TRANSFER' ||
            txModalMode === 'ADJUSTMENT') && (
            <FormField
              id="tx-dest-loc"
              label={txModalMode === 'ADJUSTMENT' ? 'Location' : 'Destination Location'}
              required
            >
              <SelectInput
                value={txForm.destinationLocationId}
                onChange={(e) =>
                  setTxForm((p) => ({ ...p, destinationLocationId: e.target.value }))
                }
              >
                {activeLocations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.code} — {l.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          )}
          <FormField id="tx-product" label="Product" required>
            <SelectInput
              value={txForm.productId}
              onChange={(e) => {
                const selected = stockProducts.find((sp) => sp.id === e.target.value);
                setTxForm((p) => ({
                  ...p,
                  productId: e.target.value,
                  uomId: selected?.defaultUomId || p.uomId
                }));
              }}
            >
              {stockProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <div className={invStyles.formGrid}>
            <FormField id="tx-qty" label="Quantity (NUMERIC(20,4))" required>
              <TextInput
                required
                value={txForm.quantity}
                onChange={(e) => setTxForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField id="tx-uom" label="Unit of Measure">
              <SelectInput
                value={txForm.uomId}
                onChange={(e) => setTxForm((p) => ({ ...p, uomId: e.target.value }))}
              >
                {uoms.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} — {u.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          {txModalMode === 'ADJUSTMENT' && (
            <div className={invStyles.formGrid}>
              <FormField id="tx-adj-dir" label="Adjustment Direction">
                <SelectInput
                  value={txForm.direction}
                  onChange={(e) => setTxForm((p) => ({ ...p, direction: e.target.value }))}
                >
                  <option value="INCREASE">Increase (+)</option>
                  <option value="DECREASE">Decrease (-)</option>
                </SelectInput>
              </FormField>
              <FormField id="tx-adj-reason" label="Reason Code" required>
                <TextInput
                  required
                  value={txForm.reasonCode}
                  onChange={(e) => setTxForm((p) => ({ ...p, reasonCode: e.target.value }))}
                />
              </FormField>
            </div>
          )}
          {(txModalMode === 'RECEIPT' || txModalMode === 'ADJUSTMENT') && (
            <FormField id="tx-unit-cost" label="Unit Cost (Optional)">
              <TextInput
                placeholder="Product standard cost if empty"
                value={txForm.unitCost}
                onChange={(e) => setTxForm((p) => ({ ...p, unitCost: e.target.value }))}
              />
            </FormField>
          )}
          <FormField id="tx-notes" label="Reference / Notes">
            <TextArea
              rows={2}
              value={txForm.notes}
              onChange={(e) => setTxForm((p) => ({ ...p, notes: e.target.value }))}
            />
          </FormField>
          <div className={invStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Submitting...' : 'Execute Transaction'}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setTxModalMode(null)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(reverseTarget)}
        title={`Reverse Transaction ${reverseTarget?.transactionNumber || ''}`}
        onClose={() => setReverseTarget(null)}
      >
        <form onSubmit={handleConfirmReverse} className={styles.sectionBlock}>
          <FormField id="rev-reason" label="Reversal Reason (Mandatory Audit Trail)" required>
            <TextArea
              required
              rows={3}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
            />
          </FormField>
          <div className={invStyles.actionRow}>
            <Button type="submit" variant="danger" disabled={submitting}>
              Post Contra Reversal
            </Button>
            <Button type="button" variant="ghost" onClick={() => setReverseTarget(null)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function InventoryPage() {
  return (
    <RouteAccessGuard anyPermissions={[PERMISSIONS.INVENTORY_STOCK_VIEW]} requiresOrg>
      <InventoryEngineBody />
    </RouteAccessGuard>
  );
}
