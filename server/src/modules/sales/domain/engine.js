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
      message:
        'Missing sales.price.override permission to override catalog selling price.'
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

module.exports = {
  assertMakerCheckerSoD,
  computeSalesLinePricing,
  computeSalesDocumentTotals,
  assertPriceAndDiscountPermissions
};
