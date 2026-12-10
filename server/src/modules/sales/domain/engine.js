'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  SALES_DISCOUNT_APPROVAL_THRESHOLD_PCT,
  toDecimal,
  formatMoney,
  formatQuantity,
  addMoney
} = require('@platform/shared');
const { AppError, BusinessRuleError } = require('../../../utils/errors');

function assertMakerCheckerSoD({ actionLabel, actorUserId, creatorUserId }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message: `Segregation of Duties violation: creator cannot ${actionLabel} their own document.`
    });
  }
}

/**
 * Computes authoritative sales line pricing, discounts, and tax using Decimal.js.
 * Subtotal is gross (quantity * unitPrice), discount is subtracted, and tax is calculated on taxable net.
 */
function computeSalesLinePricing({
  quantity,
  listUnitPrice = '0.0000',
  unitPrice = null,
  discountPct = '0.0000',
  taxRatePct = '0.0000'
}) {
  const qty = toDecimal(quantity);
  const catalogPrice = toDecimal(listUnitPrice || '0');
  const effectivePrice =
    unitPrice !== undefined && unitPrice !== null ? toDecimal(unitPrice) : catalogPrice;
  const discPct = toDecimal(discountPct || '0');
  const taxPct = toDecimal(taxRatePct || '0');

  if (qty.lte(0)) {
    throw new BusinessRuleError('Sales line quantity must be greater than zero.');
  }
  if (effectivePrice.lt(0) || catalogPrice.lt(0)) {
    throw new BusinessRuleError('Unit selling price cannot be negative.');
  }
  if (discPct.lt(0) || discPct.gt(100)) {
    throw new BusinessRuleError('Discount percentage must be between 0 and 100.');
  }
  if (taxPct.lt(0) || taxPct.gt(100)) {
    throw new BusinessRuleError('Tax rate percentage must be between 0 and 100.');
  }

  const priceOverridden =
    unitPrice !== undefined && unitPrice !== null && !effectivePrice.eq(catalogPrice);

  const lineSubtotal = formatMoney(qty.times(effectivePrice));
  const lineDiscountAmount = formatMoney(toDecimal(lineSubtotal).times(discPct).dividedBy(100));
  const taxableAmount = toDecimal(lineSubtotal).minus(toDecimal(lineDiscountAmount));
  const lineTaxAmount = formatMoney(taxableAmount.times(taxPct).dividedBy(100));
  const lineTotal = addMoney(formatMoney(taxableAmount), lineTaxAmount);

  return {
    quantity: formatQuantity(qty),
    listUnitPrice: formatMoney(catalogPrice),
    unitPrice: formatMoney(effectivePrice),
    priceOverridden,
    discountPct: discPct.toFixed(4),
    taxRatePct: taxPct.toFixed(4),
    lineSubtotal,
    lineDiscountAmount,
    lineTaxAmount,
    lineTotal
  };
}

function computeSalesDocumentTotals(computedLines) {
  let subtotal = toDecimal('0');
  let discount = toDecimal('0');
  let tax = toDecimal('0');
  let total = toDecimal('0');
  let maxDiscountPct = toDecimal('0');

  for (const line of computedLines) {
    subtotal = subtotal.plus(toDecimal(line.lineSubtotal || '0'));
    discount = discount.plus(toDecimal(line.lineDiscountAmount || '0'));
    tax = tax.plus(toDecimal(line.lineTaxAmount || '0'));
    total = total.plus(toDecimal(line.lineTotal || '0'));
    const dPct = toDecimal(line.discountPct || '0');
    if (dPct.gt(maxDiscountPct)) {
      maxDiscountPct = dPct;
    }
  }

  const threshold = toDecimal(SALES_DISCOUNT_APPROVAL_THRESHOLD_PCT);
  return {
    subtotalAmount: formatMoney(subtotal),
    discountAmount: formatMoney(discount),
    taxAmount: formatMoney(tax),
    totalAmount: formatMoney(total),
    maxLineDiscountPct: maxDiscountPct.toFixed(4),
    requiresDiscountApproval: maxDiscountPct.gt(threshold)
  };
}

function assertPriceAndDiscountPermissions({
  computedLines,
  hasPriceOverridePermission,
  hasDiscountApplyPermission
}) {
  const anyOverridden = computedLines.some((line) => line.priceOverridden);
  if (anyOverridden && !hasPriceOverridePermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing sales.price.override permission to override catalog selling price.'
    });
  }

  const anyDiscounted = computedLines.some((line) => toDecimal(line.discountPct || '0').gt(0));
  if (anyDiscounted && !hasDiscountApplyPermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing sales.discount.apply permission to apply line discounts.'
    });
  }
}

const QUOTATION_TRANSITIONS = Object.freeze({
  DRAFT: new Set(['SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  SENT: new Set(['ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  ACCEPTED: new Set(['CONVERTED', 'EXPIRED', 'CANCELLED']),
  CONVERTED: new Set([]),
  EXPIRED: new Set([]),
  REJECTED: new Set([]),
  CANCELLED: new Set([])
});

function assertQuotationTransition(currentStatus, nextStatus) {
  const allowed = QUOTATION_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.has(nextStatus)) {
    throw new BusinessRuleError(
      `Cannot transition sales quotation from ${currentStatus} to ${nextStatus}.`
    );
  }
}

function assertCustomerCreditCapacity({
  customer,
  openOrderExposureAmount = '0.0000',
  candidateOrderAmount = '0.0000'
}) {
  if (!customer || customer.status !== 'ACTIVE') {
    throw new BusinessRuleError('Customer must be ACTIVE to confirm a sales order.');
  }
  const limitRaw = customer.credit_limit;
  if (limitRaw === null || limitRaw === undefined) {
    return {
      checked: false,
      creditLimit: null,
      projectedExposure: formatMoney(candidateOrderAmount)
    };
  }

  const limit = toDecimal(limitRaw);
  const currentOpen = toDecimal(openOrderExposureAmount || '0');
  const candidate = toDecimal(candidateOrderAmount || '0');
  const projected = currentOpen.plus(candidate);

  if (limit.gte(0) && projected.gt(limit)) {
    throw new BusinessRuleError(
      `Customer credit limit exceeded for "${customer.customer_code || customer.name}": credit limit ${formatMoney(limit)}, existing open exposure ${formatMoney(currentOpen)}, order amount ${formatMoney(candidate)} (projected ${formatMoney(projected)}).`
    );
  }

  return {
    checked: true,
    creditLimit: formatMoney(limit),
    projectedExposure: formatMoney(projected)
  };
}

/**
 * Plans and validates delivery shipment quantities against confirmed/open order lines,
 * deriving exact proportional delivered net & tax amounts cleanly without drift.
 */
function planOrderDeliveryAllocations({ orderLines, requestedLines }) {
  const lineMap = new Map(orderLines.map((line) => [line.id, line]));
  const aggregatedQtyByLine = new Map();

  for (const req of requestedLines) {
    const orderLine = lineMap.get(req.salesOrderLineId);
    if (!orderLine) {
      throw new BusinessRuleError(
        `Sales order line "${req.salesOrderLineId}" does not belong to this sales order.`
      );
    }
    const prev = aggregatedQtyByLine.get(orderLine.id) || toDecimal('0');
    aggregatedQtyByLine.set(orderLine.id, prev.plus(toDecimal(req.deliveredQty)));
  }

  for (const [lineId, totalReq] of aggregatedQtyByLine.entries()) {
    const orderLine = lineMap.get(lineId);
    const remaining = toDecimal(orderLine.ordered_qty)
      .minus(toDecimal(orderLine.delivered_qty || '0'))
      .minus(toDecimal(orderLine.cancelled_qty || '0'));

    if (totalReq.gt(remaining)) {
      throw new BusinessRuleError(
        `Delivery quantity ${formatQuantity(totalReq)} exceeds remaining deliverable quantity ${formatQuantity(remaining)} on order line ${orderLine.line_number}.`
      );
    }
  }

  const planned = [];
  let totalNet = toDecimal('0');
  let totalTax = toDecimal('0');

  for (let i = 0; i < requestedLines.length; i += 1) {
    const req = requestedLines[i];
    const orderLine = lineMap.get(req.salesOrderLineId);
    const qtyDec = toDecimal(req.deliveredQty);
    const orderedDec = toDecimal(orderLine.ordered_qty);
    const lineNetFull = toDecimal(orderLine.line_subtotal).minus(
      toDecimal(orderLine.line_discount_amount || '0')
    );
    const lineTaxFull = toDecimal(orderLine.line_tax_amount || '0');

    const ratio = qtyDec.dividedBy(orderedDec);
    const deliveredNet = formatMoney(lineNetFull.times(ratio));
    const deliveredTax = formatMoney(lineTaxFull.times(ratio));
    const deliveredTotal = addMoney(deliveredNet, deliveredTax);

    totalNet = totalNet.plus(toDecimal(deliveredNet));
    totalTax = totalTax.plus(toDecimal(deliveredTax));

    planned.push({
      lineNumber: i + 1,
      salesOrderLineId: orderLine.id,
      productId: orderLine.product_id,
      variantId: orderLine.variant_id || null,
      uomId: orderLine.uom_id,
      binId: req.binId || null,
      inventoryReservationId: orderLine.inventory_reservation_id || null,
      deliveredQty: formatQuantity(qtyDec),
      effectiveUnitPrice: formatMoney(toDecimal(deliveredNet).dividedBy(qtyDec)),
      netAmount: deliveredNet,
      taxAmount: deliveredTax,
      lineTotal: deliveredTotal,
      batchNumber: req.batchNumber || null,
      serialNumbers: Array.isArray(req.serialNumbers) ? req.serialNumbers : []
    });
  }

  return {
    lines: planned,
    totalNetAmount: formatMoney(totalNet),
    totalTaxAmount: formatMoney(totalTax),
    totalGrossAmount: addMoney(formatMoney(totalNet), formatMoney(totalTax))
  };
}

function resolveOrderStatusAfterDelivery(updatedOrderLines) {
  let allDone = true;
  let anyDelivered = false;

  for (const line of updatedOrderLines) {
    const ordered = toDecimal(line.ordered_qty);
    const delivered = toDecimal(line.delivered_qty || '0');
    const cancelled = toDecimal(line.cancelled_qty || '0');
    if (delivered.gt(0)) {
      anyDelivered = true;
    }
    if (delivered.plus(cancelled).lt(ordered)) {
      allDone = false;
    }
  }

  if (allDone && anyDelivered) {
    return 'FULFILLED';
  }
  if (anyDelivered) {
    return 'PARTIALLY_FULFILLED';
  }
  return 'CONFIRMED';
}

function planSalesReturnLines({ orderLines, deliveryLinesById = new Map(), requestedLines }) {
  const orderLineMap = new Map(orderLines.map((line) => [line.id, line]));
  const totalByOrderLine = new Map();
  const totalByDeliveryLine = new Map();

  for (const req of requestedLines) {
    const orderLine = orderLineMap.get(req.salesOrderLineId);
    if (!orderLine) {
      throw new BusinessRuleError(
        `Sales order line "${req.salesOrderLineId}" does not belong to this sales order.`
      );
    }
    const qtyDec = toDecimal(req.returnQty);
    totalByOrderLine.set(
      orderLine.id,
      (totalByOrderLine.get(orderLine.id) || toDecimal('0')).plus(qtyDec)
    );

    if (req.deliveryLineId) {
      const dLine = deliveryLinesById.get(req.deliveryLineId);
      if (!dLine || dLine.sales_order_line_id !== orderLine.id) {
        throw new BusinessRuleError(
          `Delivery line "${req.deliveryLineId}" does not match sales order line ${orderLine.line_number}.`
        );
      }
      totalByDeliveryLine.set(
        dLine.id,
        (totalByDeliveryLine.get(dLine.id) || toDecimal('0')).plus(qtyDec)
      );
    }
  }

  for (const [lineId, reqQty] of totalByOrderLine.entries()) {
    const orderLine = orderLineMap.get(lineId);
    const maxReturnable = toDecimal(orderLine.delivered_qty || '0').minus(
      toDecimal(orderLine.returned_qty || '0')
    );
    if (reqQty.gt(maxReturnable)) {
      throw new BusinessRuleError(
        `Return quantity ${formatQuantity(reqQty)} exceeds returnable delivered quantity ${formatQuantity(maxReturnable)} on line ${orderLine.line_number}.`
      );
    }
  }

  for (const [dLineId, reqQty] of totalByDeliveryLine.entries()) {
    const dLine = deliveryLinesById.get(dLineId);
    const maxFromDel = toDecimal(dLine.delivered_qty || '0').minus(
      toDecimal(dLine.returned_qty || '0')
    );
    if (reqQty.gt(maxFromDel)) {
      throw new BusinessRuleError(
        `Return quantity ${formatQuantity(reqQty)} exceeds unreturned delivered quantity ${formatQuantity(maxFromDel)} on delivery line ${dLine.line_number}.`
      );
    }
  }

  let totalRefundNet = toDecimal('0');
  let totalRefundTax = toDecimal('0');
  const planned = [];

  for (let i = 0; i < requestedLines.length; i += 1) {
    const req = requestedLines[i];
    const orderLine = orderLineMap.get(req.salesOrderLineId);
    const qtyDec = toDecimal(req.returnQty);
    const orderedDec = toDecimal(orderLine.ordered_qty);
    const lineNetFull = toDecimal(orderLine.line_subtotal).minus(
      toDecimal(orderLine.line_discount_amount || '0')
    );
    const lineTaxFull = toDecimal(orderLine.line_tax_amount || '0');
    const ratio = qtyDec.dividedBy(orderedDec);

    const netRefund = formatMoney(lineNetFull.times(ratio));
    const taxRefund = formatMoney(lineTaxFull.times(ratio));
    const lineTotal = addMoney(netRefund, taxRefund);

    totalRefundNet = totalRefundNet.plus(toDecimal(netRefund));
    totalRefundTax = totalRefundTax.plus(toDecimal(taxRefund));

    planned.push({
      lineNumber: i + 1,
      salesOrderLineId: orderLine.id,
      deliveryLineId: req.deliveryLineId || null,
      productId: orderLine.product_id,
      variantId: orderLine.variant_id || null,
      uomId: orderLine.uom_id,
      binId: req.binId || null,
      returnQty: formatQuantity(qtyDec),
      unitPrice: formatMoney(toDecimal(netRefund).dividedBy(qtyDec)),
      netAmount: netRefund,
      taxAmount: taxRefund,
      lineTotal,
      batchNumber: req.batchNumber || null,
      serialNumbers: Array.isArray(req.serialNumbers) ? req.serialNumbers : [],
      reason: req.reason || null
    });
  }

  return {
    lines: planned,
    totalNetRefund: formatMoney(totalRefundNet),
    totalTaxRefund: formatMoney(totalRefundTax),
    totalGrossRefund: addMoney(formatMoney(totalRefundNet), formatMoney(totalRefundTax))
  };
}

function serializeQuotationLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    quantity: row.quantity,
    listUnitPrice: row.list_unit_price,
    unitPrice: row.unit_price,
    discountPct: row.discount_pct,
    taxRatePct: row.tax_rate_pct,
    lineSubtotal: row.line_subtotal,
    lineDiscountAmount: row.line_discount_amount,
    lineTaxAmount: row.line_tax_amount,
    lineTotal: row.line_total,
    notes: row.notes || null
  };
}

function serializeQuotation(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    customerId: row.customer_id,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || null,
    sourceWarehouseId: row.source_warehouse_id || null,
    sourceLocationId: row.source_location_id,
    locationCode: row.location_code || null,
    locationName: row.location_name || null,
    quotationNumber: row.quotation_number,
    quoteDate: row.quote_date,
    validUntil: row.valid_until || null,
    paymentTermId: row.payment_term_id || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    subtotalAmount: row.subtotal_amount,
    discountAmount: row.discount_amount,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    status: row.status,
    notes: row.notes || null,
    convertedOrderId: row.converted_order_id || null,
    version: row.version,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeQuotationLine)
  };
}

function serializeSalesOrderLine(row) {
  const remainingDeliverable = formatQuantity(
    toDecimal(row.ordered_qty)
      .minus(toDecimal(row.delivered_qty || '0'))
      .minus(toDecimal(row.cancelled_qty || '0'))
  );
  return {
    id: row.id,
    lineNumber: row.line_number,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    orderedQty: row.ordered_qty,
    reservedQty: row.reserved_qty,
    deliveredQty: row.delivered_qty,
    returnedQty: row.returned_qty,
    cancelledQty: row.cancelled_qty,
    remainingDeliverableQty: remainingDeliverable,
    listUnitPrice: row.list_unit_price,
    unitPrice: row.unit_price,
    priceOverridden: Boolean(row.price_overridden),
    discountPct: row.discount_pct,
    taxRatePct: row.tax_rate_pct,
    lineSubtotal: row.line_subtotal,
    lineDiscountAmount: row.line_discount_amount,
    lineTaxAmount: row.line_tax_amount,
    lineTotal: row.line_total,
    inventoryReservationId: row.inventory_reservation_id || null,
    notes: row.notes || null
  };
}

function serializeSalesOrder(row, lines = [], deliveries = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    quotationId: row.quotation_id || null,
    customerId: row.customer_id,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || null,
    sourceWarehouseId: row.source_warehouse_id || null,
    sourceLocationId: row.source_location_id,
    locationCode: row.location_code || null,
    locationName: row.location_name || null,
    orderNumber: row.order_number,
    orderDate: row.order_date,
    requestedDeliveryDate: row.requested_delivery_date || null,
    paymentTermId: row.payment_term_id || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    subtotalAmount: row.subtotal_amount,
    discountAmount: row.discount_amount,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    maxLineDiscountPct: row.max_line_discount_pct,
    requiresDiscountApproval: Boolean(row.requires_discount_approval),
    status: row.status,
    decisionReason: row.decision_reason || null,
    cancellationReason: row.cancellation_reason || null,
    notes: row.notes || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    confirmedBy: row.confirmed_by || null,
    confirmedAt: row.confirmed_at || null,
    cancelledBy: row.cancelled_by || null,
    cancelledAt: row.cancelled_at || null,
    version: row.version,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeSalesOrderLine),
    deliveries: deliveries.map((d) => serializeDelivery(d, []))
  };
}

function serializeDeliveryLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    salesOrderLineId: row.sales_order_line_id,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    binId: row.bin_id || null,
    deliveredQty: row.delivered_qty,
    returnedQty: row.returned_qty,
    unitPrice: row.unit_price,
    lineTotal: row.line_total,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : []
  };
}

function serializeDelivery(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    salesOrderId: row.sales_order_id,
    orderNumber: row.order_number || null,
    customerId: row.customer_id,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || null,
    warehouseId: row.warehouse_id || null,
    locationId: row.location_id,
    deliveryNumber: row.delivery_number,
    deliveryDate: row.delivery_date,
    carrierName: row.carrier_name || null,
    trackingReference: row.tracking_reference || null,
    status: row.status,
    inventoryTxId: row.inventory_tx_id || null,
    totalDeliveredAmount: row.total_delivered_amount,
    totalTaxAmount: row.total_tax_amount,
    notes: row.notes || null,
    dispatchedBy: row.dispatched_by || null,
    dispatchedAt: row.dispatched_at,
    version: row.version,
    lines: lines.map(serializeDeliveryLine)
  };
}

function serializeSalesReturnLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    salesOrderLineId: row.sales_order_line_id,
    deliveryLineId: row.delivery_line_id || null,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    binId: row.bin_id || null,
    returnQty: row.return_qty,
    unitPrice: row.unit_price,
    lineTotal: row.line_total,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    reason: row.reason || null
  };
}

function serializeSalesReturn(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    salesOrderId: row.sales_order_id,
    orderNumber: row.order_number || null,
    deliveryId: row.delivery_id || null,
    customerId: row.customer_id,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || null,
    warehouseId: row.warehouse_id || null,
    locationId: row.location_id,
    returnNumber: row.return_number,
    returnDate: row.return_date,
    returnReason: row.return_reason,
    restockInventory: Boolean(row.restock_inventory),
    status: row.status,
    inventoryTxId: row.inventory_tx_id || null,
    totalRefundAmount: row.total_refund_amount,
    decisionReason: row.decision_reason || null,
    createdBy: row.created_by || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    postedBy: row.posted_by || null,
    postedAt: row.posted_at || null,
    version: row.version,
    lines: lines.map(serializeSalesReturnLine)
  };
}

function serializeInvoicingHandoff(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    handoffNumber: row.handoff_number,
    handoffType: row.handoff_type,
    salesOrderId: row.sales_order_id,
    orderNumber: row.order_number || null,
    deliveryId: row.delivery_id || null,
    salesReturnId: row.sales_return_id || null,
    customerId: row.customer_id,
    customerCode: row.customer_code || null,
    customerName: row.customer_name || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    netAmount: row.net_amount,
    taxAmount: row.tax_amount,
    grossAmount: row.gross_amount,
    invoicingPayload: row.invoicing_payload || {},
    status: row.status,
    arInvoiceReference: row.ar_invoice_reference || null,
    invoicedAt: row.invoiced_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeDocumentEvent(row) {
  return {
    id: row.id,
    sequenceNo: Number(row.sequence_no),
    documentType: row.document_type,
    documentId: row.document_id,
    documentNumber: row.document_number,
    eventType: row.event_type,
    fromStatus: row.from_status || null,
    toStatus: row.to_status || null,
    actorUserId: row.actor_user_id || null,
    summary: row.summary,
    metadata: row.metadata || {},
    occurredAt: row.occurred_at
  };
}

function buildSaleInvoicePayload({ order, delivery, plan }) {
  return {
    contractVersion: 'ar-invoicing-v1',
    documentKind: 'CUSTOMER_INVOICE',
    orderNumber: order.order_number,
    deliveryNumber: delivery.delivery_number,
    deliveryDate: delivery.delivery_date,
    paymentTermId: order.payment_term_id || null,
    inventoryTxId: delivery.inventory_tx_id || null,
    lines: plan.lines.map((l) => ({
      salesOrderLineId: l.salesOrderLineId,
      productId: l.productId,
      uomId: l.uomId,
      quantity: l.deliveredQty,
      unitPrice: l.effectiveUnitPrice,
      netAmount: l.netAmount,
      taxAmount: l.taxAmount,
      lineTotal: l.lineTotal
    }))
  };
}

function buildCreditNotePayload({ order, salesReturn, plan }) {
  return {
    contractVersion: 'ar-invoicing-v1',
    documentKind: 'CUSTOMER_CREDIT_NOTE',
    orderNumber: order.order_number,
    returnNumber: salesReturn.return_number,
    returnDate: salesReturn.return_date,
    restockInventory: Boolean(salesReturn.restock_inventory),
    inventoryTxId: salesReturn.inventory_tx_id || null,
    lines: plan.lines.map((l) => ({
      salesOrderLineId: l.salesOrderLineId,
      productId: l.productId,
      uomId: l.uomId,
      quantity: l.returnQty,
      unitPrice: l.unitPrice,
      netAmount: l.netAmount,
      taxAmount: l.taxAmount,
      lineTotal: l.lineTotal
    }))
  };
}

module.exports = {
  assertMakerCheckerSoD,
  computeSalesLinePricing,
  computeSalesDocumentTotals,
  assertPriceAndDiscountPermissions,
  assertQuotationTransition,
  assertCustomerCreditCapacity,
  planOrderDeliveryAllocations,
  resolveOrderStatusAfterDelivery,
  planSalesReturnLines,
  serializeQuotation,
  serializeQuotationLine,
  serializeSalesOrder,
  serializeSalesOrderLine,
  serializeDelivery,
  serializeDeliveryLine,
  serializeSalesReturn,
  serializeSalesReturnLine,
  serializeInvoicingHandoff,
  serializeDocumentEvent,
  buildSaleInvoicePayload,
  buildCreditNotePayload
};
