'use strict';

const { toDecimal, formatQuantity } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError, ValidationError } = require('../../../utils/errors');

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const SYSTEM_TRANSIT_LOCATION_CODE = 'SYS-IN-TRANSIT';
const BLOCKED_PICK_BIN_LEVELS = new Set(['QUARANTINE', 'DAMAGED']);
const BLOCKED_LOT_STATUSES = new Set(['QUARANTINED', 'RECALLED', 'EXPIRED']);

const CAPABILITY_LABELS = Object.freeze({
  can_view: 'view warehouse data',
  can_manage_bins: 'manage warehouse bins',
  can_putaway: 'receive or put-away stock',
  can_pick: 'pick or issue stock',
  can_transfer_out: 'dispatch outbound transfers',
  can_transfer_in: 'receive inbound transfers',
  can_manage_traceability: 'manage lot/serial traceability'
});

function toIsoDateOnly(input) {
  if (!input) return null;
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input)) {
    return input.slice(0, 10);
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function assertWarehouseOperatorAccess(warehouse, grantRow, capability, { now = new Date() } = {}) {
  if (!warehouse) {
    throw new ForbiddenError('Warehouse access denied.');
  }

  // If restricted access is enabled on the warehouse, user must hold an active, non-expired explicit grant
  if (warehouse.restrict_to_assigned_users) {
    if (!grantRow || grantRow.status !== 'ACTIVE') {
      throw new ForbiddenError(
        `Access denied for restricted warehouse "${warehouse.code}" (${CAPABILITY_LABELS[capability] || capability}).`
      );
    }
    if (grantRow.expires_at && new Date(grantRow.expires_at).getTime() <= now.getTime()) {
      throw new ForbiddenError(`Warehouse access grant expired for "${warehouse.code}".`);
    }
    if (capability && !grantRow[capability]) {
      throw new ForbiddenError(
        `Missing warehouse capability "${capability}" on warehouse "${warehouse.code}".`
      );
    }
    return;
  }

  // Even on unrestricted warehouses, an explicit ACTIVE override that revoked or omits a requested grant capability if grant exists as REVOKED denies access
  if (grantRow && grantRow.status === 'REVOKED') {
    throw new ForbiddenError(`Explicit warehouse access to "${warehouse.code}" has been revoked.`);
  }
  if (grantRow && grantRow.expires_at && new Date(grantRow.expires_at).getTime() <= now.getTime()) {
    throw new ForbiddenError(`Warehouse access grant for "${warehouse.code}" has expired.`);
  }
}

function assertBinCanReceive(bin, incomingBaseQty, currentBinOnHandQty = '0.0000') {
  if (!bin) {
    throw new BusinessRuleError('Target storage bin was not found.');
  }
  if (bin.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Storage bin "${bin.code}" is ${bin.status} and cannot receive stock.`
    );
  }
  if (!bin.is_receivable) {
    throw new BusinessRuleError(`Storage bin "${bin.code}" is configured as non-receivable.`);
  }
  if (bin.max_capacity_qty !== null && bin.max_capacity_qty !== undefined) {
    const nextQty = toDecimal(currentBinOnHandQty || '0').plus(toDecimal(incomingBaseQty));
    const cap = toDecimal(bin.max_capacity_qty);
    if (nextQty.gt(cap)) {
      throw new BusinessRuleError(
        `Storage bin "${bin.code}" capacity (${formatQuantity(cap)}) exceeded: projected ${formatQuantity(nextQty)}.`
      );
    }
  }
}

function assertBinCanPick(bin, { allowQuarantineBin = false } = {}) {
  if (!bin) {
    throw new BusinessRuleError('Source storage bin was not found.');
  }
  if (bin.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Storage bin "${bin.code}" is ${bin.status} and cannot be picked.`);
  }
  if (!allowQuarantineBin && BLOCKED_PICK_BIN_LEVELS.has(bin.bin_level)) {
    throw new BusinessRuleError(
      `Storage bin "${bin.code}" (${bin.bin_level}) requires QC release before picking.`
    );
  }
  if (!allowQuarantineBin && !bin.is_pickable) {
    throw new BusinessRuleError(`Storage bin "${bin.code}" is marked non-pickable.`);
  }
}

function assertLotEligibleForUse(lot, { allowRestrictedLot = false, todayDate = null } = {}) {
  if (!lot) return;
  if (allowRestrictedLot) return;

  if (BLOCKED_LOT_STATUSES.has(lot.qc_status)) {
    throw new BusinessRuleError(
      `Lot/Batch "${lot.batch_number}" has status "${lot.qc_status}" and cannot be picked or dispatched.`
    );
  }

  const refDate = todayDate || toIsoDateOnly(new Date());
  const expiryStr = toIsoDateOnly(lot.expiry_date);
  if (expiryStr && refDate && expiryStr < refDate) {
    throw new BusinessRuleError(
      `Lot/Batch "${lot.batch_number}" expired on ${expiryStr} and cannot be picked or dispatched.`
    );
  }
}

function assertDatesValidForLot(manufactureDate, expiryDate) {
  if (manufactureDate && expiryDate && expiryDate < manufactureDate) {
    throw new ValidationError('Lot expiryDate cannot precede manufactureDate.');
  }
}

function computeFefoFifoPickPlan({
  strategy = 'FEFO',
  candidates = [],
  requestedBaseQty,
  todayDate = null
}) {
  const refDate = todayDate || toIsoDateOnly(new Date());
  const reqDec = toDecimal(requestedBaseQty);
  if (!reqDec.isPositive()) {
    throw new ValidationError('Requested pick quantity must be greater than zero.');
  }

  const eligible = candidates.filter((item) => {
    if (item.bin_status !== 'ACTIVE' || !item.is_pickable) return false;
    if (BLOCKED_PICK_BIN_LEVELS.has(item.bin_level)) return false;
    if (item.lot_id) {
      if (BLOCKED_LOT_STATUSES.has(item.qc_status)) return false;
      const exp = toIsoDateOnly(item.expiry_date);
      if (exp && exp < refDate) return false;
    }
    const avail = toDecimal(item.on_hand_qty || '0').minus(toDecimal(item.reserved_qty || '0'));
    return avail.gt(0);
  });

  eligible.sort((a, b) => {
    if (strategy === 'FEFO') {
      const expA = toIsoDateOnly(a.expiry_date) || '9999-12-31';
      const expB = toIsoDateOnly(b.expiry_date) || '9999-12-31';
      if (expA !== expB) return expA.localeCompare(expB);
    }
    if (strategy === 'FEFO' || strategy === 'FIFO') {
      const lotTimeA = a.lot_created_at
        ? new Date(a.lot_created_at).getTime()
        : Number.MAX_SAFE_INTEGER;
      const lotTimeB = b.lot_created_at
        ? new Date(b.lot_created_at).getTime()
        : Number.MAX_SAFE_INTEGER;
      if (lotTimeA !== lotTimeB) return lotTimeA - lotTimeB;
    }
    const priA = Number(a.pick_priority || 100);
    const priB = Number(b.pick_priority || 100);
    if (priA !== priB) return priA - priB;
    return String(a.bin_code || '').localeCompare(String(b.bin_code || ''));
  });

  let remaining = reqDec;
  const allocations = [];
  for (const cand of eligible) {
    if (remaining.lte(0)) break;
    const avail = toDecimal(cand.on_hand_qty || '0').minus(toDecimal(cand.reserved_qty || '0'));
    const take = avail.lt(remaining) ? avail : remaining;
    allocations.push({
      binId: cand.bin_id,
      binCode: cand.bin_code,
      binName: cand.bin_name,
      binLevel: cand.bin_level,
      lotId: cand.lot_id || null,
      batchNumber: cand.batch_number || null,
      expiryDate: toIsoDateOnly(cand.expiry_date),
      availableQty: formatQuantity(avail),
      allocatedQty: formatQuantity(take)
    });
    remaining = remaining.minus(take);
  }

  return {
    strategy,
    requestedQty: formatQuantity(reqDec),
    allocatedQty: formatQuantity(reqDec.minus(remaining)),
    shortfallQty: formatQuantity(remaining),
    fullySatisfied: remaining.eq(0),
    allocations
  };
}

function buildBinHierarchyTree(flatBins) {
  const byId = new Map();
  const roots = [];
  for (const bin of flatBins) {
    byId.set(bin.id, { ...bin, children: [] });
  }
  for (const node of byId.values()) {
    if (node.parentBinId && byId.has(node.parentBinId)) {
      byId.get(node.parentBinId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function serializeWarehouse(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    locationId: row.location_id,
    locationCode: row.location_code || null,
    code: row.code,
    name: row.name,
    warehouseType: row.warehouse_type,
    pickingStrategy: row.picking_strategy,
    restrictToAssignedUsers: Boolean(row.restrict_to_assigned_users),
    allowPartialTransfers: Boolean(row.allow_partial_transfers),
    status: row.status,
    settings: row.settings || {},
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeBin(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    warehouseId: row.warehouse_id,
    parentBinId: row.parent_bin_id || null,
    code: row.code,
    name: row.name,
    binLevel: row.bin_level,
    barcode: row.barcode || null,
    maxCapacityQty: row.max_capacity_qty || null,
    pickPriority: Number(row.pick_priority),
    isPickable: Boolean(row.is_pickable),
    isReceivable: Boolean(row.is_receivable),
    status: row.status,
    currentOnHandQty: row.current_on_hand_qty || '0.0000',
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeAccessGrant(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    warehouseId: row.warehouse_id,
    userId: row.user_id,
    userEmail: row.user_email || null,
    userFullName: row.user_full_name || null,
    canView: Boolean(row.can_view),
    canManageBins: Boolean(row.can_manage_bins),
    canPutaway: Boolean(row.can_putaway),
    canPick: Boolean(row.can_pick),
    canTransferOut: Boolean(row.can_transfer_out),
    canTransferIn: Boolean(row.can_transfer_in),
    canManageTraceability: Boolean(row.can_manage_traceability),
    status: row.status,
    expiresAt: row.expires_at || null,
    grantedBy: row.granted_by || null,
    revokedBy: row.revoked_by || null,
    revokedAt: row.revoked_at || null,
    notes: row.notes || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeLot(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    batchNumber: row.batch_number,
    manufactureDate: toIsoDateOnly(row.manufacture_date),
    expiryDate: toIsoDateOnly(row.expiry_date),
    supplierId: row.supplier_id || null,
    qcStatus: row.qc_status,
    qcNotes: row.qc_notes || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeSerial(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    serialNumber: row.serial_number,
    lotId: row.lot_id || null,
    batchNumber: row.batch_number || null,
    currentWarehouseId: row.current_warehouse_id || null,
    warehouseCode: row.warehouse_code || null,
    currentBinId: row.current_bin_id || null,
    binCode: row.bin_code || null,
    status: row.status,
    lastTransactionId: row.last_transaction_id || null,
    notes: row.notes || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeBinBalance(row) {
  if (!row) return null;
  const onHand = toDecimal(row.on_hand_qty || '0');
  const reserved = toDecimal(row.reserved_qty || '0');
  return {
    id: row.id,
    organizationId: row.organization_id,
    warehouseId: row.warehouse_id,
    binId: row.bin_id,
    binCode: row.bin_code || null,
    binName: row.bin_name || null,
    binLevel: row.bin_level || null,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    lotId: row.lot_id || null,
    batchNumber: row.batch_number || null,
    expiryDate: toIsoDateOnly(row.expiry_date),
    qcStatus: row.qc_status || null,
    baseUomId: row.base_uom_id,
    baseUomCode: row.base_uom_code || null,
    onHandQty: row.on_hand_qty,
    reservedQty: row.reserved_qty,
    availableQty: formatQuantity(onHand.minus(reserved)),
    updatedAt: row.updated_at
  };
}

function serializeTransferLine(row) {
  return {
    id: row.id,
    transferId: row.transfer_id,
    lineNumber: Number(row.line_number),
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    requestedQty: row.requested_qty,
    dispatchedQty: row.dispatched_qty,
    receivedQty: row.received_qty,
    sourceBinId: row.source_bin_id || null,
    destinationBinId: row.destination_bin_id || null,
    lotId: row.lot_id || null,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    expiryDate: toIsoDateOnly(row.expiry_date),
    notes: row.notes || null
  };
}

function serializeTransfer(row, lines = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    transferNumber: row.transfer_number,
    sourceWarehouseId: row.source_warehouse_id,
    sourceWarehouseCode: row.source_warehouse_code || null,
    sourceWarehouseName: row.source_warehouse_name || null,
    destinationWarehouseId: row.destination_warehouse_id,
    destinationWarehouseCode: row.destination_warehouse_code || null,
    destinationWarehouseName: row.destination_warehouse_name || null,
    transferMode: row.transfer_mode,
    status: row.status,
    priority: row.priority,
    expectedDeliveryAt: row.expected_delivery_at || null,
    requestedBy: row.requested_by || null,
    requestedAt: row.requested_at || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    rejectedBy: row.rejected_by || null,
    rejectionReason: row.rejection_reason || null,
    dispatchedBy: row.dispatched_by || null,
    dispatchedAt: row.dispatched_at || null,
    dispatchInventoryTxId: row.dispatch_inventory_tx_id || null,
    receivedBy: row.received_by || null,
    receivedAt: row.received_at || null,
    notes: row.notes || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: lines.map(serializeTransferLine)
  };
}

function serializeTask(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    taskNumber: row.task_number,
    warehouseId: row.warehouse_id,
    taskType: row.task_type,
    status: row.status,
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    uomId: row.uom_id,
    plannedQty: row.planned_qty,
    completedQty: row.completed_qty,
    sourceBinId: row.source_bin_id || null,
    sourceBinCode: row.source_bin_code || null,
    destinationBinId: row.destination_bin_id || null,
    destinationBinCode: row.destination_bin_code || null,
    lotId: row.lot_id || null,
    batchNumber: row.batch_number || null,
    serialNumbers: Array.isArray(row.serial_numbers) ? row.serial_numbers : [],
    referenceCode: row.reference_code || null,
    inventoryTxId: row.inventory_tx_id || null,
    completedBy: row.completed_by || null,
    completedAt: row.completed_at || null,
    notes: row.notes || null,
    createdAt: row.created_at
  };
}

function serializeTraceEvent(row) {
  if (!row) return null;
  return {
    id: row.id,
    sequenceNo: Number(row.sequence_no),
    productId: row.product_id,
    sku: row.sku || null,
    productName: row.product_name || null,
    lotId: row.lot_id || null,
    batchNumber: row.batch_number || null,
    serialId: row.serial_id || null,
    serialNumber: row.serial_number || null,
    warehouseId: row.warehouse_id || null,
    warehouseCode: row.warehouse_code || null,
    binId: row.bin_id || null,
    binCode: row.bin_code || null,
    eventType: row.event_type,
    quantityDelta: row.quantity_delta || null,
    inventoryTxId: row.inventory_tx_id || null,
    transferId: row.transfer_id || null,
    taskId: row.task_id || null,
    actorUserId: row.actor_user_id || null,
    notes: row.notes || null,
    occurredAt: row.occurred_at
  };
}

module.exports = {
  ZERO_UUID,
  SYSTEM_TRANSIT_LOCATION_CODE,
  toIsoDateOnly,
  assertWarehouseOperatorAccess,
  assertBinCanReceive,
  assertBinCanPick,
  assertLotEligibleForUse,
  assertDatesValidForLot,
  computeFefoFifoPickPlan,
  buildBinHierarchyTree,
  serializeWarehouse,
  serializeBin,
  serializeAccessGrant,
  serializeLot,
  serializeSerial,
  serializeBinBalance,
  serializeTransferLine,
  serializeTransfer,
  serializeTask,
  serializeTraceEvent
};
