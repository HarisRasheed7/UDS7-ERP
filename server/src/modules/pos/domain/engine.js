'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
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
      message: `Segregation of Duties violation: cashier cannot ${actionLabel} their own record.`
    });
  }
}

function computePosLinePricing({
  quantity,
  listUnitPrice = '0.0000',
  unitPrice = null,
  discountPct = '0.0000',
  taxRatePct = '0.0000',
  taxExempt = false
}) {
  const qty = toDecimal(quantity);
  const catalogPrice = toDecimal(listUnitPrice || '0');
  const effectivePrice =
    unitPrice !== undefined && unitPrice !== null ? toDecimal(unitPrice) : catalogPrice;
  const discPct = toDecimal(discountPct || '0');
  const rawTaxPct = taxExempt ? toDecimal('0') : toDecimal(taxRatePct || '0');

  if (qty.lte(0)) {
    throw new BusinessRuleError('POS line quantity must be greater than zero.');
  }
  if (effectivePrice.lt(0) || catalogPrice.lt(0)) {
    throw new BusinessRuleError('POS unit selling price cannot be negative.');
  }
  if (discPct.lt(0) || discPct.gt(100)) {
    throw new BusinessRuleError('POS discount percentage must be between 0 and 100.');
  }
  if (rawTaxPct.lt(0) || rawTaxPct.gt(100)) {
    throw new BusinessRuleError('POS tax rate percentage must be between 0 and 100.');
  }

  const priceOverridden =
    unitPrice !== undefined && unitPrice !== null && !effectivePrice.eq(catalogPrice);

  const lineSubtotal = formatMoney(qty.times(effectivePrice));
  const lineDiscountAmount = formatMoney(toDecimal(lineSubtotal).times(discPct).dividedBy(100));
  const taxableAmount = toDecimal(lineSubtotal).minus(toDecimal(lineDiscountAmount));
  const lineTaxAmount = formatMoney(taxableAmount.times(rawTaxPct).dividedBy(100));
  const lineTotal = addMoney(formatMoney(taxableAmount), lineTaxAmount);

  return {
    quantity: formatQuantity(qty),
    listUnitPrice: formatMoney(catalogPrice),
    unitPrice: formatMoney(effectivePrice),
    priceOverridden,
    discountPct: discPct.toFixed(4),
    taxRatePct: rawTaxPct.toFixed(4),
    lineSubtotal,
    lineDiscountAmount,
    lineTaxAmount,
    lineTotal
  };
}

function computePosTotals(computedLines) {
  let subtotal = toDecimal('0');
  let discount = toDecimal('0');
  let tax = toDecimal('0');
  let total = toDecimal('0');

  for (const line of computedLines) {
    subtotal = subtotal.plus(toDecimal(line.lineSubtotal || '0'));
    discount = discount.plus(toDecimal(line.lineDiscountAmount || '0'));
    tax = tax.plus(toDecimal(line.lineTaxAmount || '0'));
    total = total.plus(toDecimal(line.lineTotal || '0'));
  }

  return {
    subtotalAmount: formatMoney(subtotal),
    discountAmount: formatMoney(discount),
    taxAmount: formatMoney(tax),
    totalAmount: formatMoney(total)
  };
}

function assertPosPricingPermissions({
  computedLines,
  taxExempt = false,
  taxExemptReason = null,
  hasPriceOverridePermission,
  hasDiscountPermission,
  hasTaxExemptPermission
}) {
  if (taxExempt && !hasTaxExemptPermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing pos.sale.tax_exempt permission to apply tax exemption.'
    });
  }
  if (taxExempt && (!taxExemptReason || String(taxExemptReason).trim().length < 2)) {
    throw new BusinessRuleError('Tax-exempt POS transactions require an exemption reason.');
  }

  const anyOverridden = computedLines.some((l) => l.priceOverridden);
  if (anyOverridden && !hasPriceOverridePermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing pos.sale.price_override permission to override item prices.'
    });
  }

  const anyDiscounted = computedLines.some((l) => toDecimal(l.discountPct || '0').gt(0));
  if (anyDiscounted && !hasDiscountPermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing pos.sale.discount permission to apply discounts at POS.'
    });
  }
}

/**
 * Validates split payment tenders against total due.
 * Non-cash tenders apply strictly up to remaining balance; CASH tenders can over-tender and yield change due.
 */
function allocateSplitPayments({ totalDueAmount, payments }) {
  const totalDue = toDecimal(totalDueAmount || '0');
  if (!Array.isArray(payments) || payments.length === 0) {
    throw new BusinessRuleError('At least one payment tender is required for POS checkout.');
  }

  let nonCashSum = toDecimal('0');
  let cashTendered = toDecimal('0');
  let onAccountAmount = toDecimal('0');

  for (const p of payments) {
    const amt = toDecimal(p.tenderedAmount || '0');
    if (amt.lte(0)) {
      throw new BusinessRuleError(
        `Payment tender for ${p.paymentMethod} must be greater than zero.`
      );
    }
    if (p.paymentMethod === 'CASH') {
      cashTendered = cashTendered.plus(amt);
    } else {
      nonCashSum = nonCashSum.plus(amt);
      if (p.paymentMethod === 'ON_ACCOUNT') {
        onAccountAmount = onAccountAmount.plus(amt);
      }
    }
  }

  if (nonCashSum.gt(totalDue)) {
    throw new BusinessRuleError(
      `Non-cash tenders (${formatMoney(nonCashSum)}) cannot exceed total due (${formatMoney(totalDue)}).`
    );
  }

  const totalTendered = nonCashSum.plus(cashTendered);
  if (totalTendered.lt(totalDue)) {
    throw new BusinessRuleError(
      `Insufficient tender: due ${formatMoney(totalDue)}, tendered ${formatMoney(totalTendered)}.`
    );
  }

  let remaining = totalDue;
  const allocated = [];

  for (const p of payments) {
    const tendered = toDecimal(p.tenderedAmount);
    if (p.paymentMethod !== 'CASH') {
      remaining = remaining.minus(tendered);
      allocated.push({
        paymentMethod: p.paymentMethod,
        amount: formatMoney(tendered),
        tenderedAmount: formatMoney(tendered),
        changeAmount: '0.0000',
        externalReference: p.externalReference || null,
        tokenLast4: p.tokenLast4 || null
      });
    }
  }

  let totalChangeDue = toDecimal('0');
  let netCashDelta = toDecimal('0');

  for (const p of payments) {
    const tendered = toDecimal(p.tenderedAmount);
    if (p.paymentMethod === 'CASH') {
      const applied = tendered.lte(remaining) ? tendered : remaining;
      const change = tendered.minus(applied);
      remaining = remaining.minus(applied);
      totalChangeDue = totalChangeDue.plus(change);
      netCashDelta = netCashDelta.plus(applied);

      allocated.push({
        paymentMethod: 'CASH',
        amount: formatMoney(applied),
        tenderedAmount: formatMoney(tendered),
        changeAmount: formatMoney(change),
        externalReference: p.externalReference || null,
        tokenLast4: null
      });
    }
  }

  return {
    payments: allocated,
    paidAmount: formatMoney(totalDue),
    tenderedTotalAmount: formatMoney(totalTendered),
    changeDueAmount: formatMoney(totalChangeDue),
    netCashDelta: formatMoney(netCashDelta),
    onAccountAmount: formatMoney(onAccountAmount)
  };
}

function assertCustomerOnAccountEligibility({
  customer,
  onAccountAmount = '0.0000',
  openOrderExposureAmount = '0.0000'
}) {
  const onAcct = toDecimal(onAccountAmount || '0');
  if (onAcct.lte(0)) return { checked: false };

  if (!customer) {
    throw new BusinessRuleError(
      'A customer profile must be selected for ON_ACCOUNT credit tender.'
    );
  }
  if (customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Customer "${customer.name}" is ${customer.status} and cannot buy ON_ACCOUNT.`
    );
  }
  if (customer.credit_limit !== null && customer.credit_limit !== undefined) {
    const limit = toDecimal(customer.credit_limit);
    const projected = toDecimal(openOrderExposureAmount || '0').plus(onAcct);
    if (limit.gte(0) && projected.gt(limit)) {
      throw new BusinessRuleError(
        `Customer credit limit exceeded for "${customer.customer_code || customer.name}": limit ${formatMoney(limit)}, projected ${formatMoney(projected)}.`
      );
    }
  }
  return { checked: true };
}

function computeCashMovementDelta({ movementType, amount }) {
  const amt = toDecimal(amount || '0');
  if (amt.lte(0)) {
    throw new BusinessRuleError('Cash movement amount must be positive.');
  }
  if (movementType === 'PAY_IN') {
    return formatMoney(amt);
  }
  return formatMoney(amt.negated());
}

function computeShiftCloseVariance({ expectedCashAmount, countedCashAmount }) {
  const expected = toDecimal(expectedCashAmount || '0');
  const counted = toDecimal(countedCashAmount || '0');
  const variance = counted.minus(expected);
  return {
    expectedCashAmount: formatMoney(expected),
    countedCashAmount: formatMoney(counted),
    cashVarianceAmount: variance.toFixed(4)
  };
}

function planPosRefundLines({ originalLines, requestedLines }) {
  const lineMap = new Map(originalLines.map((l) => [l.id, l]));
  const totalReqByLine = new Map();

  for (const req of requestedLines) {
    const orig = lineMap.get(req.originalLineId);
    if (!orig) {
      throw new BusinessRuleError(
        `Original POS transaction line "${req.originalLineId}" does not belong to this receipt.`
      );
    }
    const qty = toDecimal(req.quantity);
    totalReqByLine.set(orig.id, (totalReqByLine.get(orig.id) || toDecimal('0')).plus(qty));
  }

  for (const [lineId, reqQty] of totalReqByLine.entries()) {
    const orig = lineMap.get(lineId);
    const remaining = toDecimal(orig.quantity).minus(toDecimal(orig.refunded_qty || '0'));
    if (reqQty.gt(remaining)) {
      throw new BusinessRuleError(
        `Refund quantity ${formatQuantity(reqQty)} exceeds refundable remaining quantity ${formatQuantity(remaining)} on line ${orig.line_number}.`
      );
    }
  }

  let totalSubtotal = toDecimal('0');
  let totalDiscount = toDecimal('0');
  let totalTax = toDecimal('0');
  let totalRefund = toDecimal('0');
  const planned = [];

  for (let i = 0; i < requestedLines.length; i += 1) {
    const req = requestedLines[i];
    const orig = lineMap.get(req.originalLineId);
    const qty = toDecimal(req.quantity);
    const origQty = toDecimal(orig.quantity);
    const ratio = qty.dividedBy(origQty);

    const lineSubtotal = formatMoney(toDecimal(orig.line_subtotal).times(ratio));
    const lineDiscountAmount = formatMoney(
      toDecimal(orig.line_discount_amount || '0').times(ratio)
    );
    const lineTaxAmount = formatMoney(toDecimal(orig.line_tax_amount || '0').times(ratio));
    const netAmount = toDecimal(lineSubtotal).minus(toDecimal(lineDiscountAmount));
    const lineTotal = addMoney(formatMoney(netAmount), lineTaxAmount);

    totalSubtotal = totalSubtotal.plus(toDecimal(lineSubtotal));
    totalDiscount = totalDiscount.plus(toDecimal(lineDiscountAmount));
    totalTax = totalTax.plus(toDecimal(lineTaxAmount));
    totalRefund = totalRefund.plus(toDecimal(lineTotal));

    planned.push({
      lineNumber: i + 1,
      originalLineId: orig.id,
      productId: orig.product_id,
      variantId: orig.variant_id || null,
      uomId: orig.uom_id,
      quantity: formatQuantity(qty),
      listUnitPrice: orig.list_unit_price,
      unitPrice: orig.unit_price,
      priceOverridden: Boolean(orig.price_overridden),
      discountPct: orig.discount_pct,
      taxRatePct: orig.tax_rate_pct,
      lineSubtotal,
      lineDiscountAmount,
      lineTaxAmount,
      lineTotal
    });
  }

  return {
    lines: planned,
    subtotalAmount: formatMoney(totalSubtotal),
    discountAmount: formatMoney(totalDiscount),
    taxAmount: formatMoney(totalTax),
    totalAmount: formatMoney(totalRefund)
  };
}

function negateMoney(val) {
  const dec = toDecimal(val || '0');
  if (dec.eq(0)) return '0.0000';
  return dec.negated().toFixed(4);
}

function buildReceiptPayload({ register, session, transaction, lines, payments, customer = null }) {
  return {
    formatVersion: 'pos-receipt-v1',
    headerText: register?.receipt_header || null,
    footerText: register?.receipt_footer || null,
    registerCode: register?.register_code || null,
    registerName: register?.name || null,
    sessionNumber: session?.session_number || null,
    transactionNumber: transaction.transaction_number,
    transactionType: transaction.transaction_type,
    postedAt: transaction.posted_at,
    customer: customer
      ? { id: customer.id, customerCode: customer.customer_code, name: customer.name }
      : null,
    taxExempt: Boolean(transaction.tax_exempt),
    taxExemptReason: transaction.tax_exempt_reason || null,
    subtotalAmount: transaction.subtotal_amount,
    discountAmount: transaction.discount_amount,
    taxAmount: transaction.tax_amount,
    totalAmount: transaction.total_amount,
    paidAmount: transaction.paid_amount,
    changeDueAmount: transaction.change_due_amount,
    currencyCode: transaction.currency_code,
    items: lines.map((l) => ({
      lineNumber: l.line_number,
      productId: l.product_id,
      sku: l.product_sku || null,
      name: l.product_name || null,
      quantity: l.quantity,
      unitPrice: l.unit_price,
      discountPct: l.discount_pct,
      taxRatePct: l.tax_rate_pct,
      lineTotal: l.line_total
    })),
    tenders: payments.map((p) => ({
      paymentMethod: p.payment_method,
      amount: p.amount,
      tenderedAmount: p.tendered_amount,
      changeAmount: p.change_amount,
      tokenLast4: p.token_last4 || null,
      externalReference: p.external_reference || null
    }))
  };
}

function buildFinancialHandoffPayload({ handoffType, transaction = null, session, payments = [] }) {
  return {
    contractVersion: 'pos-accounting-v1',
    handoffType,
    sessionNumber: session.session_number,
    registerId: session.register_id,
    transactionNumber: transaction?.transaction_number || null,
    transactionType: transaction?.transaction_type || null,
    inventoryTxId: transaction?.inventory_tx_id || null,
    tenderBreakdown: payments.map((p) => ({
      method: p.payment_method,
      amount: p.amount
    })),
    sessionTotals: {
      openingFloat: session.opening_float,
      expectedCashAmount: session.expected_cash_amount,
      countedCashAmount: session.counted_cash_amount,
      cashVarianceAmount: session.cash_variance_amount,
      totalSalesGross: session.total_sales_gross,
      totalRefundsGross: session.total_refunds_gross
    }
  };
}

function serializeRegister(row) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    locationId: row.location_id,
    locationCode: row.location_code || null,
    warehouseId: row.warehouse_id || null,
    warehouseCode: row.warehouse_code || null,
    registerCode: row.register_code,
    name: row.name,
    currencyCode: row.currency_code,
    defaultOpeningFloat: row.default_opening_float,
    requireCustomer: Boolean(row.require_customer),
    allowOfflineMode: Boolean(row.allow_offline_mode),
    receiptHeader: row.receipt_header || null,
    receiptFooter: row.receipt_footer || null,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeCashMovement(row) {
  return {
    id: row.id,
    sessionId: row.session_id,
    registerId: row.register_id,
    movementType: row.movement_type,
    amount: row.amount,
    reason: row.reason,
    performedBy: row.performed_by || null,
    occurredAt: row.occurred_at
  };
}

function serializeSession(row, movements = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    registerId: row.register_id,
    registerCode: row.register_code || null,
    registerName: row.register_name || null,
    sessionNumber: row.session_number,
    cashierUserId: row.cashier_user_id,
    status: row.status,
    openingFloat: row.opening_float,
    expectedCashAmount: row.expected_cash_amount,
    countedCashAmount: row.counted_cash_amount ?? null,
    cashVarianceAmount: row.cash_variance_amount ?? null,
    totalSalesGross: row.total_sales_gross,
    totalRefundsGross: row.total_refunds_gross,
    openedAt: row.opened_at,
    closedAt: row.closed_at || null,
    closedBy: row.closed_by || null,
    reconciledAt: row.reconciled_at || null,
    reconciledBy: row.reconciled_by || null,
    openNotes: row.open_notes || null,
    closeNotes: row.close_notes || null,
    reconciliationNotes: row.reconciliation_notes || null,
    version: row.version,
    cashMovements: movements.map(serializeCashMovement)
  };
}

function serializeCartLine(row) {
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
    priceOverridden: Boolean(row.price_overridden),
    discountPct: row.discount_pct,
    taxRatePct: row.tax_rate_pct,
    notes: row.notes || null
  };
}

function serializeCart(row, lines = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    registerId: row.register_id,
    sessionId: row.session_id || null,
    customerId: row.customer_id || null,
    customerName: row.customer_name || null,
    cartNumber: row.cart_number,
    status: row.status,
    taxExempt: Boolean(row.tax_exempt),
    taxExemptReason: row.tax_exempt_reason || null,
    notes: row.notes || null,
    version: row.version,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeCartLine)
  };
}

function serializeTransactionLine(row) {
  return {
    id: row.id,
    lineNumber: row.line_number,
    originalLineId: row.original_line_id || null,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    quantity: row.quantity,
    refundedQty: row.refunded_qty,
    listUnitPrice: row.list_unit_price,
    unitPrice: row.unit_price,
    priceOverridden: Boolean(row.price_overridden),
    discountPct: row.discount_pct,
    taxRatePct: row.tax_rate_pct,
    lineSubtotal: row.line_subtotal,
    lineDiscountAmount: row.line_discount_amount,
    lineTaxAmount: row.line_tax_amount,
    lineTotal: row.line_total
  };
}

function serializePayment(row) {
  return {
    id: row.id,
    paymentMethod: row.payment_method,
    amount: row.amount,
    tenderedAmount: row.tendered_amount,
    changeAmount: row.change_amount,
    externalReference: row.external_reference || null,
    tokenLast4: row.token_last4 || null,
    status: row.status
  };
}

function serializeFinancialHandoff(row) {
  return {
    id: row.id,
    handoffNumber: row.handoff_number,
    handoffType: row.handoff_type,
    posTransactionId: row.pos_transaction_id || null,
    posSessionId: row.pos_session_id,
    currencyCode: row.currency_code,
    netAmount: row.net_amount,
    taxAmount: row.tax_amount,
    grossAmount: row.gross_amount,
    payload: row.payload || {},
    status: row.status,
    createdAt: row.created_at
  };
}

function serializeTransaction(row, lines = [], payments = [], handoff = null) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    registerId: row.register_id,
    registerCode: row.register_code || null,
    sessionId: row.session_id,
    sessionNumber: row.session_number || null,
    customerId: row.customer_id || null,
    customerName: row.customer_name || null,
    originalTransactionId: row.original_transaction_id || null,
    sourceCartId: row.source_cart_id || null,
    transactionNumber: row.transaction_number,
    transactionType: row.transaction_type,
    status: row.status,
    taxExempt: Boolean(row.tax_exempt),
    taxExemptReason: row.tax_exempt_reason || null,
    subtotalAmount: row.subtotal_amount,
    discountAmount: row.discount_amount,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    paidAmount: row.paid_amount,
    changeDueAmount: row.change_due_amount,
    currencyCode: row.currency_code,
    inventoryTxId: row.inventory_tx_id || null,
    offlineLocalId: row.offline_local_id || null,
    receiptPayload: row.receipt_payload || {},
    cashierUserId: row.cashier_user_id || null,
    voidReason: row.void_reason || null,
    voidedBy: row.voided_by || null,
    voidedAt: row.voided_at || null,
    postedAt: row.posted_at,
    version: row.version,
    lines: lines.map(serializeTransactionLine),
    payments: payments.map(serializePayment),
    financialHandoff: handoff ? serializeFinancialHandoff(handoff) : null
  };
}

function serializeAuditEvent(row) {
  return {
    id: row.id,
    sequenceNo: Number(row.sequence_no),
    entityType: row.entity_type,
    entityId: row.entity_id,
    documentNumber: row.document_number,
    eventType: row.event_type,
    actorUserId: row.actor_user_id || null,
    summary: row.summary,
    metadata: row.metadata || {},
    occurredAt: row.occurred_at
  };
}

module.exports = {
  assertMakerCheckerSoD,
  computePosLinePricing,
  computePosTotals,
  assertPosPricingPermissions,
  allocateSplitPayments,
  assertCustomerOnAccountEligibility,
  computeCashMovementDelta,
  computeShiftCloseVariance,
  planPosRefundLines,
  negateMoney,
  buildReceiptPayload,
  buildFinancialHandoffPayload,
  serializeRegister,
  serializeSession,
  serializeCashMovement,
  serializeCart,
  serializeTransaction,
  serializePayment,
  serializeFinancialHandoff,
  serializeAuditEvent
};
