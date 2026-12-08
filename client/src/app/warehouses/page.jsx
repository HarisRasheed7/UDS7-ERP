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
import { masterDataService, warehouseService } from '../../services';
import styles from '../workspace.module.css';
import whStyles from './warehouses.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
    case 'RELEASED':
    case 'RECEIVED':
    case 'APPROVED':
    case 'COMPLETED':
    case 'BALANCED':
    case 'IN_STOCK':
      return 'success';
    case 'REQUESTED':
    case 'DISPATCHED':
    case 'PARTIALLY_RECEIVED':
    case 'IN_TRANSIT':
    case 'PENDING_PUTAWAY':
      return 'warning';
    case 'QUARANTINED':
    case 'EXPIRED':
    case 'RECALLED':
    case 'REJECTED':
    case 'REVOKED':
    case 'LOCKED':
      return 'danger';
    default:
      return 'neutral';
  }
}

function makeKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function WarehousesWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('bins');
  const [warehouses, setWarehouses] = useState([]);
  const [selectedWhId, setSelectedWhId] = useState('');
  const [detail, setDetail] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [reconcile, setReconcile] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [trace, setTrace] = useState({ lots: [], serials: [], events: [] });
  const [products, setProducts] = useState([]);

  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Modals
  const [showCreateWh, setShowCreateWh] = useState(false);
  const [whForm, setWhForm] = useState({
    code: '',
    name: '',
    warehouseType: 'FULFILLMENT',
    pickingStrategy: 'FEFO',
    restrictToAssignedUsers: false
  });

  const [showCreateBin, setShowCreateBin] = useState(false);
  const [binForm, setBinForm] = useState({
    code: '',
    name: '',
    binLevel: 'BIN',
    parentBinId: '',
    maxCapacityQty: '',
    pickPriority: 50
  });

  const [showBinOp, setShowBinOp] = useState(false);
  const [opForm, setOpForm] = useState({
    taskType: 'BIN_TRANSFER',
    productId: '',
    quantity: '1.0000',
    sourceBinId: '',
    destinationBinId: '',
    batchNumber: '',
    notes: ''
  });

  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [recvForm, setRecvForm] = useState({
    productId: '',
    quantity: '10.0000',
    unitCost: '10.0000',
    binId: '',
    batchNumber: '',
    expiryDate: '',
    serialsCsv: ''
  });

  const [showTransferModal, setShowTransferModal] = useState(false);
  const [trfForm, setTrfForm] = useState({
    sourceWarehouseId: '',
    destinationWarehouseId: '',
    transferMode: 'TWO_STEP',
    productId: '',
    quantity: '1.0000',
    batchNumber: '',
    notes: ''
  });

  const loadData = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setError(null);
    try {
      const [whRes, trfRes, trcRes, prodRes] = await Promise.allSettled([
        warehouseService.listWarehouses(tenantContext, {
          search: searchTerm.trim() || undefined,
          pageSize: 50
        }),
        warehouseService.listTransfers(tenantContext),
        warehouseService.getTraceability(tenantContext),
        masterDataService.listProducts(tenantContext, { pageSize: 100 })
      ]);

      const whList = whRes.status === 'fulfilled' ? whRes.value.data || [] : [];
      setWarehouses(whList);
      if (whRes.status === 'rejected') {
        setError(whRes.reason?.message || 'Unable to load warehouses.');
      }

      const activeId =
        selectedWhId && whList.some((w) => w.id === selectedWhId)
          ? selectedWhId
          : whList[0]?.id || '';
      if (activeId !== selectedWhId) setSelectedWhId(activeId);

      if (trfRes.status === 'fulfilled') setTransfers(trfRes.value.data?.items || []);
      if (trcRes.status === 'fulfilled') {
        setTrace(trcRes.value.data || { lots: [], serials: [], events: [] });
      }
      if (prodRes.status === 'fulfilled') setProducts(prodRes.value.products || []);

      if (activeId) {
        const [detRes, taskRes, recRes] = await Promise.allSettled([
          warehouseService.getWarehouseDetail(tenantContext, activeId),
          warehouseService.listTasks(tenantContext, activeId),
          warehouseService.reconcileWarehouseBins(tenantContext, activeId)
        ]);
        if (detRes.status === 'fulfilled') setDetail(detRes.value.data || null);
        if (taskRes.status === 'fulfilled') setTasks(taskRes.value.data?.items || []);
        if (recRes.status === 'fulfilled') setReconcile(recRes.value.data?.items || []);
      } else {
        setDetail(null);
        setTasks([]);
        setReconcile([]);
      }
    } catch (err) {
      setError(err.message || 'Failed loading warehouse workspace.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, searchTerm, selectedWhId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeBins = detail?.bins || [];
  const stockProducts = useMemo(
    () =>
      (products || []).filter(
        (p) =>
          p.status === 'ACTIVE' && p.productType !== 'SERVICE' && p.productType !== 'NON_STOCK_ITEM'
      ),
    [products]
  );

  const handleCreateWarehouse = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await warehouseService.createWarehouse(tenantContext, whForm);
      notify.success('Warehouse Created', `Warehouse ${res.data?.code} ready.`);
      setShowCreateWh(false);
      setWhForm({
        code: '',
        name: '',
        warehouseType: 'FULFILLMENT',
        pickingStrategy: 'FEFO',
        restrictToAssignedUsers: false
      });
      if (res.data?.id) setSelectedWhId(res.data.id);
      await loadData();
    } catch (err) {
      setError(err.message || 'Failed creating warehouse.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateBin = async (e) => {
    e.preventDefault();
    if (!tenantContext || !selectedWhId) return;
    setSubmitting(true);
    setError(null);
    try {
      await warehouseService.createBin(tenantContext, selectedWhId, {
        code: binForm.code,
        name: binForm.name,
        binLevel: binForm.binLevel,
        parentBinId: binForm.parentBinId || null,
        maxCapacityQty: binForm.maxCapacityQty ? binForm.maxCapacityQty : null,
        pickPriority: Number(binForm.pickPriority || 50)
      });
      notify.success('Storage Location Created', `Bin ${binForm.code} added cleanly.`);
      setShowCreateBin(false);
      setBinForm({
        code: '',
        name: '',
        binLevel: 'BIN',
        parentBinId: '',
        maxCapacityQty: '',
        pickPriority: 50
      });
      await loadData();
    } catch (err) {
      setError(err.message || 'Failed creating bin.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReceivePutaway = async (e) => {
    e.preventDefault();
    if (!tenantContext || !selectedWhId) return;
    setSubmitting(true);
    setError(null);
    try {
      const serialNumbers = recvForm.serialsCsv
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await warehouseService.receiveIntoWarehouse(
        tenantContext,
        selectedWhId,
        {
          lines: [
            {
              productId: recvForm.productId || stockProducts[0]?.id,
              quantity: recvForm.quantity,
              unitCost: recvForm.unitCost || undefined,
              binId: recvForm.binId || undefined,
              batchNumber: recvForm.batchNumber.trim() || undefined,
              expiryDate: recvForm.expiryDate || undefined,
              serialNumbers
            }
          ]
        },
        makeKey('wh-rcv')
      );
      notify.success('Received & Binned', 'Warehouse stock and traceability updated.');
      setShowReceiveModal(false);
      await loadData();
    } catch (err) {
      setError(err.message || 'Warehouse receive failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteBinOp = async (e) => {
    e.preventDefault();
    if (!tenantContext || !selectedWhId) return;
    setSubmitting(true);
    setError(null);
    try {
      await warehouseService.executeBinOperation(tenantContext, selectedWhId, {
        taskType: opForm.taskType,
        productId: opForm.productId || stockProducts[0]?.id,
        quantity: opForm.quantity,
        sourceBinId: opForm.sourceBinId || null,
        destinationBinId: opForm.destinationBinId,
        batchNumber: opForm.batchNumber.trim() || null,
        notes: opForm.notes || null
      });
      notify.success('Bin Operation Complete', `${opForm.taskType} posted cleanly.`);
      setShowBinOp(false);
      await loadData();
    } catch (err) {
      setError(err.message || 'Bin operation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTransfer = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setError(null);
    try {
      await warehouseService.createTransfer(tenantContext, {
        sourceWarehouseId: trfForm.sourceWarehouseId || warehouses[0]?.id,
        destinationWarehouseId: trfForm.destinationWarehouseId || warehouses[1]?.id,
        transferMode: trfForm.transferMode,
        notes: trfForm.notes || undefined,
        lines: [
          {
            productId: trfForm.productId || stockProducts[0]?.id,
            quantity: trfForm.quantity,
            batchNumber: trfForm.batchNumber.trim() || undefined
          }
        ]
      });
      notify.success('Transfer Requested', 'Inter-warehouse transfer queued.');
      setShowTransferModal(false);
      await loadData();
    } catch (err) {
      setError(err.message || 'Transfer creation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransferStep = async (trfId, step, extra = {}) => {
    if (!tenantContext) return;
    setError(null);
    try {
      if (step === 'APPROVE' || step === 'REJECT') {
        await warehouseService.decideTransfer(tenantContext, trfId, { action: step });
        notify.success(`Transfer ${step === 'APPROVE' ? 'Approved' : 'Rejected'}`);
      } else if (step === 'DISPATCH') {
        await warehouseService.dispatchTransfer(tenantContext, trfId, extra, makeKey('wh-disp'));
        notify.success('Transfer Dispatched', 'Stock moved to SYS-IN-TRANSIT.');
      } else if (step === 'RECEIVE') {
        await warehouseService.receiveTransfer(tenantContext, trfId, extra, makeKey('wh-trf-rcv'));
        notify.success('Transfer Received', 'Stock landed in destination warehouse.');
      }
      await loadData();
    } catch (err) {
      setError(err.message || `Transfer ${step} failed.`);
    }
  };

  const handleLotQcChange = async (lotId, qcStatus) => {
    if (!tenantContext) return;
    setError(null);
    try {
      await warehouseService.updateLotQcStatus(tenantContext, lotId, { qcStatus });
      notify.success('Lot QC Updated', `Batch marked ${qcStatus}.`);
      await loadData();
    } catch (err) {
      setError(err.message || 'Unable to update lot QC status.');
    }
  };

  return (
    <ListWorkspaceTemplate
      title="Warehouse & Location Management"
      subtitle="Physical warehouse hierarchies, bin capacities, scoped operator controls, in-transit transfers, and end-to-end batch/serial traceability."
      actions={
        <div className={whStyles.actionRow}>
          <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_CATALOG_MANAGE]}>
            <Button size="sm" onClick={() => setShowCreateWh(true)}>
              New Warehouse
            </Button>
          </PermissionGate>
          {selectedWhId ? (
            <>
              <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_BINS_MANAGE]}>
                <Button size="sm" variant="secondary" onClick={() => setShowCreateBin(true)}>
                  Add Bin / Zone
                </Button>
              </PermissionGate>
              <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_OPERATIONS_EXECUTE]}>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setRecvForm((p) => ({
                      ...p,
                      productId: p.productId || stockProducts[0]?.id || '',
                      binId: activeBins.find((b) => b.isReceivable)?.id || ''
                    }));
                    setShowReceiveModal(true);
                  }}
                >
                  Receive & Put-Away
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setOpForm((p) => ({
                      ...p,
                      productId: p.productId || stockProducts[0]?.id || '',
                      destinationBinId: activeBins.find((b) => b.isReceivable)?.id || ''
                    }));
                    setShowBinOp(true);
                  }}
                >
                  Bin Transfer / Put-Away
                </Button>
              </PermissionGate>
              <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE]}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={warehouses.length < 2}
                  onClick={() => {
                    setTrfForm((p) => ({
                      ...p,
                      sourceWarehouseId: selectedWhId,
                      destinationWarehouseId:
                        warehouses.find((w) => w.id !== selectedWhId)?.id || '',
                      productId: p.productId || stockProducts[0]?.id || ''
                    }));
                    setShowTransferModal(true);
                  }}
                >
                  New Transfer
                </Button>
              </PermissionGate>
            </>
          ) : null}
        </div>
      }
      toolbar={
        <FilterBar
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder="Filter warehouses by code or name..."
          filters={
            <SelectInput
              aria-label="Active warehouse"
              value={selectedWhId}
              onChange={(e) => setSelectedWhId(e.target.value)}
            >
              <option value="">Select warehouse</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name} ({w.pickingStrategy})
                </option>
              ))}
            </SelectInput>
          }
          actions={
            <Button variant="secondary" size="sm" onClick={loadData}>
              Refresh
            </Button>
          }
        />
      }
    >
      <div className={styles.sectionBlock}>
        <div className={whStyles.kpiGrid}>
          <MetricCard
            label="Warehouses"
            value={warehouses.length}
            hint="Bound 1:1 to authoritative inventory locations"
          />
          <MetricCard
            label="Storage Bins"
            value={activeBins.length}
            hint={
              detail?.warehouse
                ? `Strategy: ${detail.warehouse.pickingStrategy}`
                : 'Select warehouse'
            }
          />
          <MetricCard
            label="Inter-Warehouse Transfers"
            value={transfers.length}
            hint="Authorized & transit-tracked movements"
          />
          <MetricCard
            label="Lots & Serials Tracked"
            value={`${trace.lots.length} / ${trace.serials.length}`}
            hint="Batch/expiry QC + unique serial custody"
          />
        </div>

        {error ? <ValidationSummary title="Warehouse Management Notice" message={error} /> : null}

        <div className={whStyles.tabBar} role="tablist" aria-label="Warehouse Views">
          {[
            { key: 'bins', label: `Bins & Placement (${activeBins.length})` },
            { key: 'tasks', label: `Tasks & Reconcile (${tasks.length})` },
            { key: 'transfers', label: `Transfers (${transfers.length})` },
            { key: 'access', label: `Access Grants (${detail?.accessGrants?.length || 0})` },
            { key: 'traceability', label: `Lot/Serial Traceability (${trace.events.length})` }
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              className={`${whStyles.tabBtn} ${activeTab === tab.key ? whStyles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'bins' && (
          <div className={whStyles.splitGrid}>
            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Storage Hierarchy & Capacity</h3>
              {activeBins.length === 0 && !loading ? (
                <EmptyState
                  title="No warehouse bins found"
                  description="Create your first warehouse or storage zone/bin to organize put-away and FEFO picking."
                />
              ) : (
                <DataTable
                  loading={loading}
                  rows={activeBins}
                  columns={[
                    { key: 'code', label: 'Bin Code' },
                    { key: 'name', label: 'Name' },
                    { key: 'binLevel', label: 'Level' },
                    { key: 'currentOnHandQty', label: 'On Hand' },
                    { key: 'maxCapacityQty', label: 'Max Capacity' },
                    {
                      key: 'status',
                      label: 'Status',
                      render: (row) => (
                        <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                      )
                    }
                  ]}
                />
              )}
            </div>

            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Bin Stock & Lot Placement</h3>
              <DataTable
                loading={loading}
                rows={detail?.binBalances || []}
                columns={[
                  { key: 'binCode', label: 'Bin' },
                  { key: 'sku', label: 'SKU' },
                  { key: 'batchNumber', label: 'Batch' },
                  { key: 'expiryDate', label: 'Expiry' },
                  { key: 'onHandQty', label: 'On Hand' },
                  { key: 'availableQty', label: 'Available' }
                ]}
              />
            </div>
          </div>
        )}

        {activeTab === 'tasks' && (
          <div className={whStyles.splitGrid}>
            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Put-Away, Pick & Bin Transfer Tasks</h3>
              <DataTable
                loading={loading}
                rows={tasks}
                columns={[
                  { key: 'taskNumber', label: 'Task #' },
                  { key: 'taskType', label: 'Type' },
                  { key: 'sku', label: 'SKU' },
                  { key: 'sourceBinCode', label: 'From Bin' },
                  { key: 'destinationBinCode', label: 'To Bin' },
                  { key: 'completedQty', label: 'Qty' },
                  {
                    key: 'status',
                    label: 'Status',
                    render: (row) => (
                      <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                    )
                  }
                ]}
              />
            </div>

            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Warehouse vs Bin Reconciliation</h3>
              <DataTable
                loading={loading}
                rows={reconcile.map((r, i) => ({ id: `${r.productId}-${i}`, ...r }))}
                columns={[
                  { key: 'sku', label: 'SKU' },
                  { key: 'warehouseOnHandQty', label: 'Warehouse Ledger' },
                  { key: 'assignedInBinsQty', label: 'In Bins' },
                  { key: 'unassignedPutawayQty', label: 'Pending Put-Away' },
                  {
                    key: 'status',
                    label: 'Alignment',
                    render: (row) => (
                      <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                    )
                  }
                ]}
              />
            </div>
          </div>
        )}

        {activeTab === 'transfers' && (
          <section className={styles.sectionBlock}>
            <DataTable
              loading={loading}
              rows={transfers}
              columns={[
                { key: 'transferNumber', label: 'Transfer #' },
                { key: 'transferMode', label: 'Mode' },
                { key: 'sourceWarehouseCode', label: 'Source' },
                { key: 'destinationWarehouseCode', label: 'Destination' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (row) => (
                    <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                  )
                },
                {
                  key: 'actions',
                  label: 'Workflow Actions',
                  render: (row) => (
                    <div className={whStyles.actionRow}>
                      {row.status === 'REQUESTED' && (
                        <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_TRANSFERS_APPROVE]}>
                          <Button size="sm" onClick={() => handleTransferStep(row.id, 'APPROVE')}>
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => handleTransferStep(row.id, 'REJECT')}
                          >
                            Reject
                          </Button>
                        </PermissionGate>
                      )}
                      {row.status === 'APPROVED' && (
                        <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE]}>
                          <Button size="sm" onClick={() => handleTransferStep(row.id, 'DISPATCH')}>
                            Dispatch
                          </Button>
                        </PermissionGate>
                      )}
                      {['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(row.status) && (
                        <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_TRANSFERS_MANAGE]}>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleTransferStep(row.id, 'RECEIVE')}
                          >
                            Receive All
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

        {activeTab === 'access' && (
          <section className={styles.sectionBlock}>
            <div className={whStyles.hintBanner}>
              Warehouse Restriction Mode:{' '}
              <strong>
                {detail?.warehouse?.restrictToAssignedUsers
                  ? 'STRICT (Assigned Operators Only)'
                  : 'ABAC Role Scoped + Optional Operator Overrides'}
              </strong>
            </div>
            <DataTable
              loading={loading}
              rows={detail?.accessGrants || []}
              columns={[
                { key: 'userFullName', label: 'User' },
                { key: 'userEmail', label: 'Email' },
                {
                  key: 'status',
                  label: 'Status',
                  render: (row) => (
                    <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                  )
                },
                {
                  key: 'canPutaway',
                  label: 'Put-Away',
                  render: (r) => (r.canPutaway ? 'Yes' : 'No')
                },
                { key: 'canPick', label: 'Pick', render: (r) => (r.canPick ? 'Yes' : 'No') },
                {
                  key: 'canTransferOut',
                  label: 'Transfer Out',
                  render: (r) => (r.canTransferOut ? 'Yes' : 'No')
                },
                {
                  key: 'canTransferIn',
                  label: 'Transfer In',
                  render: (r) => (r.canTransferIn ? 'Yes' : 'No')
                }
              ]}
            />
          </section>
        )}

        {activeTab === 'traceability' && (
          <div className={whStyles.splitGrid}>
            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Batch / Lot Expiry & QC Registry</h3>
              <DataTable
                loading={loading}
                rows={trace.lots}
                columns={[
                  { key: 'sku', label: 'SKU' },
                  { key: 'batchNumber', label: 'Batch' },
                  { key: 'expiryDate', label: 'Expiry Date' },
                  {
                    key: 'qcStatus',
                    label: 'QC Status',
                    render: (row) => (
                      <StatusBadge variant={statusVariant(row.qcStatus)}>
                        {row.qcStatus}
                      </StatusBadge>
                    )
                  },
                  {
                    key: 'actions',
                    label: 'Hold / Release',
                    render: (row) => (
                      <PermissionGate anyPermissions={[PERMISSIONS.WAREHOUSE_TRACEABILITY_MANAGE]}>
                        <div className={whStyles.actionRow}>
                          {row.qcStatus !== 'QUARANTINED' ? (
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => handleLotQcChange(row.id, 'QUARANTINED')}
                            >
                              Quarantine
                            </Button>
                          ) : (
                            <Button size="sm" onClick={() => handleLotQcChange(row.id, 'RELEASED')}>
                              Release
                            </Button>
                          )}
                        </div>
                      </PermissionGate>
                    )
                  }
                ]}
              />
            </div>

            <div className={whStyles.panelCard}>
              <h3 className={whStyles.panelTitle}>Serial Units & Traceability Events</h3>
              <DataTable
                loading={loading}
                rows={trace.serials}
                columns={[
                  { key: 'sku', label: 'SKU' },
                  { key: 'serialNumber', label: 'Serial #' },
                  { key: 'batchNumber', label: 'Batch' },
                  { key: 'warehouseCode', label: 'Warehouse' },
                  { key: 'binCode', label: 'Bin' },
                  {
                    key: 'status',
                    label: 'Status',
                    render: (row) => (
                      <StatusBadge variant={statusVariant(row.status)}>{row.status}</StatusBadge>
                    )
                  }
                ]}
              />
            </div>
          </div>
        )}
      </div>

      <Modal
        isOpen={showCreateWh}
        title="Create Physical Warehouse"
        onClose={() => setShowCreateWh(false)}
      >
        <form onSubmit={handleCreateWarehouse} className={styles.sectionBlock}>
          <div className={whStyles.formGrid}>
            <FormField id="wh-code" label="Warehouse Code" required>
              <TextInput
                required
                placeholder="WH-NORTH"
                value={whForm.code}
                onChange={(e) => setWhForm((p) => ({ ...p, code: e.target.value }))}
              />
            </FormField>
            <FormField id="wh-name" label="Warehouse Name" required>
              <TextInput
                required
                placeholder="Northern Fulfillment Center"
                value={whForm.name}
                onChange={(e) => setWhForm((p) => ({ ...p, name: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="wh-type" label="Warehouse Type">
              <SelectInput
                value={whForm.warehouseType}
                onChange={(e) => setWhForm((p) => ({ ...p, warehouseType: e.target.value }))}
              >
                <option value="FULFILLMENT">Fulfillment</option>
                <option value="DISTRIBUTION">Distribution</option>
                <option value="COLD_STORAGE">Cold Storage</option>
                <option value="MANUFACTURING">Manufacturing</option>
                <option value="RETAIL_BACKROOM">Retail Backroom</option>
              </SelectInput>
            </FormField>
            <FormField id="wh-pick-strategy" label="Picking Strategy">
              <SelectInput
                value={whForm.pickingStrategy}
                onChange={(e) => setWhForm((p) => ({ ...p, pickingStrategy: e.target.value }))}
              >
                <option value="FEFO">FEFO (First Expired First Out)</option>
                <option value="FIFO">FIFO (First In First Out)</option>
                <option value="MANUAL">Manual Selection</option>
              </SelectInput>
            </FormField>
          </div>
          <Checkbox
            id="wh-restrict-users"
            label="Restrict operations strictly to explicitly granted operators"
            checked={whForm.restrictToAssignedUsers}
            onChange={(e) =>
              setWhForm((p) => ({ ...p, restrictToAssignedUsers: e.target.checked }))
            }
          />
          <div className={whStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              Create Warehouse
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowCreateWh(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showCreateBin}
        title="Add Hierarchical Storage Location"
        onClose={() => setShowCreateBin(false)}
      >
        <form onSubmit={handleCreateBin} className={styles.sectionBlock}>
          <div className={whStyles.formGrid}>
            <FormField id="bin-code" label="Code" required>
              <TextInput
                required
                placeholder="RCK-A1"
                value={binForm.code}
                onChange={(e) => setBinForm((p) => ({ ...p, code: e.target.value }))}
              />
            </FormField>
            <FormField id="bin-name" label="Name" required>
              <TextInput
                required
                placeholder="Rack A1"
                value={binForm.name}
                onChange={(e) => setBinForm((p) => ({ ...p, name: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="bin-level" label="Location Level">
              <SelectInput
                value={binForm.binLevel}
                onChange={(e) => setBinForm((p) => ({ ...p, binLevel: e.target.value }))}
              >
                <option value="ZONE">Zone</option>
                <option value="AISLE">Aisle</option>
                <option value="RACK">Rack</option>
                <option value="SHELF">Shelf</option>
                <option value="BIN">Bin</option>
                <option value="RECEIVING_DOCK">Receiving Dock</option>
                <option value="STAGING">Staging</option>
                <option value="DISPATCH">Dispatch</option>
                <option value="QUARANTINE">Quarantine</option>
              </SelectInput>
            </FormField>
            <FormField id="bin-parent" label="Parent Location">
              <SelectInput
                value={binForm.parentBinId}
                onChange={(e) => setBinForm((p) => ({ ...p, parentBinId: e.target.value }))}
              >
                <option value="">Top-level (Warehouse root)</option>
                {activeBins.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} ({b.binLevel})
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="bin-cap" label="Max Capacity (Optional)">
              <TextInput
                value={binForm.maxCapacityQty}
                onChange={(e) => setBinForm((p) => ({ ...p, maxCapacityQty: e.target.value }))}
              />
            </FormField>
            <FormField id="bin-priority" label="Pick Priority">
              <TextInput
                type="number"
                value={binForm.pickPriority}
                onChange={(e) => setBinForm((p) => ({ ...p, pickPriority: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={whStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              Save Storage Bin
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowCreateBin(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showReceiveModal}
        title="Receive Stock into Warehouse & Put-Away"
        onClose={() => setShowReceiveModal(false)}
      >
        <form onSubmit={handleReceivePutaway} className={styles.sectionBlock}>
          <FormField id="rcv-prod" label="Product" required>
            <SelectInput
              value={recvForm.productId}
              onChange={(e) => setRecvForm((p) => ({ ...p, productId: e.target.value }))}
            >
              {stockProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <div className={whStyles.formGrid}>
            <FormField id="rcv-qty" label="Quantity" required>
              <TextInput
                required
                value={recvForm.quantity}
                onChange={(e) => setRecvForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField id="rcv-bin" label="Destination Bin">
              <SelectInput
                value={recvForm.binId}
                onChange={(e) => setRecvForm((p) => ({ ...p, binId: e.target.value }))}
              >
                <option value="">Auto-select dock/bin</option>
                {activeBins
                  .filter((b) => b.isReceivable)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="rcv-batch" label="Batch / Lot Number">
              <TextInput
                placeholder="LOT-2026-01"
                value={recvForm.batchNumber}
                onChange={(e) => setRecvForm((p) => ({ ...p, batchNumber: e.target.value }))}
              />
            </FormField>
            <FormField id="rcv-exp" label="Expiry Date">
              <TextInput
                type="date"
                value={recvForm.expiryDate}
                onChange={(e) => setRecvForm((p) => ({ ...p, expiryDate: e.target.value }))}
              />
            </FormField>
          </div>
          <FormField id="rcv-serials" label="Serial Numbers (Comma-separated if serial-tracked)">
            <TextInput
              placeholder="SN-1001, SN-1002"
              value={recvForm.serialsCsv}
              onChange={(e) => setRecvForm((p) => ({ ...p, serialsCsv: e.target.value }))}
            />
          </FormField>
          <div className={whStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              Post Warehouse Receipt
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowReceiveModal(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showBinOp}
        title="Execute Put-Away / Pick / Bin Move"
        onClose={() => setShowBinOp(false)}
      >
        <form onSubmit={handleExecuteBinOp} className={styles.sectionBlock}>
          <div className={whStyles.formGrid}>
            <FormField id="op-type" label="Task Type">
              <SelectInput
                value={opForm.taskType}
                onChange={(e) => setOpForm((p) => ({ ...p, taskType: e.target.value }))}
              >
                <option value="BIN_TRANSFER">Internal Bin Move</option>
                <option value="PUTAWAY">Put-Away Task</option>
                <option value="PICK">Pick to Staging</option>
              </SelectInput>
            </FormField>
            <FormField id="op-prod" label="Product" required>
              <SelectInput
                value={opForm.productId}
                onChange={(e) => setOpForm((p) => ({ ...p, productId: e.target.value }))}
              >
                {stockProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="op-src" label="Source Bin (Empty = Unbinned Put-Away)">
              <SelectInput
                value={opForm.sourceBinId}
                onChange={(e) => setOpForm((p) => ({ ...p, sourceBinId: e.target.value }))}
              >
                <option value="">None (Assign unassigned stock)</option>
                {activeBins.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="op-dest" label="Destination Bin" required>
              <SelectInput
                value={opForm.destinationBinId}
                onChange={(e) => setOpForm((p) => ({ ...p, destinationBinId: e.target.value }))}
              >
                {activeBins
                  .filter((b) => b.isReceivable)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
              </SelectInput>
            </FormField>
          </div>
          <FormField id="op-qty" label="Quantity" required>
            <TextInput
              required
              value={opForm.quantity}
              onChange={(e) => setOpForm((p) => ({ ...p, quantity: e.target.value }))}
            />
          </FormField>
          <div className={whStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              Complete Task
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowBinOp(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showTransferModal}
        title="Request Inter-Warehouse Stock Transfer"
        onClose={() => setShowTransferModal(false)}
      >
        <form onSubmit={handleCreateTransfer} className={styles.sectionBlock}>
          <div className={whStyles.formGrid}>
            <FormField id="trf-src" label="Source Warehouse" required>
              <SelectInput
                value={trfForm.sourceWarehouseId}
                onChange={(e) => setTrfForm((p) => ({ ...p, sourceWarehouseId: e.target.value }))}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="trf-dest" label="Destination Warehouse" required>
              <SelectInput
                value={trfForm.destinationWarehouseId}
                onChange={(e) =>
                  setTrfForm((p) => ({ ...p, destinationWarehouseId: e.target.value }))
                }
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={whStyles.formGrid}>
            <FormField id="trf-mode" label="Transfer Workflow Mode">
              <SelectInput
                value={trfForm.transferMode}
                onChange={(e) => setTrfForm((p) => ({ ...p, transferMode: e.target.value }))}
              >
                <option value="TWO_STEP">Two-Step (Dispatch via Transit to Receive)</option>
                <option value="DIRECT">Direct Instant Transfer</option>
              </SelectInput>
            </FormField>
            <FormField id="trf-prod" label="Product" required>
              <SelectInput
                value={trfForm.productId}
                onChange={(e) => setTrfForm((p) => ({ ...p, productId: e.target.value }))}
              >
                {stockProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <FormField id="trf-qty" label="Quantity" required>
            <TextInput
              required
              value={trfForm.quantity}
              onChange={(e) => setTrfForm((p) => ({ ...p, quantity: e.target.value }))}
            />
          </FormField>
          <FormField id="trf-notes" label="Transfer Notes">
            <TextArea
              rows={2}
              value={trfForm.notes}
              onChange={(e) => setTrfForm((p) => ({ ...p, notes: e.target.value }))}
            />
          </FormField>
          <div className={whStyles.actionRow}>
            <Button type="submit" disabled={submitting}>
              Submit Transfer Request
            </Button>
            <Button type="button" variant="ghost" onClick={() => setShowTransferModal(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function WarehousesPage() {
  return (
    <RouteAccessGuard anyPermissions={[PERMISSIONS.WAREHOUSE_CATALOG_VIEW]} requiresOrg>
      <WarehousesWorkspaceBody />
    </RouteAccessGuard>
  );
}
