'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  toDecimal,
  formatMoney,
  formatQuantity,
  addMoney,
  mulMoney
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

function computePurchaseLineTotals({ orderedQty, unitPrice, taxRatePct = '0.0000' }) {
  const qty = toDecimal(orderedQty);
  const price = toDecimal(unitPrice);
  const ratePct = toDecimal(taxRatePct || '0');
  if (qty.lte(0)) {
    throw new BusinessRuleError('Line quantity must be greater than zero.');
  }
  if (price.lt(0)) {
    throw new BusinessRuleError('Unit price cannot be negative.');
  }
  if (ratePct.lt(0) || ratePct.gt(100)) {
    throw new BusinessRuleError('Tax rate percentage must be between 0 and 100.');
  }

  const lineSubtotal = formatMoney(qty.times(price));
  const lineTaxAmount = formatMoney(toDecimal(lineSubtotal).times(ratePct).dividedBy(100));
  const lineTotal = addMoney(lineSubtotal, lineTaxAmount);

  return {
    lineSubtotal,
    lineTaxAmount,
    lineTotal
  };
}

function computePurchaseOrderTotals(lines) {
  let subtotal = toDecimal('0');
  let tax = toDecimal('0');
  let total = toDecimal('0');

  for (const line of lines) {
    subtotal = subtotal.plus(toDecimal(line.lineSubtotal || '0'));
    tax = tax.plus(toDecimal(line.lineTaxAmount || '0'));
    total = total.plus(toDecimal(line.lineTotal || '0'));
  }

  return {
    subtotalAmount: formatMoney(subtotal),
    taxAmount: formatMoney(tax),
    totalAmount: formatMoney(total)
  };
}

function computeRequisitionTotals(lines) {
  let total = toDecimal('0');
  for (const line of lines) {
    const qty = toDecimal(line.requestedQty);
    const estPrice = toDecimal(line.estimatedUnitPrice || '0');
    total = total.plus(qty.times(estPrice));
  }
  return {
    estimatedTotal: formatMoney(total)
  };
}

function addDaysToIsoDate(isoDate, days) {
  const safeDays = Math.max(0, Number.parseInt(days || 0, 10) || 0);
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(dt.getTime())) {
    return null;
  }
  dt.setUTCDate(dt.getUTCDate() + safeDays);
  return dt.toISOString().slice(0, 10);
}

function buildPaymentTermSnapshot(supplier, paymentTerm) {
  return {
    paymentTermId: paymentTerm?.id || supplier?.payment_term_id || null,
    code: paymentTerm?.code || null,
    name: paymentTerm?.name || null,
    netDays: paymentTerm?.due_days ?? null,
    discountDays: paymentTerm?.discount_days ?? null,
    discountPct: paymentTerm?.discount_percent ?? null,
    leadTimeDays: supplier?.lead_time_days ?? 0,
    supplierCode: supplier?.supplier_code || null,
    supplierName: supplier?.name || null
  };
}

function evaluateReceiptLineProgress({ poLine, lineInput, overDeliveryTolerancePct = '0.0000' }) {
  const orderedQty = toDecimal(poLine.ordered_qty);
  const cancelledQty = toDecimal(poLine.cancelled_qty || '0');
  const effectiveOrderedQty = orderedQty.minus(cancelledQty);
  const prevReceivedQty = toDecimal(poLine.received_qty || '0');
  const prevAcceptedQty = toDecimal(poLine.accepted_qty || '0');
  const receivedQty = toDecimal(lineInput.receivedQty);
  const acceptedQty = toDecimal(lineInput.acceptedQty);
  const rejectedQty = toDecimal(lineInput.rejectedQty || '0');

  if (receivedQty.lte(0)) {
    throw new BusinessRuleError(
      `Receipt line for PO line #${poLine.line_number} must have receivedQty greater than zero.`
    );
  }
  if (!acceptedQty.plus(rejectedQty).equals(receivedQty)) {
    throw new BusinessRuleError(
      `PO line #${poLine.line_number}: acceptedQty (${formatQuantity(acceptedQty)}) + rejectedQty (${formatQuantity(rejectedQty)}) must equal receivedQty (${formatQuantity(receivedQty)}).`
    );
  }

  const tolPct = toDecimal(overDeliveryTolerancePct || '0');
  const maxAllowedTotal = effectiveOrderedQty.times(toDecimal('1').plus(tolPct.dividedBy(100)));
  const cumulativeReceived = prevReceivedQty.plus(receivedQty);
  const cumulativeAccepted = prevAcceptedQty.plus(acceptedQty);

  if (cumulativeAccepted.gt(maxAllowedTotal)) {
    const remainingAllowed = maxAllowedTotal.minus(prevAcceptedQty);
    throw new BusinessRuleError(
      `Over-delivery blocked on PO line #${poLine.line_number}: cumulative accepted (${formatQuantity(cumulativeAccepted)}) exceeds allowed tolerance cap (${formatQuantity(maxAllowedTotal)}); remaining receivable is ${formatQuantity(remainingAllowed.lt(0) ? 0 : remainingAllowed)}.`
    );
  }

  let discrepancyType = lineInput.discrepancyType || 'NONE';
  let discrepancyQty = toDecimal('0');

  if (discrepancyType === 'NONE' && rejectedQty.gt(0)) {
    discrepancyType = 'DAMAGED';
  }
  if (cumulativeAccepted.gt(effectiveOrderedQty) && discrepancyType === 'NONE') {
    discrepancyType = 'OVER_DELIVERY';
  }

  if (discrepancyType === 'OVER_DELIVERY') {
    discrepancyQty = cumulativeAccepted.gt(effectiveOrderedQty)
      ? cumulativeAccepted.minus(effectiveOrderedQty)
      : toDecimal('0');
  } else if (discrepancyType === 'SHORT_DELIVERY') {
    const shortfall = effectiveOrderedQty.minus(cumulativeAccepted);
    discrepancyQty = shortfall.gt(0) ? shortfall : toDecimal('0');
  } else if (
    discrepancyType === 'DAMAGED' ||
    discrepancyType === 'QUALITY_HOLD' ||
    discrepancyType === 'WRONG_ITEM'
  ) {
    discrepancyQty = rejectedQty.gt(0) ? rejectedQty : receivedQty;
  }

  const unitCost = toDecimal(poLine.unit_price);
  const taxRatePct = toDecimal(poLine.tax_rate_pct || '0');
  const lineAcceptedAmount = formatMoney(acceptedQty.times(unitCost));
  const lineTaxAmount = formatMoney(toDecimal(lineAcceptedAmount).times(taxRatePct).dividedBy(100));

  return {
    orderedQty: formatQuantity(orderedQty),
    receivedQty: formatQuantity(receivedQty),
    acceptedQty: formatQuantity(acceptedQty),
    rejectedQty: formatQuantity(rejectedQty),
    nextPoReceivedQty: formatQuantity(cumulativeReceived),
    nextPoAcceptedQty: formatQuantity(cumulativeAccepted),
    nextPoRejectedQty: formatQuantity(toDecimal(poLine.rejected_qty || '0').plus(rejectedQty)),
    unitCost: formatMoney(unitCost),
    lineAcceptedAmount,
    lineTaxAmount,
    discrepancyType,
    discrepancyQty: formatQuantity(discrepancyQty),
    hasDiscrepancy: discrepancyType !== 'NONE' || rejectedQty.gt(0)
  };
}

function computePoFulfillmentStatus(poLines) {
  let allSatisfied = poLines.length > 0;
  let anyReceived = false;

  for (const line of poLines) {
    const ordered = toDecimal(line.ordered_qty);
    const cancelled = toDecimal(line.cancelled_qty || '0');
    const target = ordered.minus(cancelled);
    const accepted = toDecimal(line.accepted_qty || '0');
    const received = toDecimal(line.received_qty || '0');

    if (received.gt(0)) {
      anyReceived = true;
    }
    if (accepted.lt(target)) {
      allSatisfied = false;
    }
  }

  if (allSatisfied) return 'RECEIVED';
  if (anyReceived) return 'PARTIALLY_RECEIVED';
  return 'APPROVED';
}

function computeCommitmentProgress({
  committedAmount,
  liquidatedAmount = '0.0000',
  releasedAmount = '0.0000'
}) {
  const committed = toDecimal(committedAmount);
  const liquidated = toDecimal(liquidatedAmount);
  const released = toDecimal(releasedAmount);
  const remainingRaw = committed.minus(liquidated).minus(released);
  const remaining = remainingRaw.lt(0) ? toDecimal('0') : remainingRaw;

  let status = 'OPEN';
  if (remaining.eq(0)) {
    status = released.gt(0) && liquidated.eq(0) ? 'RELEASED' : 'LIQUIDATED';
  } else if (liquidated.gt(0) || released.gt(0)) {
    status = 'PARTIALLY_LIQUIDATED';
  }

  return {
    committedAmount: formatMoney(committed),
    liquidatedAmount: formatMoney(liquidated),
    releasedAmount: formatMoney(released),
    remainingAmount: formatMoney(remaining),
    status
  };
}

function computeReturnLineBounds({ poLine, grnLine = null, returnQty }) {
  const reqReturn = toDecimal(returnQty);
  if (reqReturn.lte(0)) {
    throw new BusinessRuleError('Return quantity must be greater than zero.');
  }

  const poAccepted = toDecimal(poLine.accepted_qty || '0');
  const poReturned = toDecimal(poLine.returned_qty || '0');
  const poReturnable = poAccepted.minus(poReturned);

  if (reqReturn.gt(poReturnable)) {
    throw new BusinessRuleError(
      `Return quantity (${formatQuantity(reqReturn)}) exceeds returnable accepted quantity (${formatQuantity(poReturnable)}) for PO line #${poLine.line_number}.`
    );
  }

  if (grnLine) {
    const grnAccepted = toDecimal(grnLine.accepted_qty || '0');
    const grnReturned = toDecimal(grnLine.returned_qty || '0');
    const grnReturnable = grnAccepted.minus(grnReturned);
    if (reqReturn.gt(grnReturnable)) {
      throw new BusinessRuleError(
        `Return quantity (${formatQuantity(reqReturn)}) exceeds returnable quantity (${formatQuantity(grnReturnable)}) on goods receipt line #${grnLine.line_number}.`
      );
    }
  }

  const unitCost = grnLine ? formatMoney(grnLine.unit_cost) : formatMoney(poLine.unit_price);
  const lineTotal = mulMoney(reqReturn, unitCost);
  const taxRatePct = toDecimal(poLine.tax_rate_pct || '0');
  const lineTax = formatMoney(toDecimal(lineTotal).times(taxRatePct).dividedBy(100));

  return {
    returnQty: formatQuantity(reqReturn),
    unitCost,
    lineTotal,
    lineTax
  };
}

function serializeRequisitionLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    requestedQty: row.requested_qty,
    convertedQty: row.converted_qty,
    remainingQty: formatQuantity(
      toDecimal(row.requested_qty).minus(toDecimal(row.converted_qty || '0'))
    ),
    estimatedUnitPrice: row.estimated_unit_price,
    estimatedLineTotal: row.estimated_line_total,
    notes: row.notes || null
  };
}

function serializeRequisition(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    departmentId: row.department_id || null,
    destinationWarehouseId: row.destination_warehouse_id || null,
    destinationLocationId: row.destination_location_id || null,
    preferredSupplierId: row.preferred_supplier_id || null,
    preferredSupplierName: row.preferred_supplier_name || null,
    requisitionNumber: row.requisition_number,
    title: row.title,
    priority: row.priority,
    neededByDate: row.needed_by_date
      ? new Date(row.needed_by_date).toISOString().slice(0, 10)
      : null,
    currencyCode: row.currency_code,
    estimatedTotal: row.estimated_total,
    status: row.status,
    justification: row.justification || null,
    decisionReason: row.decision_reason || null,
    requestedBy: row.requested_by || null,
    submittedAt: row.submitted_at || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    cancelledBy: row.cancelled_by || null,
    cancelledAt: row.cancelled_at || null,
    version: row.version,
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeRequisitionLine)
  };
}

function serializePurchaseOrderLine(row) {
  const remainingQty = toDecimal(row.ordered_qty)
    .minus(toDecimal(row.accepted_qty || '0'))
    .minus(toDecimal(row.cancelled_qty || '0'));
  return {
    id: row.id,
    lineNumber: row.line_number,
    requisitionLineId: row.requisition_line_id || null,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    orderedQty: row.ordered_qty,
    receivedQty: row.received_qty,
    acceptedQty: row.accepted_qty,
    rejectedQty: row.rejected_qty,
    returnedQty: row.returned_qty,
    cancelledQty: row.cancelled_qty,
    remainingReceivableQty: formatQuantity(remainingQty.lt(0) ? 0 : remainingQty),
    unitPrice: row.unit_price,
    taxRatePct: row.tax_rate_pct,
    lineSubtotal: row.line_subtotal,
    lineTaxAmount: row.line_tax_amount,
    lineTotal: row.line_total,
    notes: row.notes || null
  };
}

function serializePurchaseOrder(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    departmentId: row.department_id || null,
    requisitionId: row.requisition_id || null,
    supplierId: row.supplier_id,
    supplierCode: row.supplier_code || null,
    supplierName: row.supplier_name || null,
    destinationWarehouseId: row.destination_warehouse_id || null,
    warehouseCode: row.warehouse_code || null,
    destinationLocationId: row.destination_location_id,
    locationCode: row.location_code || null,
    poNumber: row.po_number,
    orderDate: row.order_date ? new Date(row.order_date).toISOString().slice(0, 10) : null,
    expectedDeliveryDate: row.expected_delivery_date
      ? new Date(row.expected_delivery_date).toISOString().slice(0, 10)
      : null,
    paymentTermId: row.payment_term_id || null,
    paymentTermSnapshot: row.payment_term_snapshot || {},
    supplierTermsNotes: row.supplier_terms_notes || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    taxProfileId: row.tax_profile_id || null,
    overDeliveryTolerancePct: row.over_delivery_tolerance_pct,
    subtotalAmount: row.subtotal_amount,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    status: row.status,
    approvalRevision: row.approval_revision,
    decisionReason: row.decision_reason || null,
    cancellationReason: row.cancellation_reason || null,
    notes: row.notes || null,
    submittedBy: row.submitted_by || null,
    submittedAt: row.submitted_at || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    closedBy: row.closed_by || null,
    closedAt: row.closed_at || null,
    cancelledBy: row.cancelled_by || null,
    cancelledAt: row.cancelled_at || null,
    version: row.version,
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializePurchaseOrderLine)
  };
}

function serializeGoodsReceiptLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    purchaseOrderLineId: row.purchase_order_line_id,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    binId: row.bin_id || null,
    orderedQty: row.ordered_qty,
    receivedQty: row.received_qty,
    acceptedQty: row.accepted_qty,
    rejectedQty: row.rejected_qty,
    returnedQty: row.returned_qty,
    unitCost: row.unit_cost,
    lineAcceptedAmount: row.line_accepted_amount,
    discrepancyType: row.discrepancy_type,
    discrepancyQty: row.discrepancy_qty,
    discrepancyReason: row.discrepancy_reason || null,
    batchNumber: row.batch_number || null,
    expiryDate: row.expiry_date ? new Date(row.expiry_date).toISOString().slice(0, 10) : null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    notes: row.notes || null
  };
}

function serializeGoodsReceipt(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    purchaseOrderId: row.purchase_order_id,
    poNumber: row.po_number || null,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name || null,
    warehouseId: row.warehouse_id || null,
    locationId: row.location_id,
    receiptNumber: row.receipt_number,
    receiptDate: row.receipt_date ? new Date(row.receipt_date).toISOString().slice(0, 10) : null,
    supplierDeliveryNote: row.supplier_delivery_note || null,
    status: row.status,
    inventoryTxId: row.inventory_tx_id || null,
    idempotencyKey: row.idempotency_key || null,
    totalAcceptedAmount: row.total_accepted_amount,
    totalTaxAmount: row.total_tax_amount,
    hasDiscrepancy: Boolean(row.has_discrepancy),
    discrepancySummary: row.discrepancy_summary || null,
    notes: row.notes || null,
    postedBy: row.posted_by || null,
    postedAt: row.posted_at,
    version: row.version,
    createdAt: row.created_at,
    lines: lines.map(serializeGoodsReceiptLine)
  };
}

function serializePurchaseReturnLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    purchaseOrderLineId: row.purchase_order_line_id,
    goodsReceiptLineId: row.goods_receipt_line_id || null,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    binId: row.bin_id || null,
    returnQty: row.return_qty,
    unitCost: row.unit_cost,
    lineTotal: row.line_total,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    reason: row.reason || null
  };
}

function serializePurchaseReturn(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    purchaseOrderId: row.purchase_order_id,
    poNumber: row.po_number || null,
    goodsReceiptId: row.goods_receipt_id || null,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name || null,
    warehouseId: row.warehouse_id || null,
    locationId: row.location_id,
    returnNumber: row.return_number,
    returnDate: row.return_date ? new Date(row.return_date).toISOString().slice(0, 10) : null,
    returnReason: row.return_reason,
    status: row.status,
    inventoryTxId: row.inventory_tx_id || null,
    totalReturnAmount: row.total_return_amount,
    decisionReason: row.decision_reason || null,
    createdBy: row.created_by || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    postedBy: row.posted_by || null,
    postedAt: row.posted_at || null,
    cancelledBy: row.cancelled_by || null,
    cancelledAt: row.cancelled_at || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializePurchaseReturnLine)
  };
}

function serializeCommitment(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    purchaseOrderId: row.purchase_order_id,
    poNumber: row.po_number || null,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    committedAmount: row.committed_amount,
    liquidatedAmount: row.liquidated_amount,
    releasedAmount: row.released_amount,
    remainingAmount: row.remaining_amount,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeApHandoff(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    handoffNumber: row.handoff_number,
    handoffType: row.handoff_type,
    purchaseOrderId: row.purchase_order_id,
    poNumber: row.po_number || null,
    goodsReceiptId: row.goods_receipt_id || null,
    receiptNumber: row.receipt_number || null,
    purchaseReturnId: row.purchase_return_id || null,
    returnNumber: row.return_number || null,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name || null,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    netAmount: row.net_amount,
    taxAmount: row.tax_amount,
    grossAmount: row.gross_amount,
    paymentTermSnapshot: row.payment_term_snapshot || {},
    threeWayMatchPayload: row.three_way_match_payload || {},
    status: row.status,
    apInvoiceReference: row.ap_invoice_reference || null,
    matchedAt: row.matched_at || null,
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

module.exports = {
  assertMakerCheckerSoD,
  computePurchaseLineTotals,
  computePurchaseOrderTotals,
  computeRequisitionTotals,
  addDaysToIsoDate,
  buildPaymentTermSnapshot,
  evaluateReceiptLineProgress,
  computePoFulfillmentStatus,
  computeCommitmentProgress,
  computeReturnLineBounds,
  serializeRequisition,
  serializePurchaseOrder,
  serializeGoodsReceipt,
  serializePurchaseReturn,
  serializeCommitment,
  serializeApHandoff,
  serializeDocumentEvent
};
