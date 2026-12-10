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
  TextInput,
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

  const [qtModalOpen, setQtModalOpen] = useState(false);
  const [qtForm, setQtForm] = useState({
    customerId: '',
    warehouseId: '',
    productId: '',
    quantity: '5',
    unitPrice: '',
    discountPct: '0',
    notes: ''
  });

  const [soModalOpen, setSoModalOpen] = useState(false);
  const [soForm, setSoForm] = useState({
    customerId: '',
    warehouseId: '',
    productId: '',
    quantity: '5',
    unitPrice: '',
    discountPct: '0',
    notes: ''
  });

  const [delModalOpen, setDelModalOpen] = useState(false);
  const [delForm, setDelForm] = useState({
    salesOrderId: '',
    salesOrderLineId: '',
    deliveredQty: '1',
    carrierName: '',
    trackingReference: ''
  });

  const [retModalOpen, setRetModalOpen] = useState(false);
  const [retForm, setRetForm] = useState({
    salesOrderId: '',
    salesOrderLineId: '',
    returnQty: '1',
    returnReason: 'Customer return / damaged in transit',
    restockInventory: true
  });

  const [selectedHistoryCustomerId, setSelectedHistoryCustomerId] = useState('');
  const [customerHistory, setCustomerHistory] = useState(null);

  const findProductUom = (productId) => {
    const p = products.find((item) => item.id === productId);
    return p?.defaultUomId || p?.default_uom_id || '';
  };

  const findWarehouseLocation = (warehouseId) => {
    const wh = warehouses.find((item) => item.id === warehouseId);
    return wh?.locationId || wh?.location_id || '';
  };

  const loadWorkspaceData = useCallback(async () => {
    if (!tenantContext) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [qtRes, soRes, delRes, retRes, handoffRes, custRes, prodRes, whRes] = await Promise.all(
        [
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
          masterDataService
            .listCustomers(tenantContext, { pageSize: 100 })
            .catch(() => ({ customers: [] })),
          masterDataService
            .listProducts(tenantContext, { pageSize: 100 })
            .catch(() => ({ products: [] })),
          warehouseService
            .listWarehouses(tenantContext, { pageSize: 50 })
            .catch(() => ({ items: [] }))
        ]
      );

      setQuotations(unwrapItems(qtRes));
      setOrders(unwrapItems(soRes));
      setDeliveries(unwrapItems(delRes));
      setReturnsList(unwrapItems(retRes));
      setHandoffs(unwrapItems(handoffRes));
      setCustomers(unwrapItems(custRes, 'customers'));
      setProducts(unwrapItems(prodRes, 'products'));
      setWarehouses(unwrapItems(whRes));

      const nextCustomers = unwrapItems(custRes, 'customers');
      const nextProducts = unwrapItems(prodRes, 'products');
      const nextWarehouses = unwrapItems(whRes);

      if (nextCustomers.length > 0) {
        setQtForm((p) => (p.customerId ? p : { ...p, customerId: nextCustomers[0].id }));
        setSoForm((p) => (p.customerId ? p : { ...p, customerId: nextCustomers[0].id }));
        setSelectedHistoryCustomerId((prev) => prev || nextCustomers[0].id);
      }
      if (nextProducts.length > 0) {
        setQtForm((p) => (p.productId ? p : { ...p, productId: nextProducts[0].id }));
        setSoForm((p) => (p.productId ? p : { ...p, productId: nextProducts[0].id }));
      }
      if (nextWarehouses.length > 0) {
        setQtForm((p) => (p.warehouseId ? p : { ...p, warehouseId: nextWarehouses[0].id }));
        setSoForm((p) => (p.warehouseId ? p : { ...p, warehouseId: nextWarehouses[0].id }));
      }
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
      if (detail?.lines?.length > 0) {
        const openLine =
          detail.lines.find((l) => Number(l.remainingDeliverableQty) > 0) || detail.lines[0];
        setDelForm((p) => ({
          ...p,
          salesOrderId: detail.id,
          salesOrderLineId: openLine.id,
          deliveredQty: openLine.remainingDeliverableQty || '1'
        }));
        setRetForm((p) => ({
          ...p,
          salesOrderId: detail.id,
          salesOrderLineId: detail.lines[0].id
        }));
      }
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
      notify.success(
        `Converted ${quotation.quotationNumber} to order ${createdOrder.orderNumber}.`
      );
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

  const handleCreateQuotation = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const locationId = findWarehouseLocation(qtForm.warehouseId);
      const uomId = findProductUom(qtForm.productId);
      const created = await salesService.createQuotation(tenantContext, {
        customerId: qtForm.customerId,
        sourceWarehouseId: qtForm.warehouseId || null,
        sourceLocationId: locationId,
        notes: qtForm.notes || null,
        lines: [
          {
            productId: qtForm.productId,
            uomId,
            quantity: qtForm.quantity,
            ...(qtForm.unitPrice ? { unitPrice: qtForm.unitPrice } : {}),
            discountPct: qtForm.discountPct || '0'
          }
        ]
      });
      notify.success(`Created quotation ${created.quotationNumber}.`);
      setQtModalOpen(false);
      setActiveTab('quotations');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create sales quotation.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateSalesOrder = async (e) => {
    e.preventDefault();
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const locationId = findWarehouseLocation(soForm.warehouseId);
      const uomId = findProductUom(soForm.productId);
      const created = await salesService.createSalesOrder(tenantContext, {
        customerId: soForm.customerId,
        sourceWarehouseId: soForm.warehouseId || null,
        sourceLocationId: locationId,
        notes: soForm.notes || null,
        lines: [
          {
            productId: soForm.productId,
            uomId,
            quantity: soForm.quantity,
            ...(soForm.unitPrice ? { unitPrice: soForm.unitPrice } : {}),
            discountPct: soForm.discountPct || '0'
          }
        ]
      });
      notify.success(`Created sales order ${created.orderNumber} (${created.status}).`);
      setSoModalOpen(false);
      setActiveTab('orders');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create sales order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecideOrderDiscount = async (order, decision) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await salesService.decideSalesOrderDiscount(tenantContext, order.id, {
        decision,
        reason:
          decision === 'APPROVE' ? 'Approved discount in sales workspace' : 'Discount rejected',
        expectedVersion: order.version
      });
      notify.success(`Order ${order.orderNumber} discount ${decision.toLowerCase()}ed.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to process discount approval decision.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelOrder = async (order) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await salesService.cancelSalesOrder(tenantContext, order.id, {
        reason: 'Cancelled from sales workspace',
        expectedVersion: order.version
      });
      notify.success(`Order ${order.orderNumber} cancelled and reservations released.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to cancel sales order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDeliveryForOrder = async (order) => {
    if (!tenantContext) return;
    try {
      const detail = await salesService.getSalesOrderDetail(tenantContext, order.id);
      setOrderDetail(detail);
      const openLine =
        (detail.lines || []).find((l) => Number(l.remainingDeliverableQty) > 0) ||
        detail.lines?.[0];
      if (!openLine) return;
      setDelForm({
        salesOrderId: detail.id,
        salesOrderLineId: openLine.id,
        deliveredQty: openLine.remainingDeliverableQty || '1',
        carrierName: '',
        trackingReference: ''
      });
      setDelModalOpen(true);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to prepare delivery form.');
    }
  };

  const handlePostDelivery = async (e) => {
    e.preventDefault();
    if (!tenantContext || !delForm.salesOrderId) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const created = await salesService.createDelivery(tenantContext, delForm.salesOrderId, {
        carrierName: delForm.carrierName || null,
        trackingReference: delForm.trackingReference || null,
        lines: [
          {
            salesOrderLineId: delForm.salesOrderLineId,
            deliveredQty: delForm.deliveredQty
          }
        ]
      });
      notify.success(`Posted delivery ${created.deliveryNumber}.`);
      setDelModalOpen(false);
      setActiveTab('deliveries');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to post delivery.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateReturn = async (e) => {
    e.preventDefault();
    if (!tenantContext || !retForm.salesOrderId) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      const created = await salesService.createSalesReturn(tenantContext, {
        salesOrderId: retForm.salesOrderId,
        returnReason: retForm.returnReason,
        restockInventory: Boolean(retForm.restockInventory),
        lines: [
          {
            salesOrderLineId: retForm.salesOrderLineId,
            returnQty: retForm.returnQty
          }
        ]
      });
      notify.success(`Created sales return ${created.returnNumber} awaiting SoD approval.`);
      setRetModalOpen(false);
      setDetailModalOpen(false);
      setActiveTab('returns');
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to create sales return.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDecideReturn = async (retRow, decision) => {
    if (!tenantContext) return;
    setSubmitting(true);
    setErrorBanner(null);
    try {
      await salesService.decideSalesReturn(tenantContext, retRow.id, {
        decision,
        reason: decision === 'APPROVE' ? 'Approved return and posted credit handoff' : 'Rejected',
        expectedVersion: retRow.version
      });
      notify.success(`Sales return ${retRow.returnNumber} ${decision.toLowerCase()}ed.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Failed to decide sales return.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkHandoffInvoiced = async (handoffRow) => {
    if (!tenantContext) return;
    setSubmitting(true);
    try {
      await salesService.updateInvoicingHandoffStatus(tenantContext, handoffRow.id, {
        status: 'INVOICED',
        arInvoiceReference: `INV-${handoffRow.handoffNumber}`
      });
      notify.success(`Handoff ${handoffRow.handoffNumber} marked INVOICED.`);
      await loadWorkspaceData();
    } catch (err) {
      setErrorBanner(err.message || 'Unable to update invoicing handoff.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoadCustomerHistory = async (custId) => {
    if (!tenantContext || !custId) return;
    setSelectedHistoryCustomerId(custId);
    try {
      const history = await salesService.getCustomerSalesHistory(tenantContext, custId);
      setCustomerHistory(history);
    } catch (err) {
      setErrorBanner(err.message || 'Unable to load customer sales history.');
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
    {
      key: 'quotationNumber',
      header: 'Quotation #',
      render: (row) => <strong>{row.quotationNumber}</strong>
    },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    {
      key: 'quoteDate',
      header: 'Quote Date',
      render: (row) => String(row.quoteDate || '').slice(0, 10)
    },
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
    {
      key: 'orderDate',
      header: 'Order Date',
      render: (row) => String(row.orderDate || '').slice(0, 10)
    },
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
          {row.status === 'PENDING_APPROVAL' ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_DISCOUNT_APPROVE]}>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => handleDecideOrderDiscount(row, 'APPROVE')}
              >
                Approve Discount
              </Button>
            </PermissionGate>
          ) : null}
          {['CONFIRMED', 'PARTIALLY_FULFILLED'].includes(row.status) ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_FULFILLMENT_EXECUTE]}>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => handleOpenDeliveryForOrder(row)}
              >
                Post Delivery
              </Button>
            </PermissionGate>
          ) : null}
          {['DRAFT', 'PENDING_APPROVAL', 'CONFIRMED', 'PARTIALLY_FULFILLED'].includes(
            row.status
          ) ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_ORDER_CANCEL]}>
              <Button
                size="sm"
                variant="danger"
                disabled={submitting}
                onClick={() => handleCancelOrder(row)}
              >
                Cancel
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  const deliveryColumns = [
    {
      key: 'deliveryNumber',
      header: 'Delivery #',
      render: (row) => <strong>{row.deliveryNumber}</strong>
    },
    { key: 'orderNumber', header: 'Order #', render: (row) => row.orderNumber || '-' },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    {
      key: 'deliveryDate',
      header: 'Date',
      render: (row) => String(row.deliveryDate || '').slice(0, 10)
    },
    {
      key: 'totalDeliveredAmount',
      header: 'Net Delivered',
      render: (row) => row.totalDeliveredAmount
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusBadge status={row.status} variant={statusVariant(row.status)} />
    }
  ];

  const returnColumns = [
    {
      key: 'returnNumber',
      header: 'Return #',
      render: (row) => <strong>{row.returnNumber}</strong>
    },
    { key: 'orderNumber', header: 'Order #', render: (row) => row.orderNumber || '-' },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    { key: 'totalRefundAmount', header: 'Refund Total', render: (row) => row.totalRefundAmount },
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
          {row.status === 'PENDING_APPROVAL' ? (
            <PermissionGate anyPermissions={[PERMISSIONS.SALES_RETURN_APPROVE]}>
              <Button
                size="sm"
                variant="primary"
                disabled={submitting}
                onClick={() => handleDecideReturn(row, 'APPROVE')}
              >
                Approve & Restock
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={submitting}
                onClick={() => handleDecideReturn(row, 'REJECT')}
              >
                Reject
              </Button>
            </PermissionGate>
          ) : null}
        </div>
      )
    }
  ];

  const handoffColumns = [
    {
      key: 'handoffNumber',
      header: 'Handoff #',
      render: (row) => <strong>{row.handoffNumber}</strong>
    },
    { key: 'handoffType', header: 'Type', render: (row) => row.handoffType },
    { key: 'orderNumber', header: 'Order #', render: (row) => row.orderNumber || '-' },
    { key: 'customerName', header: 'Customer', render: (row) => row.customerName || 'Customer' },
    {
      key: 'grossAmount',
      header: 'Gross Amount',
      render: (row) => `${row.grossAmount} ${row.currencyCode}`
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <StatusBadge status={row.status} variant={statusVariant(row.status)} />
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) =>
        row.status === 'READY_TO_INVOICE' ? (
          <PermissionGate anyPermissions={[PERMISSIONS.SALES_HANDOFF_MANAGE]}>
            <Button
              size="sm"
              variant="secondary"
              disabled={submitting}
              onClick={() => handleMarkHandoffInvoiced(row)}
            >
              Mark Invoiced
            </Button>
          </PermissionGate>
        ) : (
          <span>{row.arInvoiceReference || '-'}</span>
        )
    }
  ];

  return (
    <ListWorkspaceTemplate
      title="Sales Order & Fulfillment Management"
      subtitle="Manage quotations, sales orders, discount approvals, inventory reservations, partial/full deliveries, sales returns, and AR invoicing handoffs."
      actions={
        <div className={salesStyles.actionRow}>
          <PermissionGate anyPermissions={[PERMISSIONS.SALES_QUOTATION_MANAGE]}>
            <Button variant="secondary" onClick={() => setQtModalOpen(true)}>
              New Quotation
            </Button>
          </PermissionGate>
          <PermissionGate anyPermissions={[PERMISSIONS.SALES_ORDER_CREATE]}>
            <Button variant="primary" onClick={() => setSoModalOpen(true)}>
              New Sales Order
            </Button>
          </PermissionGate>
          <Button variant="secondary" onClick={loadWorkspaceData} disabled={loading}>
            Refresh
          </Button>
        </div>
      }
      metrics={
        <div className={salesStyles.kpiGrid}>
          <MetricCard
            label="Sales Orders"
            value={String(kpis.totalOrders)}
            hint={`${kpis.openOrders} active/open`}
          />
          <MetricCard
            label="Quotations"
            value={String(kpis.totalQuotations)}
            hint="Customer quotes & conversions"
          />
          <MetricCard
            label="AR Handoffs Ready"
            value={String(kpis.readyHandoffs)}
            hint="Invoice & credit memo contracts"
          />
          <MetricCard
            label="Returns Pending Approval"
            value={String(kpis.pendingReturns)}
            hint="Maker-checker SoD review"
          />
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
          { id: 'handoffs', label: `AR Handoffs (${handoffs.length})` },
          { id: 'history', label: 'Customer History' }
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
            <DataTable
              columns={orderColumns}
              rows={orders}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )
        ) : null}

        {activeTab === 'quotations' ? (
          quotations.length === 0 ? (
            <EmptyState
              title="No sales quotations yet"
              description="Draft a quotation with customer pricing and convert it cleanly to an order."
            />
          ) : (
            <DataTable
              columns={quotationColumns}
              rows={quotations}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )
        ) : null}

        {activeTab === 'deliveries' ? (
          deliveries.length === 0 ? (
            <EmptyState
              title="No deliveries posted yet"
              description="Post partial or full deliveries on confirmed sales orders."
            />
          ) : (
            <DataTable
              columns={deliveryColumns}
              rows={deliveries}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )
        ) : null}

        {activeTab === 'returns' ? (
          returnsList.length === 0 ? (
            <EmptyState
              title="No sales returns recorded"
              description="Inspect a fulfilled order to submit a bounded customer return."
            />
          ) : (
            <DataTable
              columns={returnColumns}
              rows={returnsList}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )
        ) : null}

        {activeTab === 'handoffs' ? (
          handoffs.length === 0 ? (
            <EmptyState
              title="No AR invoicing handoffs"
              description="Deliveries and approved returns automatically emit AR invoice/credit memo contracts."
            />
          ) : (
            <DataTable
              columns={handoffColumns}
              rows={handoffs}
              rowKey={(r) => r.id}
              loading={loading}
            />
          )
        ) : null}

        {activeTab === 'history' ? (
          <div className={salesStyles.panelCard}>
            <div className={salesStyles.actionRow}>
              <SelectInput
                value={selectedHistoryCustomerId}
                onChange={(e) => handleLoadCustomerHistory(e.target.value)}
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
              <Button
                variant="primary"
                onClick={() => handleLoadCustomerHistory(selectedHistoryCustomerId)}
              >
                Load Sales History
              </Button>
            </div>
            {customerHistory ? (
              <div className={salesStyles.kpiGrid}>
                <MetricCard
                  label="Total Orders"
                  value={String(customerHistory.summary.totalOrders)}
                  hint={`Quotes: ${customerHistory.summary.totalQuotations}`}
                />
                <MetricCard
                  label="Lifetime Order Value"
                  value={customerHistory.summary.lifetimeOrderValue}
                  hint={customerHistory.customer.currencyCode}
                />
                <MetricCard
                  label="Open Credit Exposure"
                  value={customerHistory.summary.openOrderExposure}
                  hint={`Limit: ${customerHistory.customer.creditLimit ?? 'Unlimited'}`}
                />
                <MetricCard
                  label="Refunded Returns"
                  value={customerHistory.summary.totalRefundedAmount}
                  hint={`Returns: ${customerHistory.summary.totalReturns}`}
                />
              </div>
            ) : (
              <EmptyState
                title="Select a customer"
                description="Choose a customer above and click Load Sales History."
              />
            )}
          </div>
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
              <StatusBadge
                status={orderDetail.status}
                variant={statusVariant(orderDetail.status)}
              />
              <span>
                Customer: <strong>{orderDetail.customerName}</strong>
              </span>
              <span>
                Total:{' '}
                <strong>
                  {orderDetail.totalAmount} {orderDetail.currencyCode}
                </strong>
              </span>
            </div>
            <h4 className={salesStyles.panelTitle}>Order Lines</h4>
            <ul className={salesStyles.timelineList}>
              {(orderDetail.lines || []).map((line) => (
                <li key={line.id} className={salesStyles.timelineItem}>
                  Line {line.lineNumber}: <strong>{line.productSku || line.productId}</strong> —
                  Ordered {line.orderedQty}, Reserved {line.reservedQty}, Delivered{' '}
                  {line.deliveredQty}, Cancelled {line.cancelledQty} ({line.lineTotal})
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
            {['PARTIALLY_FULFILLED', 'FULFILLED'].includes(orderDetail.status) ? (
              <PermissionGate anyPermissions={[PERMISSIONS.SALES_RETURN_CREATE]}>
                <div className={salesStyles.actionRow}>
                  <Button variant="secondary" onClick={() => setRetModalOpen(true)}>
                    Create Customer Return
                  </Button>
                </div>
              </PermissionGate>
            ) : null}
          </div>
        ) : null}
      </Modal>
      <Modal
        open={qtModalOpen}
        onClose={() => setQtModalOpen(false)}
        title="Create Sales Quotation"
      >
        <form className={salesStyles.panelCard} onSubmit={handleCreateQuotation}>
          <div className={salesStyles.formGrid}>
            <FormField label="Customer" required>
              <SelectInput
                value={qtForm.customerId}
                onChange={(e) => setQtForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Source Warehouse" required>
              <SelectInput
                value={qtForm.warehouseId}
                onChange={(e) => setQtForm((p) => ({ ...p, warehouseId: e.target.value }))}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Product" required>
              <SelectInput
                value={qtForm.productId}
                onChange={(e) => setQtForm((p) => ({ ...p, productId: e.target.value }))}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Quantity" required>
              <TextInput
                value={qtForm.quantity}
                onChange={(e) => setQtForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField label="Override Unit Price (optional)">
              <TextInput
                value={qtForm.unitPrice}
                placeholder="Catalog price default"
                onChange={(e) => setQtForm((p) => ({ ...p, unitPrice: e.target.value }))}
              />
            </FormField>
            <FormField label="Discount %">
              <TextInput
                value={qtForm.discountPct}
                onChange={(e) => setQtForm((p) => ({ ...p, discountPct: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={salesStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Save Draft Quotation
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={soModalOpen} onClose={() => setSoModalOpen(false)} title="Create Sales Order">
        <form className={salesStyles.panelCard} onSubmit={handleCreateSalesOrder}>
          <div className={salesStyles.formGrid}>
            <FormField label="Customer" required>
              <SelectInput
                value={soForm.customerId}
                onChange={(e) => setSoForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Source Warehouse" required>
              <SelectInput
                value={soForm.warehouseId}
                onChange={(e) => setSoForm((p) => ({ ...p, warehouseId: e.target.value }))}
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Product" required>
              <SelectInput
                value={soForm.productId}
                onChange={(e) => setSoForm((p) => ({ ...p, productId: e.target.value }))}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} — {p.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Quantity" required>
              <TextInput
                value={soForm.quantity}
                onChange={(e) => setSoForm((p) => ({ ...p, quantity: e.target.value }))}
              />
            </FormField>
            <FormField label="Override Unit Price (optional)">
              <TextInput
                value={soForm.unitPrice}
                placeholder="Catalog price default"
                onChange={(e) => setSoForm((p) => ({ ...p, unitPrice: e.target.value }))}
              />
            </FormField>
            <FormField label="Discount % (>15% queues SoD approval)">
              <TextInput
                value={soForm.discountPct}
                onChange={(e) => setSoForm((p) => ({ ...p, discountPct: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={salesStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Create Sales Order
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={delModalOpen}
        onClose={() => setDelModalOpen(false)}
        title="Post Partial or Full Delivery"
      >
        <form className={salesStyles.panelCard} onSubmit={handlePostDelivery}>
          <div className={salesStyles.formGrid}>
            <FormField label="Order Line" required>
              <SelectInput
                value={delForm.salesOrderLineId}
                onChange={(e) => setDelForm((p) => ({ ...p, salesOrderLineId: e.target.value }))}
              >
                {(orderDetail?.lines || []).map((l) => (
                  <option key={l.id} value={l.id}>
                    Line {l.lineNumber}: {l.productSku || l.productId} (Remaining{' '}
                    {l.remainingDeliverableQty})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Delivered Quantity" required>
              <TextInput
                value={delForm.deliveredQty}
                onChange={(e) => setDelForm((p) => ({ ...p, deliveredQty: e.target.value }))}
              />
            </FormField>
            <FormField label="Carrier Name">
              <TextInput
                value={delForm.carrierName}
                onChange={(e) => setDelForm((p) => ({ ...p, carrierName: e.target.value }))}
              />
            </FormField>
            <FormField label="Tracking Reference">
              <TextInput
                value={delForm.trackingReference}
                onChange={(e) => setDelForm((p) => ({ ...p, trackingReference: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={salesStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Dispatch & Issue Stock
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={retModalOpen}
        onClose={() => setRetModalOpen(false)}
        title="Create Customer Sales Return"
      >
        <form className={salesStyles.panelCard} onSubmit={handleCreateReturn}>
          <div className={salesStyles.formGrid}>
            <FormField label="Order Line" required>
              <SelectInput
                value={retForm.salesOrderLineId}
                onChange={(e) => setRetForm((p) => ({ ...p, salesOrderLineId: e.target.value }))}
              >
                {(orderDetail?.lines || []).map((l) => (
                  <option key={l.id} value={l.id}>
                    Line {l.lineNumber}: {l.productSku || l.productId} (Delivered {l.deliveredQty})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Return Quantity" required>
              <TextInput
                value={retForm.returnQty}
                onChange={(e) => setRetForm((p) => ({ ...p, returnQty: e.target.value }))}
              />
            </FormField>
            <FormField label="Reason" required>
              <TextInput
                value={retForm.returnReason}
                onChange={(e) => setRetForm((p) => ({ ...p, returnReason: e.target.value }))}
              />
            </FormField>
          </div>
          <label className={salesStyles.checkboxLabel}>
            <input
              type="checkbox"
              checked={retForm.restockInventory}
              onChange={(e) => setRetForm((p) => ({ ...p, restockInventory: e.target.checked }))}
            />
            Restock returned goods into inventory on approval
          </label>
          <div className={salesStyles.actionRow}>
            <Button type="submit" variant="primary" disabled={submitting}>
              Submit Return for SoD Approval
            </Button>
          </div>
        </form>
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
