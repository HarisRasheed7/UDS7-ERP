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

module.exports = {
  assertMakerCheckerSoD,
  computePosLinePricing,
  computePosTotals,
  assertPosPricingPermissions
};
