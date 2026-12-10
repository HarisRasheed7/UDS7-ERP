'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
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
import { masterDataService, purchasingService, warehouseService } from '../../services';
import styles from '../workspace.module.css';
import poStyles from './purchasing.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'APPROVED':
    case 'RECEIVED':
    case 'POSTED':
    case 'CONVERTED':
    case 'LIQUIDATED':
    case 'MATCHED':
    case 'BILLED':
    case 'NONE':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'PARTIALLY_RECEIVED':
    case 'PARTIALLY_CONVERTED':
    case 'PARTIALLY_LIQUIDATED':
    case 'PARTIALLY_RETURNED':
    case 'PENDING_AP_MATCH':
    case 'OPEN':
      return 'warning';
    case 'REJECTED':
    case 'CANCELLED':
    case 'DAMAGED':
    case 'QUALITY_HOLD':
    case 'WRONG_ITEM':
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

function PurchasingWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('orders');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorBanner, setErrorBanner] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [requisitions, setRequisitions] = useState([]);
  const [orders, setOrders] = useState([]);
  const [receipts, setReceipts] = useState([]);
  const [returnsList, setReturnsList] = useState([]);
  const [commitments, setCommitments] = useState([]);
  const [apHandoffs, setApHandoffs] = useState([]);

  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);

  const [selectedPoId, setSelectedPoId] = useState('');
  const [poDetail, setPoDetail] = useState(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);

  // Create Requisition Modal
  const [prModalOpen, setPrModalOpen] = useState(false);
  const [prForm, setPrForm] = useState({
    title: '',
    priority: 'NORMAL',
    preferredSupplierId: '',
    destinationWarehouseId: '',
    productId: '',
    requestedQty: '5',
    estimatedUnitPrice: '100.00',
    justification: '',
    submitImmediately: true
  });

  // Create PO Modal
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poForm, setPoForm] = useState({
    supplierId: '',
    destinationWarehouseId: '',
    productId: '',
    orderedQty: '10',
    unitPrice: '50.00',
    taxRatePct: '5',
    overDeliveryTolerancePct: '0',
    supplierTermsNotes: '',
    submitForApproval: true
  });

  // Post Goods Receipt Modal
  const [grnModalOpen, setGrnModalOpen] = useState(false);
  const [grnForm, setGrnForm] = useState({
    purchaseOrderLineId: '',
    receivedQty: '',
    acceptedQty: '',
    rejectedQty: '0',
    discrepancyType: 'NONE',
    discrepancyReason: '',
    supplierDeliveryNote: '',
    batchNumber: '',
    notes: ''
  });

  // Create Return Modal
  const [retModalOpen, setRetModalOpen] = useState(false);
  const [retForm, setRetForm] = useState({
    purchaseOrderId: '',
    purchaseOrderLineId: '',
    returnQty: '1',
    returnReason: 'Damaged items returned to supplier',
    submitForApproval: true
  });

  const loadWorkspaceData = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [prRes, poRes, grnRes, retRes, commRes, apRes, supRes, prodRes, whRes] =
        await Promise.all([
          purchasingService
            .listRequisitions(tenantContext, { pageSize: 50, q: searchQuery || undefined })
            .catch(() => ({ items: [] })),
          purchasingService
            .listPurchaseOrders(tenantContext, { pageSize: 50, q: searchQuery || undefined })
            .catch(() => ({ items: [] })),
          purchasingService
            .listGoodsReceipts(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] })),
          purchasingService
            .listPurchaseReturns(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] })),
          purchasingService
            .listCommitments(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] })),
          purchasingService
            .listApHandoffs(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] })),
          masterDataService
            .listSuppliers(tenantContext, { pageSize: 100 })
            .catch(() => ({ items: [] })),
          masterDataService
            .listProducts(tenantContext, { pageSize: 100 })
            .catch(() => ({ items: [] })),
          warehouseService
            .listWarehouses(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] }))
        ]);

      const nextOrders = poRes.items || [];
      setRequisitions(prRes.items || []);
      setOrders(nextOrders);
      setReceipts(grnRes.items || []);
      setReturnsList(retRes.items || []);
      setCommitments(commRes.items || []);
      setApHandoffs(apRes.items || []);
      setSuppliers(supRes.items || []);
      setProducts(prodRes.items || []);
      setWarehouses(whRes.items || []);

      if (!selectedPoId && nextOrders.length > 0) {
        setSelectedPoId(nextOrders[0].id);
      }
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load purchasing workspace data.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, searchQuery, selectedPoId]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const loadPoDetail = useCallback(
    async (poId) => {
      if (!tenantContext || !poId) return;
      try {
        const detail = await purchasingService.getPurchaseOrderDetail(tenantContext, poId);
        setPoDetail(detail);
        if (detail?.lines?.length > 0) {
          const firstOpen =
            detail.lines.find((l) => Number(l.remainingReceivableQty) > 0) || detail.lines[0];
          setGrnForm((prev) => ({
            ...prev,
            purchaseOrderLineId: firstOpen.id,
            receivedQty: firstOpen.remainingReceivableQty || '1',
            acceptedQty: firstOpen.remainingReceivableQty || '1',
            rejectedQty: '0',
            discrepancyType: 'NONE'
          }));
          setRetForm((prev) => ({
            ...prev,
            purchaseOrderId: detail.id,
            purchaseOrderLineId: detail.lines[0].id
          }));
        }
      } catch (err) {
        setErrorBanner(err.message || 'Failed to load PO details.');
      }
    },
    [tenantContext]
  );

  const handleOpenPoDetail = async (po) => {
    setSelectedPoId(po.id);
    await loadPoDetail(po.id);
    setDetailModalOpen(true);
  };

  const handleCreateRequisition = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await purchasingService.createRequisition(tenantContext, {
        title: prForm.title,
        priority: prForm.priority,
        preferredSupplierId: prForm.preferredSupplierId || null,
        destinationWarehouseId: prForm.destinationWarehouseId || null,
        justification: prForm.justification || null,
        submitImmediately: prForm.submitImmediately,
        lines: [
          {
            productId: prForm.productId,
            requestedQty: prForm.requestedQty,
            estimatedUnitPrice: prForm.estimatedUnitPrice || '0'
          }
        ]
      });
      notify.success('Purchase requisition created.');
      setPrModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create requisition.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecideRequisition = async (row, decision) => {
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await purchasingService.decideRequisition(tenantContext, row.id, {
        decision,
        reason: decision === 'REJECT' ? 'Rejected in procurement queue' : 'Approved'
      });
      notify.success(`Requisition ${row.requisitionNumber} ${decision.toLowerCase()}d.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Requisition decision failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreatePo = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const created = await purchasingService.createPurchaseOrder(tenantContext, {
        supplierId: poForm.supplierId,
        destinationWarehouseId: poForm.destinationWarehouseId || null,
        overDeliveryTolerancePct: poForm.overDeliveryTolerancePct || '0',
        supplierTermsNotes: poForm.supplierTermsNotes || null,
        submitForApproval: poForm.submitForApproval,
        lines: [
          {
            productId: poForm.productId,
            orderedQty: poForm.orderedQty,
            unitPrice: poForm.unitPrice,
            taxRatePct: poForm.taxRatePct || '0'
          }
        ]
      });
      notify.success(`Purchase Order ${created.poNumber} created.`);
      setPoModalOpen(false);
      setSelectedPoId(created.id);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create Purchase Order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecidePo = async (row, decision) => {
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await purchasingService.decidePurchaseOrder(tenantContext, row.id, {
        decision,
        reason: decision === 'REJECT' ? 'Rejected by approver' : 'Commercial terms verified'
      });
      notify.success(`PO ${row.poNumber} ${decision.toLowerCase()}d.`);
      await loadWorkspaceData();
      if (poDetail?.id === row.id) await loadPoDetail(row.id);
    } catch (err) {
      setErrorBanner(err.message || 'PO approval failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePostGoodsReceipt = async (e) => {
    e.preventDefault();
    if (!tenantContext || !poDetail) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const res = await purchasingService.postGoodsReceipt(
        tenantContext,
        poDetail.id,
        {
          warehouseId: poDetail.destinationWarehouseId || null,
          supplierDeliveryNote: grnForm.supplierDeliveryNote || null,
          notes: grnForm.notes || null,
          lines: [
            {
              purchaseOrderLineId: grnForm.purchaseOrderLineId,
              receivedQty: grnForm.receivedQty,
              acceptedQty: grnForm.acceptedQty,
              rejectedQty: grnForm.rejectedQty || '0',
              discrepancyType: grnForm.discrepancyType,
              discrepancyReason: grnForm.discrepancyReason || null,
              batchNumber: grnForm.batchNumber || null
            }
          ]
        },
        makeKey('grn')
      );
      notify.success(`Goods Receipt ${res.receiptNumber} posted via inventory ledger.`);
      setGrnModalOpen(false);
      await loadWorkspaceData();
      await loadPoDetail(poDetail.id);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to post Goods Receipt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateReturn = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const created = await purchasingService.createPurchaseReturn(tenantContext, {
        purchaseOrderId: retForm.purchaseOrderId || poDetail?.id,
        returnReason: retForm.returnReason,
        submitForApproval: retForm.submitForApproval,
        lines: [
          {
            purchaseOrderLineId: retForm.purchaseOrderLineId,
            returnQty: retForm.returnQty,
            reason: retForm.returnReason
          }
        ]
      });
      notify.success(`Purchase return ${created.returnNumber} created.`);
      setRetModalOpen(false);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create purchase return.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecideOrPostReturn = async (row, action) => {
    setSubmitting(true);
    setErrorBanner(null);
    try {
      if (action === 'APPROVE' || action === 'REJECT') {
        await purchasingService.decidePurchaseReturn(tenantContext, row.id, {
          decision: action,
          reason: action === 'APPROVE' ? 'Return approved' : 'Return rejected'
        });
      } else if (action === 'POST') {
        await purchasingService.postPurchaseReturn(tenantContext, row.id, {}, makeKey('prt'));
      }
      notify.success(`Updated return ${row.returnNumber}.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Return action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const supplierOptions = useMemo(
    () =>
      suppliers.map((s) => ({
        value: s.id,
        label: `${s.supplierCode} · ${s.name}`
      })),
    [suppliers]
  );

  const productOptions = useMemo(
    () =>
      products.map((p) => ({
        value: p.id,
        label: `${p.sku} · ${p.name}`
      })),
    [products]
  );

  const warehouseOptions = useMemo(
    () => [
      { value: '', label: 'Select Warehouse (Optional if location set)' },
      ...warehouses.map((w) => ({
        value: w.id,
        label: `${w.code} · ${w.name}`
      }))
    ],
    [warehouses]
  );

  const awaitingApprovalCount =
    requisitions.filter((r) => r.status === 'PENDING_APPROVAL').length +
    orders.filter((o) => o.status === 'PENDING_APPROVAL').length +
    returnsList.filter((r) => r.status === 'PENDING_APPROVAL').length;

  const openCommitmentCount = commitments.filter((c) =>
    ['OPEN', 'PARTIALLY_LIQUIDATED'].includes(c.status)
  ).length;

  return (
    <ListWorkspaceTemplate
      title="Purchasing & Procurement"
      subtitle="Traceable requisitions, supplier-term POs, SoD approvals, discrepancy goods receipts, returns, and AP handoff contracts."
      statusBadge={<StatusBadge label="Phase 23 · Active Engine" variant="success" />}
      primaryAction={
        <div className={poStyles.actionRow}>
          <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_REQUISITION_CREATE]}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setPrForm((prev) => ({
                  ...prev,
                  productId: prev.productId || products[0]?.id || '',
                  preferredSupplierId: prev.preferredSupplierId || suppliers[0]?.id || '',
                  destinationWarehouseId: prev.destinationWarehouseId || warehouses[0]?.id || ''
                }));
                setPrModalOpen(true);
              }}
            >
              New Requisition
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_ORDER_CREATE]}>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setPoForm((prev) => ({
                  ...prev,
                  supplierId: prev.supplierId || suppliers[0]?.id || '',
                  productId: prev.productId || products[0]?.id || '',
                  destinationWarehouseId: prev.destinationWarehouseId || warehouses[0]?.id || ''
                }));
                setPoModalOpen(true);
              }}
            >
              New Purchase Order
            </Button>
          </PermissionGate>
        </div>
      }
      filterBar={
        <FilterBar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Filter PO or Requisition number..."
          actions={
            <Button type="button" variant="secondary" onClick={loadWorkspaceData}>
              Refresh
            </Button>
          }
        />
      }
    >
      {errorBanner ? <ValidationSummary errors={[{ message: errorBanner }]} /> : null}

      <div className={poStyles.kpiGrid}>
        <MetricCard label="Purchase Orders" value={String(orders.length)} />
        <MetricCard label="Awaiting SoD Approval" value={String(awaitingApprovalCount)} />
        <MetricCard label="Posted Receipts (GRN)" value={String(receipts.length)} />
        <MetricCard label="Open Commitments" value={String(openCommitmentCount)} />
        <MetricCard label="AP Handoff Contracts" value={String(apHandoffs.length)} />
      </div>

      <div className={poStyles.tabBar} role="tablist" aria-label="Purchasing Workspace Tabs">
        {[
          { key: 'orders', label: `Purchase Orders (${orders.length})` },
          { key: 'requisitions', label: `Requisitions (${requisitions.length})` },
          { key: 'receipts', label: `Goods Receipts (${receipts.length})` },
          { key: 'returns', label: `Returns (${returnsList.length})` },
          { key: 'handoffs', label: `Commitments & AP Handoffs (${apHandoffs.length})` }
        ].map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            className={`${poStyles.tabBtn} ${activeTab === tab.key ? poStyles.tabBtnActive : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'orders' ? (
        <div className={poStyles.panelCard}>
          <h2 className={poStyles.panelTitle}>Purchase Orders</h2>
          {orders.length === 0 && !loading ? (
            <EmptyState
              eyebrow="No Purchase Orders"
              title="No supplier orders yet"
              description="Create a Purchase Order directly or convert an approved Purchase Requisition."
            />
          ) : (
            <DataTable
              rows={orders}
              loading={loading}
              columns={[
                { key: 'poNumber', header: 'PO #' },
                { key: 'supplierName', header: 'Supplier' },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge label={r.status} variant={statusVariant(r.status)} />
                },
                {
                  key: 'totalAmount',
                  header: 'Total',
                  render: (r) => `${r.currencyCode} ${r.totalAmount}`
                },
                { key: 'expectedDeliveryDate', header: 'Expected Delivery' },
                {
                  key: 'actions',
                  header: 'Actions',
                  render: (r) => (
                    <div className={poStyles.actionRow}>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => handleOpenPoDetail(r)}
                      >
                        Inspect / Receive
                      </Button>
                      {r.status === 'PENDING_APPROVAL' ? (
                        <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_ORDER_APPROVE]}>
                          <Button
                            type="button"
                            variant="primary"
                            disabled={submitting}
                            onClick={() => handleDecidePo(r, 'APPROVE')}
                          >
                            Approve
                          </Button>
                        </PermissionGate>
                      ) : null}
                    </div>
                  )
                }
              ]}
            />
          )}
        </div>
      ) : null}

      {activeTab === 'requisitions' ? (
        <div className={poStyles.panelCard}>
          <h2 className={poStyles.panelTitle}>Purchase Requisitions</h2>
          <DataTable
            rows={requisitions}
            loading={loading}
            columns={[
              { key: 'requisitionNumber', header: 'PR #' },
              { key: 'title', header: 'Title' },
              { key: 'priority', header: 'Priority' },
              {
                key: 'status',
                header: 'Status',
                render: (r) => <StatusBadge label={r.status} variant={statusVariant(r.status)} />
              },
              { key: 'estimatedTotal', header: 'Est. Total' },
              {
                key: 'actions',
                header: 'Actions',
                render: (r) => (
                  <div className={poStyles.actionRow}>
                    {r.status === 'PENDING_APPROVAL' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_REQUISITION_APPROVE]}>
                        <Button
                          type="button"
                          variant="primary"
                          disabled={submitting}
                          onClick={() => handleDecideRequisition(r, 'APPROVE')}
                        >
                          Approve
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'receipts' ? (
        <div className={poStyles.panelCard}>
          <h2 className={poStyles.panelTitle}>Goods Receipts (Authoritative Ledger Integrated)</h2>
          <DataTable
            rows={receipts}
            loading={loading}
            columns={[
              { key: 'receiptNumber', header: 'GRN #' },
              { key: 'poNumber', header: 'PO #' },
              { key: 'supplierName', header: 'Supplier' },
              { key: 'receiptDate', header: 'Receipt Date' },
              {
                key: 'hasDiscrepancy',
                header: 'Discrepancy',
                render: (r) => (
                  <StatusBadge
                    label={r.hasDiscrepancy ? 'DISCREPANCY' : 'CLEAN'}
                    variant={r.hasDiscrepancy ? 'warning' : 'success'}
                  />
                )
              },
              { key: 'totalAcceptedAmount', header: 'Accepted Accrual' }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'returns' ? (
        <div className={poStyles.panelCard}>
          <h2 className={poStyles.panelTitle}>Purchase Returns</h2>
          <DataTable
            rows={returnsList}
            loading={loading}
            columns={[
              { key: 'returnNumber', header: 'PRT #' },
              { key: 'poNumber', header: 'PO #' },
              { key: 'supplierName', header: 'Supplier' },
              {
                key: 'status',
                header: 'Status',
                render: (r) => <StatusBadge label={r.status} variant={statusVariant(r.status)} />
              },
              { key: 'totalReturnAmount', header: 'Return Amount' },
              {
                key: 'actions',
                header: 'Actions',
                render: (r) => (
                  <div className={poStyles.actionRow}>
                    {r.status === 'PENDING_APPROVAL' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_RETURN_APPROVE]}>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={submitting}
                          onClick={() => handleDecideOrPostReturn(r, 'APPROVE')}
                        >
                          Approve
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {r.status === 'APPROVED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_RETURN_APPROVE]}>
                        <Button
                          type="button"
                          variant="primary"
                          disabled={submitting}
                          onClick={() => handleDecideOrPostReturn(r, 'POST')}
                        >
                          Post Issue & Debit Note
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
          />
        </div>
      ) : null}

      {activeTab === 'handoffs' ? (
        <div className={poStyles.splitGrid}>
          <div className={poStyles.panelCard}>
            <h2 className={poStyles.panelTitle}>PO Encumbrance Commitments</h2>
            <DataTable
              rows={commitments}
              loading={loading}
              columns={[
                { key: 'poNumber', header: 'PO #' },
                { key: 'committedAmount', header: 'Committed' },
                { key: 'liquidatedAmount', header: 'Liquidated' },
                { key: 'remainingAmount', header: 'Remaining' },
                {
                  key: 'status',
                  header: 'Status',
                  render: (r) => <StatusBadge label={r.status} variant={statusVariant(r.status)} />
                }
              ]}
            />
          </div>
          <div className={poStyles.panelCard}>
            <h2 className={poStyles.panelTitle}>AP 3-Way Match Handoffs</h2>
            <DataTable
              rows={apHandoffs}
              loading={loading}
              columns={[
                { key: 'handoffNumber', header: 'Handoff #' },
                { key: 'handoffType', header: 'Type' },
                { key: 'poNumber', header: 'PO #' },
                {
                  key: 'grossAmount',
                  header: 'Gross Amount',
                  render: (r) => `${r.currencyCode} ${r.grossAmount}`
                },
                {
                  key: 'status',
                  header: 'AP Status',
                  render: (r) => <StatusBadge label={r.status} variant={statusVariant(r.status)} />
                }
              ]}
            />
          </div>
        </div>
      ) : null}

      {/* Create Requisition Modal */}
      <Modal
        open={prModalOpen}
        onClose={() => setPrModalOpen(false)}
        title="New Purchase Requisition"
      >
        <form className={styles.formStack} onSubmit={handleCreateRequisition}>
          <FormField label="Title" required>
            <TextInput
              value={prForm.title}
              onChange={(e) => setPrForm({ ...prForm, title: e.target.value })}
              required
            />
          </FormField>
          <div className={poStyles.formGrid}>
            <FormField label="Product" required>
              <SelectInput
                value={prForm.productId}
                options={productOptions}
                onChange={(e) => setPrForm({ ...prForm, productId: e.target.value })}
              />
            </FormField>
            <FormField label="Quantity" required>
              <TextInput
                value={prForm.requestedQty}
                onChange={(e) => setPrForm({ ...prForm, requestedQty: e.target.value })}
              />
            </FormField>
            <FormField label="Est. Unit Price">
              <TextInput
                value={prForm.estimatedUnitPrice}
                onChange={(e) => setPrForm({ ...prForm, estimatedUnitPrice: e.target.value })}
              />
            </FormField>
            <FormField label="Destination Warehouse">
              <SelectInput
                value={prForm.destinationWarehouseId}
                options={warehouseOptions}
                onChange={(e) => setPrForm({ ...prForm, destinationWarehouseId: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="Justification">
            <TextArea
              value={prForm.justification}
              onChange={(e) => setPrForm({ ...prForm, justification: e.target.value })}
            />
          </FormField>
          <div className={poStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Create Requisition
            </Button>
          </div>
        </form>
      </Modal>

      {/* Create Purchase Order Modal */}
      <Modal open={poModalOpen} onClose={() => setPoModalOpen(false)} title="Create Purchase Order">
        <form className={styles.formStack} onSubmit={handleCreatePo}>
          <div className={poStyles.formGrid}>
            <FormField label="Supplier" required>
              <SelectInput
                value={poForm.supplierId}
                options={supplierOptions}
                onChange={(e) => setPoForm({ ...poForm, supplierId: e.target.value })}
              />
            </FormField>
            <FormField label="Destination Warehouse" required>
              <SelectInput
                value={poForm.destinationWarehouseId}
                options={warehouseOptions}
                onChange={(e) => setPoForm({ ...poForm, destinationWarehouseId: e.target.value })}
              />
            </FormField>
            <FormField label="Product" required>
              <SelectInput
                value={poForm.productId}
                options={productOptions}
                onChange={(e) => setPoForm({ ...poForm, productId: e.target.value })}
              />
            </FormField>
            <FormField label="Ordered Qty" required>
              <TextInput
                value={poForm.orderedQty}
                onChange={(e) => setPoForm({ ...poForm, orderedQty: e.target.value })}
              />
            </FormField>
            <FormField label="Unit Price" required>
              <TextInput
                value={poForm.unitPrice}
                onChange={(e) => setPoForm({ ...poForm, unitPrice: e.target.value })}
              />
            </FormField>
            <FormField label="Over-Delivery Tolerance %">
              <TextInput
                value={poForm.overDeliveryTolerancePct}
                onChange={(e) => setPoForm({ ...poForm, overDeliveryTolerancePct: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="Supplier Commercial Notes">
            <TextArea
              value={poForm.supplierTermsNotes}
              onChange={(e) => setPoForm({ ...poForm, supplierTermsNotes: e.target.value })}
            />
          </FormField>
          <div className={poStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Create & Submit PO
            </Button>
          </div>
        </form>
      </Modal>

      {/* PO Detail + Receive / Return Modal */}
      <Modal
        open={detailModalOpen && Boolean(poDetail)}
        onClose={() => setDetailModalOpen(false)}
        title={poDetail ? `PO ${poDetail.poNumber} · ${poDetail.supplierName}` : 'Purchase Order'}
      >
        {poDetail ? (
          <div className={styles.formStack}>
            <div className={poStyles.hintBanner}>
              Status: <strong>{poDetail.status}</strong> · Currency:{' '}
              <strong>{poDetail.currencyCode}</strong> · Total:{' '}
              <strong>{poDetail.totalAmount}</strong> · Approval Revision:{' '}
              <strong>v{poDetail.approvalRevision}</strong>
            </div>
            <div className={poStyles.actionRow}>
              {['APPROVED', 'PARTIALLY_RECEIVED'].includes(poDetail.status) ? (
                <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_RECEIPT_POST]}>
                  <Button type="button" variant="primary" onClick={() => setGrnModalOpen(true)}>
                    Receive Stock (GRN)
                  </Button>
                </PermissionGate>
              ) : null}
              {['PARTIALLY_RECEIVED', 'RECEIVED'].includes(poDetail.status) ? (
                <PermissionGate anyPermissions={[PERMISSIONS.PURCHASE_RETURN_CREATE]}>
                  <Button type="button" variant="secondary" onClick={() => setRetModalOpen(true)}>
                    Create Return
                  </Button>
                </PermissionGate>
              ) : null}
            </div>
            <DataTable
              rows={poDetail.lines || []}
              columns={[
                { key: 'productSku', header: 'SKU' },
                { key: 'orderedQty', header: 'Ordered' },
                { key: 'acceptedQty', header: 'Accepted' },
                { key: 'rejectedQty', header: 'Rejected' },
                { key: 'remainingReceivableQty', header: 'Remaining' },
                { key: 'lineTotal', header: 'Line Total' }
              ]}
            />
            {Array.isArray(poDetail.history) && poDetail.history.length > 0 ? (
              <div>
                <h3 className={poStyles.panelTitle}>Document Audit History</h3>
                <ul className={poStyles.timelineList}>
                  {poDetail.history.map((ev) => (
                    <li key={ev.id} className={poStyles.timelineItem}>
                      <strong>{ev.eventType}</strong> — {ev.summary}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Post Goods Receipt Modal */}
      <Modal
        open={grnModalOpen && Boolean(poDetail)}
        onClose={() => setGrnModalOpen(false)}
        title="Post Goods Receipt (Single Inventory Ledger Path)"
      >
        <form className={styles.formStack} onSubmit={handlePostGoodsReceipt}>
          <div className={poStyles.formGrid}>
            <FormField label="Received Qty" required>
              <TextInput
                value={grnForm.receivedQty}
                onChange={(e) => setGrnForm({ ...grnForm, receivedQty: e.target.value })}
              />
            </FormField>
            <FormField label="Accepted Qty" required>
              <TextInput
                value={grnForm.acceptedQty}
                onChange={(e) => setGrnForm({ ...grnForm, acceptedQty: e.target.value })}
              />
            </FormField>
            <FormField label="Rejected Qty">
              <TextInput
                value={grnForm.rejectedQty}
                onChange={(e) => setGrnForm({ ...grnForm, rejectedQty: e.target.value })}
              />
            </FormField>
            <FormField label="Discrepancy Type">
              <SelectInput
                value={grnForm.discrepancyType}
                options={[
                  { value: 'NONE', label: 'None (Clean Delivery)' },
                  { value: 'SHORT_DELIVERY', label: 'Short Delivery' },
                  { value: 'OVER_DELIVERY', label: 'Over Delivery' },
                  { value: 'DAMAGED', label: 'Damaged in Transit' },
                  { value: 'QUALITY_HOLD', label: 'Quality Hold' }
                ]}
                onChange={(e) => setGrnForm({ ...grnForm, discrepancyType: e.target.value })}
              />
            </FormField>
            <FormField label="Delivery Note">
              <TextInput
                value={grnForm.supplierDeliveryNote}
                onChange={(e) => setGrnForm({ ...grnForm, supplierDeliveryNote: e.target.value })}
              />
            </FormField>
            <FormField label="Batch / Lot Number">
              <TextInput
                value={grnForm.batchNumber}
                onChange={(e) => setGrnForm({ ...grnForm, batchNumber: e.target.value })}
              />
            </FormField>
          </div>
          <div className={poStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Post Goods Receipt & AP Accrual
            </Button>
          </div>
        </form>
      </Modal>

      {/* Create Return Modal */}
      <Modal
        open={retModalOpen}
        onClose={() => setRetModalOpen(false)}
        title="Create Purchase Return"
      >
        <form className={styles.formStack} onSubmit={handleCreateReturn}>
          <FormField label="Return Qty" required>
            <TextInput
              value={retForm.returnQty}
              onChange={(e) => setRetForm({ ...retForm, returnQty: e.target.value })}
            />
          </FormField>
          <FormField label="Return Reason" required>
            <TextArea
              value={retForm.returnReason}
              onChange={(e) => setRetForm({ ...retForm, returnReason: e.target.value })}
            />
          </FormField>
          <div className={poStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Create Purchase Return
            </Button>
          </div>
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function PurchasingPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Purchasing & Procurement"
      anyPermissions={[PERMISSIONS.PURCHASE_ORDER_VIEW, PERMISSIONS.PURCHASE_REQUISITION_VIEW]}
    >
      <PurchasingWorkspaceBody />
    </RouteAccessGuard>
  );
}
