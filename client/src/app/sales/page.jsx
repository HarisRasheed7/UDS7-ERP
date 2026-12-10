'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FilterBar,
  MetricCard,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  StatusBadge,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { masterDataService, salesService, warehouseService } from '../../services';
import styles from '../workspace.module.css';
import salesStyles from './sales.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'CONFIRMED':
    case 'FULFILLED':
    case 'ACCEPTED':
    case 'CONVERTED':
    case 'DELIVERED':
    case 'POSTED':
    case 'INVOICED':
    case 'POSTED_TO_AR':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'PARTIALLY_FULFILLED':
    case 'PARTIALLY_RETURNED':
    case 'SENT':
    case 'DISPATCHED':
    case 'READY_TO_INVOICE':
      return 'warning';
    case 'REJECTED':
    case 'CANCELLED':
    case 'EXPIRED':
    case 'RETURNED':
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

function SalesWorkspaceBody() {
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

  const [quotations, setQuotations] = useState([]);
  const [orders, setOrders] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [returnsList, setReturnsList] = useState([]);
  const [handoffs, setHandoffs] = useState([]);

  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);

  const [orderDetail, setOrderDetail] = useState(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);

  const loadWorkspaceData = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [qtRes, soRes, delRes, retRes, handoffRes, custRes, prodRes, whRes] = await Promise.all([
        salesService
          .listQuotations(tenantContext, { limit: 50, search: searchQuery || undefined })
          .catch(() => ({ items: [] })),
        salesService
          .listSalesOrders(tenantContext, { limit: 50, search: searchQuery || undefined })
          .catch(() => ({ items: [] })),
        salesService
          .listDeliveries(tenantContext, { limit: 50, search: searchQuery || undefined })
          .catch(() => ({ items: [] })),
        salesService
          .listSalesReturns(tenantContext, { limit: 50, search: searchQuery || undefined })
          .catch(() => ({ items: [] })),
        salesService
          .listInvoicingHandoffs(tenantContext, { limit: 50, search: searchQuery || undefined })
          .catch(() => ({ items: [] })),
        masterDataService.listCustomers(tenantContext, { pageSize: 100 }).catch(() => ({ customers: [] })),
        masterDataService.listProducts(tenantContext, { pageSize: 100 }).catch(() => ({ products: [] })),
        warehouseService.listWarehouses(tenantContext, { pageSize: 50 }).catch(() => ({ items: [] }))
      ]);

      setQuotations(unwrapItems(qtRes));
      setOrders(unwrapItems(soRes));
      setDeliveries(unwrapItems(delRes));
      setReturnsList(unwrapItems(retRes));
      setHandoffs(unwrapItems(handoffRes));
      setCustomers(unwrapItems(custRes, 'customers'));
      setProducts(unwrapItems(prodRes, 'products'));
      setWarehouses(unwrapItems(whRes));
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load sales workspace data.');
    } finally {
      setLoading(false);
    }
  }, [tenantContext, searchQuery]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const handleOpenOrderDetail = async (orderRow) => {
    if (!tenantContext) return;
    setErrorBanner(null);
    try {
      const detail = await salesService.getSalesOrderDetail(tenantContext, orderRow.id);
      setOrderDetail(detail);
      setDetailModalOpen(true);
    } catch (err) {
      setErrorBanner(err.message || 'Failed to load sales order details.');
    }
  };

  const handleTransitionQuotation = async (quotation, nextStatus) => {
    if (!tenantContext) return;
    setSubmitting(true);
    try {
      await salesService.updateQuotationStatus(tenantContext, quotation.id, {
        status: nextStatus,
        expectedVersion: quotation.version
      });
      notify.success(`Quotation ${quotation.quotationNumber} marked ${nextStatus}.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to update quotation status.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConvertQuotation = async (quotation) => {
    if (!tenantContext) return;
    setSubmitting(true);
    try {
      const createdOrder = await salesService.convertQuotationToOrder(tenantContext, quotation.id, {
        expectedVersion: quotation.version,
        autoConfirm: false
      });
      notify.success(`Converted ${quotation.quotationNumber} to order ${createdOrder.orderNumber}.`);
      setActiveTab('orders');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to convert quotation to order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmOrder = async (order) => {
    if (!tenantContext) return;
    setSubmitting(true);
    try {
      await salesService.confirmSalesOrder(tenantContext, order.id, {
        expectedVersion: order.version
      });
      notify.success(`Order ${order.orderNumber} confirmed with stock reservations.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to confirm sales order.');
    } finally {
      setSubmitting(false);
    }
  };

  const kpis = useMemo(() => {
    const openOrders = orders.filter((o) =>
      ['CONFIRMED', 'PARTIALLY_FULFILLED', 'PENDING_APPROVAL'].includes(o.status)
    ).length;
    const readyHandoffs = handoffs.filter((h) => h.status === 'READY_TO_INVOICE').length;
    const pendingReturns = returnsList.filter((r) => r.status === 'PENDING_APPROVAL').length;
    return {
      totalOrders: orders.length,
      openOrders,
      totalQuotations: quotations.length,
      readyHandoffs,
      pendingReturns
    };
  }, [orders, quotations, handoffs, returnsList]);

  const quotationColumns = [
    { key: 'quotationNumber', header: 'Quotation #', render: (row) => <strong>{row.quotationNumber}</strong> },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    { key: 'quoteDate', header: 'Quote Date', render: (row) => String(row.quoteDate || '').slice(0, 10) },
    { key: 'totalAmount', header: 'Total', render: (row) => `${row.totalAmount} ${row.currencyCode}` },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusBadge status={row.status} variant={statusVariant(row.status)} />
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <div className={salesStyles.actionRow}>
          {row.status === 'DRAFT' ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_QUOTATION_MANAGE]}>
              <Button
                size="sm"
                variant="secondary"
                disabled={submitting}
                onClick={() => handleTransitionQuotation(row, 'SENT')}
              >
                Mark Sent
              </Button>
            </PermissionGate>
          ) : null}
          {['SENT', 'ACCEPTED'].includes(row.status) ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_QUOTATION_CONVERT]}>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => handleConvertQuotation(row)}
              >
                Convert to Order
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  const orderColumns = [
    { key: 'orderNumber', header: 'Order #', render: (row) => <strong>{row.orderNumber}</strong> },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    { key: 'orderDate', header: 'Order Date', render: (row) => String(row.orderDate || '').slice(0, 10) },
    {
      key: 'totalAmount',
      header: 'Total',
      render: (row) => `${row.totalAmount} ${row.currencyCode}`
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusBadge status={row.status} variant={statusVariant(row.status)} />
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <div className={salesStyles.actionRow}>
          <Button size="sm" variant="secondary" onClick={() => handleOpenOrderDetail(row)}>
            Inspect
          </Button>
          {row.status === 'DRAFT' ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_ORDER_CONFIRM]}>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => handleConfirmOrder(row)}
              >
                Confirm & Reserve
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Sales Order & Fulfillment Management"
      subtitle="Manage quotations, sales orders, discount approvals, inventory reservations, partial/full deliveries, sales returns, and AR invoicing handoffs."
      actions={
        <div className={salesStyles.actionRow}>
          <Button variant="secondary" onClick={loadWorkspaceData} disabled={loading}>
            Refresh
          </Button>
        </div>
      }
      metrics={
        <div className={salesStyles.kpiGrid}>
          <MetricCard label="Sales Orders" value={String(kpis.totalOrders)} hint={`${kpis.openOrders} active/open`} />
          <MetricCard label="Quotations" value={String(kpis.totalQuotations)} hint="Customer quotes & conversions" />
          <MetricCard label="AR Handoffs Ready" value={String(kpis.readyHandoffs)} hint="Invoice & credit memo contracts" />
          <MetricCard label="Returns Pending Approval" value={String(kpis.pendingReturns)} hint="Maker-checker SoD review" />
        </div>
      }
      filters={
        <FilterBar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search by QT / SO / DN / SR number or customer..."
        />
      }
    >
      {errorBanner ? <ValidationSummary errors={[errorBanner]} /> : null}

      <div className={salesStyles.hintBanner}>
        Catalog ready: {customers.length} customers, {products.length} products, and{' '}
        {warehouses.length} warehouses loaded for order & fulfillment routing.
      </div>

      <div className={salesStyles.tabBar} role="tablist" aria-label="Sales sections">
        {[
          { id: 'orders', label: `Sales Orders (${orders.length})` },
          { id: 'quotations', label: `Quotations (${quotations.length})` },
          { id: 'deliveries', label: `Deliveries (${deliveries.length})` },
          { id: 'returns', label: `Sales Returns (${returnsList.length})` },
          { id: 'handoffs', label: `AR Handoffs (${handoffs.length})` }
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`${salesStyles.tabBtn} ${activeTab === tab.id ? salesStyles.tabBtnActive : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className={styles.sectionCard}>
        {activeTab === 'orders' ? (
          orders.length === 0 ? (
            <EmptyState
              title="No sales orders yet"
              description="Convert an accepted quotation or create a draft sales order cleanly."
            />
          ) : (
            <DataTable columns={orderColumns} rows={orders} rowKey={(r) => r.id} loading={loading} />
          )
        ) : null}

        {activeTab === 'quotations' ? (
          quotations.length === 0 ? (
            <EmptyState
              title="No sales quotations yet"
              description="Draft a quotation with customer pricing and convert it cleanly to an order."
            />
          ) : (
            <DataTable columns={quotationColumns} rows={quotations} rowKey={(r) => r.id} loading={loading} />
          )
        ) : null}
      </div>

      <Modal
        open={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        title={orderDetail ? `Sales Order ${orderDetail.orderNumber}` : 'Order Details'}
      >
        {orderDetail ? (
          <div className={salesStyles.panelCard}>
            <div className={salesStyles.actionRow}>
              <StatusBadge status={orderDetail.status} variant={statusVariant(orderDetail.status)} />
              <span>
                Customer: <strong>{orderDetail.customerName}</strong>
              </span>
              <span>
                Total: <strong>{orderDetail.totalAmount} {orderDetail.currencyCode}</strong>
              </span>
            </div>
            <h4 className={salesStyles.panelTitle}>Order Lines</h4>
            <ul className={salesStyles.timelineList}>
              {(orderDetail.lines || []).map((line) => (
                <li key={line.id} className={salesStyles.timelineItem}>
                  Line {line.lineNumber}: <strong>{line.productSku || line.productId}</strong> — Ordered{' '}
                  {line.orderedQty}, Reserved {line.reservedQty}, Delivered {line.deliveredQty}, Cancelled{' '}
                  {line.cancelledQty} ({line.lineTotal})
                </li>
              ))}
            </ul>
            <h4 className={salesStyles.panelTitle}>Immutable Event History</h4>
            <ul className={salesStyles.timelineList}>
              {(orderDetail.history || []).map((ev) => (
                <li key={ev.id} className={salesStyles.timelineItem}>
                  #{ev.sequenceNo} [{ev.eventType}] {ev.summary}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function SalesPage() {
  return (
    <RouteAccessGuard routePath="/sales">
      <SalesWorkspaceBody />
    </RouteAccessGuard>
  );
}
