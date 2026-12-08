'use strict';

const crypto = require('crypto');
const { toDecimal, formatMoney, formatQuantity } = require('@platform/shared');
const { BusinessRuleError, ValidationError } = require('../../../utils/errors');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const STOCK_ELIGIBLE_PRODUCT_TYPES = new Set([
  'STOCK_ITEM',
  'RAW_MATERIAL',
  'FINISHED_GOOD',
  'BUNDLE',
  'KIT',
  'ASSET'
]);

const SCOPE_PRECEDENCE = Object.freeze({
  LOCATION: 4,
  BRANCH: 3,
  COMPANY: 2,
  ORGANIZATION: 1
});

function toIsoDateOnly(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError('Invalid timestamp supplied.');
  }
  return d.toISOString().slice(0, 10);
}

function stableSortStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSortStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSortStringify(value[k])}`).join(',')}}`;
}

function hashRequestPayload(operationType, payload) {
  return crypto
    .createHash('sha256')
    .update(`${operationType}:${stableSortStringify(payload)}`)
    .digest('hex');
}

function resolveTrackingKey({ batchNumber = null, serialNumber = null } = {}) {
  const parts = [];
  if (batchNumber) {
    parts.push(`BATCH:${String(batchNumber).trim()}`);
  }
  if (serialNumber) {
    parts.push(`SERIAL:${String(serialNumber).trim()}`);
  }
  return parts.length > 0 ? parts.join('|').slice(0, 160) : 'STANDARD';
}

function sortBalanceKeys(items) {
  const dedup = new Map();
  for (const item of items) {
    const variantKey = item.variantId || ZERO_UUID;
    const trackingKey = item.trackingKey || 'STANDARD';
    const composite = `${item.locationId}|${item.productId}|${variantKey}|${trackingKey}`;
    if (!dedup.has(composite)) {
      dedup.set(composite, {
        composite,
        locationId: item.locationId,
        productId: item.productId,
        variantId: item.variantId || null,
        trackingKey,
        batchNumber: item.batchNumber || null,
        serialNumber: item.serialNumber || null,
        expiryDate: item.expiryDate || null,
        baseUomId: item.baseUomId
      });
    }
  }
  return Array.from(dedup.values()).sort((a, b) => a.composite.localeCompare(b.composite));
}

function assertProductStockEligible(product, lineInput, policy) {
  if (!product) {
    throw new BusinessRuleError('Product was not found in active organization.');
  }
  if (product.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Product "${product.sku}" is ${product.status}; only ACTIVE products may transact inventory.`
    );
  }
  if (!STOCK_ELIGIBLE_PRODUCT_TYPES.has(product.product_type)) {
    throw new BusinessRuleError(
      `Product "${product.sku}" has type "${product.product_type}" which does not track physical stock movements.`
    );
  }

  const invCfg =
    product.inventory_config && typeof product.inventory_config === 'object'
      ? product.inventory_config
      : {};
  const allowFractional =
    typeof invCfg.allowFractional === 'boolean'
      ? invCfg.allowFractional
      : Boolean(policy?.defaultAllowFractional ?? true);

  const qtyDec = toDecimal(lineInput.quantity);
  if (!allowFractional && !qtyDec.isInteger()) {
    throw new BusinessRuleError(
      `Product "${product.sku}" enforces integer quantities; fractional quantity "${lineInput.quantity}" rejected.`
    );
  }

  const trackingType = product.tracking_type || 'NONE';
  const hasBatch = Boolean(lineInput.batchNumber && String(lineInput.batchNumber).trim());
  const serials = Array.isArray(lineInput.serialNumbers)
    ? lineInput.serialNumbers.map((s) => String(s).trim()).filter(Boolean)
    : [];

  if ((trackingType === 'BATCH' || trackingType === 'BOTH') && !hasBatch) {
    throw new BusinessRuleError(`Product "${product.sku}" requires a batchNumber.`);
  }
  if (trackingType === 'SERIAL' || trackingType === 'BOTH') {
    if (serials.length === 0) {
      throw new BusinessRuleError(
        `Product "${product.sku}" requires serialNumbers matching transaction quantity.`
      );
    }
    if (new Set(serials).size !== serials.length) {
      throw new ValidationError(`Duplicate serial numbers provided for product "${product.sku}".`);
    }
  }
}

function resolveUomConversion({
  enteredQuantity,
  enteredUomId,
  productBaseUomId,
  conversions = []
}) {
  const qtyDec = toDecimal(enteredQuantity);
  if (!qtyDec.isPositive()) {
    throw new ValidationError('Entered quantity must be strictly greater than zero.');
  }

  const targetEnteredUomId = enteredUomId || productBaseUomId;
  if (targetEnteredUomId === productBaseUomId) {
    const formatted = formatQuantity(qtyDec);
    if (toDecimal(formatted).lte(0)) {
      throw new BusinessRuleError('Quantity rounds to zero under 4-decimal scale.');
    }
    return {
      enteredUomId: targetEnteredUomId,
      baseUomId: productBaseUomId,
      conversionFactor: '1.000000',
      enteredQuantity: formatted,
      baseQuantity: formatted
    };
  }

  const direct = conversions.find(
    (c) =>
      c.status === 'ACTIVE' &&
      c.from_uom_id === targetEnteredUomId &&
      c.to_uom_id === productBaseUomId
  );

  let factorDec = null;
  if (direct) {
    factorDec = toDecimal(direct.conversion_factor);
  } else {
    const inverse = conversions.find(
      (c) =>
        c.status === 'ACTIVE' &&
        c.from_uom_id === productBaseUomId &&
        c.to_uom_id === targetEnteredUomId
    );
    if (inverse) {
      const invDec = toDecimal(inverse.conversion_factor);
      if (invDec.lte(0)) {
        throw new BusinessRuleError('Invalid zero conversion factor detected.');
      }
      factorDec = toDecimal(1).dividedBy(invDec);
    }
  }

  if (!factorDec || factorDec.lte(0)) {
    throw new BusinessRuleError(
      'No active UOM conversion exists between the entered UOM and product base UOM.'
    );
  }

  const baseQtyDec = qtyDec.times(factorDec);
  const baseQtyFormatted = formatQuantity(baseQtyDec);
  if (toDecimal(baseQtyFormatted).lte(0)) {
    throw new BusinessRuleError('Converted base quantity underflows minimum precision (0.0001).');
  }

  return {
    enteredUomId: targetEnteredUomId,
    baseUomId: productBaseUomId,
    conversionFactor: factorDec.toFixed(6),
    enteredQuantity: formatQuantity(qtyDec),
    baseQuantity: baseQtyFormatted
  };
}

function resolveEffectiveInventoryPolicy({
  scopedPolicies = [],
  configAllowNegativeStock = false,
  companyId = null,
  branchId = null,
  locationId = null
}) {
  const candidates = scopedPolicies.filter((row) => {
    if (row.scope_type === 'ORGANIZATION') return true;
    if (row.scope_type === 'COMPANY') return Boolean(companyId && row.scope_id === companyId);
    if (row.scope_type === 'BRANCH') return Boolean(branchId && row.scope_id === branchId);
    if (row.scope_type === 'LOCATION') return Boolean(locationId && row.scope_id === locationId);
    return false;
  });

  candidates.sort(
    (a, b) => (SCOPE_PRECEDENCE[b.scope_type] || 0) - (SCOPE_PRECEDENCE[a.scope_type] || 0)
  );

  const selected = candidates[0] || null;
  if (!selected) {
    return {
      resolvedFromScope: 'DEFAULT',
      scopeId: null,
      allowNegativeStock: Boolean(configAllowNegativeStock),
      allowBackdating: true,
      maxBackdateDays: 30,
      allowFuturePosting: false,
      requireAdjustmentApproval: true,
      strictPeriodLock: true,
      defaultAllowFractional: true
    };
  }

  return {
    resolvedFromScope: selected.scope_type,
    scopeId: selected.scope_id || null,
    allowNegativeStock: Boolean(selected.allow_negative_stock),
    allowBackdating: Boolean(selected.allow_backdating),
    maxBackdateDays:
      selected.max_backdate_days !== null && selected.max_backdate_days !== undefined
        ? Number(selected.max_backdate_days)
        : null,
    allowFuturePosting: Boolean(selected.allow_future_posting),
    requireAdjustmentApproval: Boolean(selected.require_adjustment_approval),
    strictPeriodLock: Boolean(selected.strict_period_lock),
    defaultAllowFractional: Boolean(selected.default_allow_fractional)
  };
}

function assertPostingDatePermitted({
  effectiveAt,
  now = new Date(),
  policy,
  periodLocks = [],
  fiscalYears = [],
  scopeContext = {},
  isReversal = false
}) {
  const effectiveDateObj = effectiveAt ? new Date(effectiveAt) : new Date(now);
  if (Number.isNaN(effectiveDateObj.getTime())) {
    throw new ValidationError('effectiveAt must be a valid ISO-8601 date-time string.');
  }

  const effectiveDate = toIsoDateOnly(effectiveDateObj);
  const todayDate = toIsoDateOnly(now);

  if (effectiveDate > todayDate && !policy.allowFuturePosting) {
    throw new BusinessRuleError(
      `Future-dated inventory posting (${effectiveDate}) is blocked by inventory policy.`
    );
  }

  if (effectiveDate < todayDate) {
    if (!policy.allowBackdating) {
      throw new BusinessRuleError(
        `Backdated inventory posting (${effectiveDate}) is disabled by inventory policy.`
      );
    }
    const diffMs =
      new Date(`${todayDate}T00:00:00Z`).getTime() -
      new Date(`${effectiveDate}T00:00:00Z`).getTime();
    const diffDays = Math.floor(diffMs / 86400000);
    if (policy.maxBackdateDays !== null && diffDays > policy.maxBackdateDays) {
      throw new BusinessRuleError(
        `Backdated posting of ${diffDays} day(s) exceeds maximum allowed backdate window (${policy.maxBackdateDays} days).`
      );
    }
  }

  for (const fy of fiscalYears) {
    const startStr =
      fy.start_date instanceof Date
        ? toIsoDateOnly(fy.start_date)
        : String(fy.start_date).slice(0, 10);
    const endStr =
      fy.end_date instanceof Date ? toIsoDateOnly(fy.end_date) : String(fy.end_date).slice(0, 10);
    if (
      effectiveDate >= startStr &&
      effectiveDate <= endStr &&
      (fy.status === 'CLOSED' || fy.status === 'LOCKED')
    ) {
      throw new BusinessRuleError(
        `Posting date ${effectiveDate} falls inside ${fy.status} fiscal year "${fy.code}".`
      );
    }
  }

  for (const lock of periodLocks) {
    if (lock.lock_status === 'OPEN') continue;
    const lockScopeMatches =
      lock.scope_type === 'ORGANIZATION' ||
      (lock.scope_type === 'COMPANY' &&
        scopeContext.companyId &&
        lock.scope_id === scopeContext.companyId) ||
      (lock.scope_type === 'BRANCH' &&
        scopeContext.branchId &&
        lock.scope_id === scopeContext.branchId) ||
      (lock.scope_type === 'LOCATION' &&
        scopeContext.locationId &&
        lock.scope_id === scopeContext.locationId);
    if (!lockScopeMatches) continue;

    const startStr =
      lock.start_date instanceof Date
        ? toIsoDateOnly(lock.start_date)
        : String(lock.start_date).slice(0, 10);
    const endStr =
      lock.end_date instanceof Date
        ? toIsoDateOnly(lock.end_date)
        : String(lock.end_date).slice(0, 10);
    if (effectiveDate >= startStr && effectiveDate <= endStr) {
      if (isReversal && lock.allow_reversal_into_locked) {
        continue;
      }
      if (lock.lock_status === 'LOCKED' || policy.strictPeriodLock) {
        throw new BusinessRuleError(
          `Posting date ${effectiveDate} is blocked by ${lock.lock_status} inventory period "${lock.period_name}".`
        );
      }
    }
  }

  return effectiveDateObj.toISOString();
}

function computeWeightedAverageCost({
  currentOnHandQty,
  currentValuationCost,
  incomingBaseQty,
  incomingUnitCost
}) {
  const onHandDec = toDecimal(currentOnHandQty || '0');
  const currentCostDec = toDecimal(currentValuationCost || '0');
  const qtyDec = toDecimal(incomingBaseQty);
  const unitCostDec = toDecimal(incomingUnitCost || '0');

  if (onHandDec.lte(0)) {
    return unitCostDec.gt(0) ? formatMoney(unitCostDec) : formatMoney(currentCostDec);
  }

  const nextQty = onHandDec.plus(qtyDec);
  if (nextQty.lte(0)) {
    return formatMoney(currentCostDec);
  }

  const totalValue = onHandDec.times(currentCostDec).plus(qtyDec.times(unitCostDec));
  return formatMoney(totalValue.dividedBy(nextQty));
}

function assertAvailabilityForDeduction({
  currentOnHandQty,
  currentReservedQty,
  deductBaseQty,
  releasingReservedQty = '0.0000',
  allowNegativeStock = false,
  contextLabel = 'stock item'
}) {
  const onHandDec = toDecimal(currentOnHandQty || '0');
  const reservedDec = toDecimal(currentReservedQty || '0');
  const deductDec = toDecimal(deductBaseQty);
  const releaseDec = toDecimal(releasingReservedQty || '0');

  const nextOnHand = onHandDec.minus(deductDec);
  const nextReserved = reservedDec.minus(releaseDec);
  if (nextReserved.lt(0)) {
    throw new BusinessRuleError(
      `Reservation release (${formatQuantity(releaseDec)}) exceeds reserved quantity (${formatQuantity(reservedDec)}) for ${contextLabel}.`
    );
  }

  const nextAvailable = nextOnHand.minus(nextReserved);

  if (!allowNegativeStock) {
    if (nextOnHand.lt(0)) {
      throw new BusinessRuleError(
        `Insufficient on-hand stock for ${contextLabel}: requested ${formatQuantity(deductDec)}, on hand ${formatQuantity(onHandDec)}.`
      );
    }
    if (nextAvailable.lt(0)) {
      const currentlyAvailable = onHandDec.minus(reservedDec);
      throw new BusinessRuleError(
        `Insufficient available stock for ${contextLabel} (active reservations committed): requested ${formatQuantity(deductDec)}, available ${formatQuantity(currentlyAvailable)}.`
      );
    }
  }

  return {
    nextOnHandQty: formatQuantity(nextOnHand),
    nextReservedQty: formatQuantity(nextReserved),
    nextAvailableQty: formatQuantity(nextAvailable)
  };
}

function serializePolicy(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    scopeType: row.scope_type,
    scopeId: row.scope_id || null,
    allowNegativeStock: Boolean(row.allow_negative_stock),
    allowBackdating: Boolean(row.allow_backdating),
    maxBackdateDays:
      row.max_backdate_days !== null && row.max_backdate_days !== undefined
        ? Number(row.max_backdate_days)
        : null,
    allowFuturePosting: Boolean(row.allow_future_posting),
    requireAdjustmentApproval: Boolean(row.require_adjustment_approval),
    strictPeriodLock: Boolean(row.strict_period_lock),
    defaultAllowFractional: Boolean(row.default_allow_fractional),
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializePeriodLock(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    scopeType: row.scope_type,
    scopeId: row.scope_id || null,
    periodName: row.period_name,
    startDate:
      row.start_date instanceof Date
        ? toIsoDateOnly(row.start_date)
        : String(row.start_date).slice(0, 10),
    endDate:
      row.end_date instanceof Date
        ? toIsoDateOnly(row.end_date)
        : String(row.end_date).slice(0, 10),
    lockStatus: row.lock_status,
    allowReversalIntoLocked: Boolean(row.allow_reversal_into_locked),
    reason: row.reason || null,
    lockedBy: row.locked_by || null,
    lockedAt: row.locked_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeBalance(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    locationId: row.location_id,
    locationCode: row.location_code || null,
    locationName: row.location_name || null,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    variantSku: row.variant_sku || null,
    trackingKey: row.tracking_key,
    batchNumber: row.batch_number || null,
    serialNumber: row.serial_number || null,
    expiryDate: row.expiry_date || null,
    baseUomId: row.base_uom_id,
    baseUomCode: row.base_uom_code || null,
    onHandQty: row.on_hand_qty,
    reservedQty: row.reserved_qty,
    availableQty: row.available_qty,
    valuationCost: row.valuation_cost,
    lastMovementId: row.last_movement_id || null,
    lastMovementAt: row.last_movement_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeMovement(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    transactionId: row.transaction_id,
    transactionNumber: row.transaction_number || null,
    transactionLineId: row.transaction_line_id,
    sequenceNo: Number(row.sequence_no),
    movementType: row.movement_type,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    locationId: row.location_id,
    locationCode: row.location_code || null,
    locationName: row.location_name || null,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    trackingKey: row.tracking_key,
    batchNumber: row.batch_number || null,
    serialNumber: row.serial_number || null,
    expiryDate: row.expiry_date || null,
    enteredQuantity: row.entered_quantity,
    enteredUomId: row.entered_uom_id,
    enteredUomCode: row.entered_uom_code || null,
    conversionFactor: row.conversion_factor,
    baseUomId: row.base_uom_id,
    baseUomCode: row.base_uom_code || null,
    quantityDelta: row.quantity_delta,
    balanceBefore: row.balance_before,
    balanceAfter: row.balance_after,
    unitCost: row.unit_cost,
    totalCostDelta: row.total_cost_delta,
    effectiveAt: row.effective_at,
    postedAt: row.posted_at,
    reversedMovementId: row.reversed_movement_id || null,
    isReversed: Boolean(row.is_reversed),
    createdBy: row.created_by || null,
    createdAt: row.created_at
  };
}

function serializeTransactionLine(row) {
  return {
    id: row.id,
    transactionId: row.transaction_id,
    lineNumber: Number(row.line_number),
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    sourceLocationId: row.source_location_id || null,
    destinationLocationId: row.destination_location_id || null,
    enteredQuantity: row.entered_quantity,
    enteredUomId: row.entered_uom_id,
    conversionFactor: row.conversion_factor,
    baseQuantity: row.base_quantity,
    baseUomId: row.base_uom_id,
    directionSign: Number(row.direction_sign),
    unitCost: row.unit_cost,
    totalCost: row.total_cost,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    expiryDate: row.expiry_date || null,
    reservationId: row.reservation_id || null,
    notes: row.notes || null
  };
}

function serializeTransaction(row, lines = [], movements = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    transactionNumber: row.transaction_number,
    transactionType: row.transaction_type,
    status: row.status,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    sourceLocationId: row.source_location_id || null,
    sourceLocationName: row.source_location_name || null,
    destinationLocationId: row.destination_location_id || null,
    destinationLocationName: row.destination_location_name || null,
    effectiveAt: row.effective_at,
    postedAt: row.posted_at || null,
    referenceType: row.reference_type || null,
    referenceId: row.reference_id || null,
    referenceCode: row.reference_code || null,
    reasonCode: row.reason_code || null,
    notes: row.notes || null,
    idempotencyKey: row.idempotency_key || null,
    reversedTransactionId: row.reversed_transaction_id || null,
    reversedByTransactionId: row.reversed_by_transaction_id || null,
    reversalReason: row.reversal_reason || null,
    createdBy: row.created_by || null,
    submittedBy: row.submitted_by || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    rejectedBy: row.rejected_by || null,
    rejectedAt: row.rejected_at || null,
    rejectionReason: row.rejection_reason || null,
    postedBy: row.posted_by || null,
    metadata: row.metadata || {},
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeTransactionLine),
    movements: movements.map(serializeMovement)
  };
}

function serializeReservation(row) {
  if (!row) return null;
  const reserved = toDecimal(row.reserved_base_qty);
  const fulfilled = toDecimal(row.fulfilled_base_qty || '0');
  const released = toDecimal(row.released_base_qty || '0');
  const remaining = formatQuantity(reserved.minus(fulfilled).minus(released));
  return {
    id: row.id,
    organizationId: row.organization_id,
    reservationNumber: row.reservation_number,
    locationId: row.location_id,
    locationCode: row.location_code || null,
    locationName: row.location_name || null,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    trackingKey: row.tracking_key,
    enteredQuantity: row.entered_quantity,
    enteredUomId: row.entered_uom_id,
    conversionFactor: row.conversion_factor,
    baseUomId: row.base_uom_id,
    reservedBaseQty: row.reserved_base_qty,
    fulfilledBaseQty: row.fulfilled_base_qty,
    releasedBaseQty: row.released_base_qty,
    remainingBaseQty: remaining,
    status: row.status,
    referenceType: row.reference_type || null,
    referenceId: row.reference_id || null,
    referenceCode: row.reference_code || null,
    expiresAt: row.expires_at || null,
    notes: row.notes || null,
    createdBy: row.created_by || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeReconciliationRun(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    status: row.status,
    totalBalancesChecked: Number(row.total_balances_checked),
    discrepancyCount: Number(row.discrepancy_count),
    discrepancies: Array.isArray(row.discrepancies_json) ? row.discrepancies_json : [],
    repaired: Boolean(row.repaired),
    executedBy: row.executed_by || null,
    createdAt: row.created_at
  };
}

module.exports = {
  ZERO_UUID,
  STOCK_ELIGIBLE_PRODUCT_TYPES,
  toIsoDateOnly,
  hashRequestPayload,
  resolveTrackingKey,
  sortBalanceKeys,
  assertProductStockEligible,
  resolveUomConversion,
  resolveEffectiveInventoryPolicy,
  assertPostingDatePermitted,
  computeWeightedAverageCost,
  assertAvailabilityForDeduction,
  serializePolicy,
  serializePeriodLock,
  serializeBalance,
  serializeMovement,
  serializeTransactionLine,
  serializeTransaction,
  serializeReservation,
  serializeReconciliationRun
};
