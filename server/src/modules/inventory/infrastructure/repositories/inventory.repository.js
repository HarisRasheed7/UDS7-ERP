'use strict';

const { ZERO_UUID } = require('../../domain/engine');

async function enableEngineBalanceWrite(client) {
  await client.query("SELECT set_config('app.inventory_engine_write', 'allowed', true)");
}

async function disableEngineBalanceWrite(client) {
  await client.query("SELECT set_config('app.inventory_engine_write', 'off', true)");
}

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO inventory_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = inventory_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationType, idempotencyKey) {
  const { rows } = await client.query(
    `SELECT *
     FROM inventory_idempotency_records
     WHERE organization_id = $1 AND operation_type = $2 AND idempotency_key = $3
     LIMIT 1`,
    [organizationId, operationType, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(
  client,
  {
    organizationId,
    operationType,
    idempotencyKey,
    requestHash,
    responseStatus,
    responseBody,
    transactionId = null,
    reservationId = null
  }
) {
  await client.query(
    `INSERT INTO inventory_idempotency_records (
       organization_id,
       operation_type,
       idempotency_key,
       request_hash,
       response_status,
       response_body,
       transaction_id,
       reservation_id
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [
      organizationId,
      operationType,
      idempotencyKey,
      requestHash,
      responseStatus,
      JSON.stringify(responseBody),
      transactionId,
      reservationId
    ]
  );
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, company_id, branch_id, code, name, location_type, status
     FROM locations
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findProductById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, company_id, branch_id, sku, name, product_type, tracking_type,
            default_uom_id, standard_cost, inventory_config, status
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findVariantById(client, organizationId, variantId, productId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, product_id, variant_sku, name, cost_override, status
     FROM product_variants
     WHERE organization_id = $1 AND id = $2 AND product_id = $3
     LIMIT 1`,
    [organizationId, variantId, productId]
  );
  return rows[0] || null;
}

async function listUomConversionsForOrg(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, from_uom_id, to_uom_id, conversion_factor, status
     FROM uom_conversions
     WHERE organization_id = $1`,
    [organizationId]
  );
  return rows;
}

async function findUomById(client, organizationId, uomId) {
  const { rows } = await client.query(
    `SELECT id, code, name, status
     FROM units_of_measure
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, uomId]
  );
  return rows[0] || null;
}

async function listPolicies(client, organizationId) {
  const { rows } = await client.query(
    `SELECT *
     FROM inventory_policies
     WHERE organization_id = $1
     ORDER BY scope_type, created_at ASC`,
    [organizationId]
  );
  return rows;
}

async function upsertPolicy(
  client,
  {
    organizationId,
    scopeType,
    scopeId = null,
    allowNegativeStock,
    allowBackdating,
    maxBackdateDays = null,
    allowFuturePosting,
    requireAdjustmentApproval,
    strictPeriodLock,
    defaultAllowFractional,
    updatedBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_policies (
       organization_id,
       scope_type,
       scope_id,
       allow_negative_stock,
       allow_backdating,
       max_backdate_days,
       allow_future_posting,
       require_adjustment_approval,
       strict_period_lock,
       default_allow_fractional,
       updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (organization_id, scope_type, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid))
     DO UPDATE SET
       allow_negative_stock = EXCLUDED.allow_negative_stock,
       allow_backdating = EXCLUDED.allow_backdating,
       max_backdate_days = EXCLUDED.max_backdate_days,
       allow_future_posting = EXCLUDED.allow_future_posting,
       require_adjustment_approval = EXCLUDED.require_adjustment_approval,
       strict_period_lock = EXCLUDED.strict_period_lock,
       default_allow_fractional = EXCLUDED.default_allow_fractional,
       updated_by = EXCLUDED.updated_by,
       version = inventory_policies.version + 1
     RETURNING *`,
    [
      organizationId,
      scopeType,
      scopeId,
      allowNegativeStock,
      allowBackdating,
      maxBackdateDays,
      allowFuturePosting,
      requireAdjustmentApproval,
      strictPeriodLock,
      defaultAllowFractional,
      updatedBy
    ]
  );
  return rows[0];
}

async function getConfigAllowNegativeStock(
  client,
  organizationId,
  companyId = null,
  branchId = null
) {
  const { rows } = await client.query(
    `SELECT scope_type, scope_id, value_json
     FROM configuration_entries
     WHERE organization_id = $1 AND config_key = 'inventory.allow_negative_stock'`,
    [organizationId]
  );

  let match = null;
  if (branchId) {
    match = rows.find((r) => r.scope_type === 'BRANCH' && r.scope_id === branchId);
  }
  if (!match && companyId) {
    match = rows.find((r) => r.scope_type === 'COMPANY' && r.scope_id === companyId);
  }
  if (!match) {
    match = rows.find((r) => r.scope_type === 'ORGANIZATION');
  }
  if (match && typeof match.value_json === 'boolean') {
    return match.value_json;
  }
  return false;
}

async function listPeriodLocks(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, scope_type, scope_id, period_name,
            start_date::text AS start_date, end_date::text AS end_date,
            lock_status, allow_reversal_into_locked, reason, locked_by, locked_at,
            version, created_at, updated_at
     FROM inventory_period_locks
     WHERE organization_id = $1
     ORDER BY start_date DESC, created_at DESC`,
    [organizationId]
  );
  return rows;
}

async function findPeriodLockById(client, organizationId, lockId) {
  const { rows } = await client.query(
    `SELECT id, organization_id, scope_type, scope_id, period_name,
            start_date::text AS start_date, end_date::text AS end_date,
            lock_status, allow_reversal_into_locked, reason, locked_by, locked_at,
            version, created_at, updated_at
     FROM inventory_period_locks
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, lockId]
  );
  return rows[0] || null;
}

async function createPeriodLock(
  client,
  {
    organizationId,
    scopeType,
    scopeId = null,
    periodName,
    startDate,
    endDate,
    lockStatus,
    allowReversalIntoLocked = false,
    reason = null,
    lockedBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_period_locks (
       organization_id,
       scope_type,
       scope_id,
       period_name,
       start_date,
       end_date,
       lock_status,
       allow_reversal_into_locked,
       reason,
       locked_by,
       locked_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::varchar, $8, $9, $10, CASE WHEN $7::varchar = 'OPEN' THEN NULL ELSE NOW() END)
     RETURNING id, organization_id, scope_type, scope_id, period_name,
               start_date::text AS start_date, end_date::text AS end_date,
               lock_status, allow_reversal_into_locked, reason, locked_by, locked_at,
               version, created_at, updated_at`,
    [
      organizationId,
      scopeType,
      scopeId,
      periodName,
      startDate,
      endDate,
      lockStatus,
      allowReversalIntoLocked,
      reason,
      lockedBy
    ]
  );
  return rows[0];
}

async function updatePeriodLockStatus(
  client,
  { organizationId, lockId, lockStatus, allowReversalIntoLocked, reason }
) {
  const { rows } = await client.query(
    `UPDATE inventory_period_locks
     SET lock_status = $3::varchar,
         allow_reversal_into_locked = COALESCE($4::boolean, allow_reversal_into_locked),
         reason = COALESCE($5::text, reason),
         locked_at = CASE WHEN $3::varchar = 'OPEN' THEN NULL ELSE NOW() END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING id, organization_id, scope_type, scope_id, period_name,
               start_date::text AS start_date, end_date::text AS end_date,
               lock_status, allow_reversal_into_locked, reason, locked_by, locked_at,
               version, created_at, updated_at`,
    [organizationId, lockId, lockStatus, allowReversalIntoLocked ?? null, reason ?? null]
  );
  return rows[0] || null;
}

async function listFiscalYears(client, organizationId) {
  const { rows } = await client.query(
    `SELECT id, code, name, start_date::text AS start_date, end_date::text AS end_date, status
     FROM fiscal_years
     WHERE organization_id = $1`,
    [organizationId]
  );
  return rows;
}

async function ensureAndLockBalance(
  client,
  {
    organizationId,
    locationId,
    productId,
    variantId = null,
    trackingKey = 'STANDARD',
    batchNumber = null,
    serialNumber = null,
    expiryDate = null,
    baseUomId
  }
) {
  await enableEngineBalanceWrite(client);
  await client.query(
    `INSERT INTO inventory_stock_balances (
       organization_id,
       location_id,
       product_id,
       variant_id,
       tracking_key,
       batch_number,
       serial_number,
       expiry_date,
       base_uom_id
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (
       organization_id,
       location_id,
       product_id,
       COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
       tracking_key
     ) DO NOTHING`,
    [
      organizationId,
      locationId,
      productId,
      variantId,
      trackingKey,
      batchNumber,
      serialNumber,
      expiryDate,
      baseUomId
    ]
  );

  const { rows } = await client.query(
    `SELECT *
     FROM inventory_stock_balances
     WHERE organization_id = $1
       AND location_id = $2
       AND product_id = $3
       AND COALESCE(variant_id, $4::uuid) = COALESCE($5::uuid, $4::uuid)
       AND tracking_key = $6
     FOR UPDATE`,
    [organizationId, locationId, productId, ZERO_UUID, variantId, trackingKey]
  );

  return rows[0];
}

async function updateLockedBalance(
  client,
  {
    organizationId,
    balanceId,
    onHandQty,
    reservedQty,
    valuationCost,
    lastMovementId = null,
    lastMovementAt = null
  }
) {
  await enableEngineBalanceWrite(client);
  const { rows } = await client.query(
    `UPDATE inventory_stock_balances
     SET on_hand_qty = $3,
         reserved_qty = $4,
         valuation_cost = $5,
         last_movement_id = COALESCE($6, last_movement_id),
         last_movement_at = COALESCE($7, last_movement_at),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      balanceId,
      onHandQty,
      reservedQty,
      valuationCost,
      lastMovementId,
      lastMovementAt
    ]
  );
  return rows[0];
}

async function insertTransaction(
  client,
  {
    organizationId,
    transactionNumber,
    transactionType,
    status,
    companyId = null,
    branchId = null,
    sourceLocationId = null,
    destinationLocationId = null,
    effectiveAt,
    postedAt = null,
    referenceType = null,
    referenceId = null,
    referenceCode = null,
    reasonCode = null,
    notes = null,
    idempotencyKey = null,
    requestHash = null,
    reversedTransactionId = null,
    reversalReason = null,
    createdBy = null,
    submittedBy = null,
    approvedBy = null,
    approvedAt = null,
    postedBy = null,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_transactions (
       organization_id,
       transaction_number,
       transaction_type,
       status,
       company_id,
       branch_id,
       source_location_id,
       destination_location_id,
       effective_at,
       posted_at,
       reference_type,
       reference_id,
       reference_code,
       reason_code,
       notes,
       idempotency_key,
       request_hash,
       reversed_transaction_id,
       reversal_reason,
       created_by,
       submitted_by,
       approved_by,
       approved_at,
       posted_by,
       metadata
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb)
     RETURNING *`,
    [
      organizationId,
      transactionNumber,
      transactionType,
      status,
      companyId,
      branchId,
      sourceLocationId,
      destinationLocationId,
      effectiveAt,
      postedAt,
      referenceType,
      referenceId,
      referenceCode,
      reasonCode,
      notes,
      idempotencyKey,
      requestHash,
      reversedTransactionId,
      reversalReason,
      createdBy,
      submittedBy,
      approvedBy,
      approvedAt,
      postedBy,
      JSON.stringify(metadata || {})
    ]
  );
  return rows[0];
}

async function insertTransactionLine(
  client,
  {
    organizationId,
    transactionId,
    lineNumber,
    productId,
    variantId = null,
    sourceLocationId = null,
    destinationLocationId = null,
    enteredQuantity,
    enteredUomId,
    conversionFactor,
    baseQuantity,
    baseUomId,
    directionSign,
    unitCost = '0.0000',
    totalCost = '0.0000',
    batchNumber = null,
    serialNumbers = [],
    expiryDate = null,
    reservationId = null,
    notes = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_transaction_lines (
       organization_id,
       transaction_id,
       line_number,
       product_id,
       variant_id,
       source_location_id,
       destination_location_id,
       entered_quantity,
       entered_uom_id,
       conversion_factor,
       base_quantity,
       base_uom_id,
       direction_sign,
       unit_cost,
       total_cost,
       batch_number,
       serial_numbers,
       expiry_date,
       reservation_id,
       notes
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20)
     RETURNING *`,
    [
      organizationId,
      transactionId,
      lineNumber,
      productId,
      variantId,
      sourceLocationId,
      destinationLocationId,
      enteredQuantity,
      enteredUomId,
      conversionFactor,
      baseQuantity,
      baseUomId,
      directionSign,
      unitCost,
      totalCost,
      batchNumber,
      JSON.stringify(serialNumbers || []),
      expiryDate,
      reservationId,
      notes
    ]
  );
  return rows[0];
}

async function insertStockMovement(
  client,
  {
    organizationId,
    transactionId,
    transactionLineId,
    movementType,
    companyId = null,
    branchId = null,
    locationId,
    productId,
    variantId = null,
    trackingKey = 'STANDARD',
    batchNumber = null,
    serialNumber = null,
    expiryDate = null,
    enteredQuantity,
    enteredUomId,
    conversionFactor,
    baseUomId,
    quantityDelta,
    balanceBefore,
    balanceAfter,
    unitCost = '0.0000',
    totalCostDelta = '0.0000',
    effectiveAt,
    reversedMovementId = null,
    createdBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_stock_movements (
       organization_id,
       transaction_id,
       transaction_line_id,
       movement_type,
       company_id,
       branch_id,
       location_id,
       product_id,
       variant_id,
       tracking_key,
       batch_number,
       serial_number,
       expiry_date,
       entered_quantity,
       entered_uom_id,
       conversion_factor,
       base_uom_id,
       quantity_delta,
       balance_before,
       balance_after,
       unit_cost,
       total_cost_delta,
       effective_at,
       reversed_movement_id,
       created_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
     RETURNING *`,
    [
      organizationId,
      transactionId,
      transactionLineId,
      movementType,
      companyId,
      branchId,
      locationId,
      productId,
      variantId,
      trackingKey,
      batchNumber,
      serialNumber,
      expiryDate,
      enteredQuantity,
      enteredUomId,
      conversionFactor,
      baseUomId,
      quantityDelta,
      balanceBefore,
      balanceAfter,
      unitCost,
      totalCostDelta,
      effectiveAt,
      reversedMovementId,
      createdBy
    ]
  );
  return rows[0];
}

async function markTransactionReversed(
  client,
  organizationId,
  transactionId,
  reversedByTransactionId
) {
  const { rows } = await client.query(
    `UPDATE inventory_transactions
     SET status = 'REVERSED',
         reversed_by_transaction_id = $3,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, transactionId, reversedByTransactionId]
  );
  return rows[0] || null;
}

async function markMovementsReversed(client, organizationId, transactionId) {
  await client.query(
    `UPDATE inventory_stock_movements
     SET is_reversed = TRUE
     WHERE organization_id = $1 AND transaction_id = $2 AND is_reversed = FALSE`,
    [organizationId, transactionId]
  );
}

async function findTransactionById(
  client,
  organizationId,
  transactionId,
  { forUpdate = false } = {}
) {
  const suffix = forUpdate ? 'FOR UPDATE OF t' : '';
  const { rows } = await client.query(
    `SELECT t.*,
            sl.name AS source_location_name,
            dl.name AS destination_location_name
     FROM inventory_transactions t
     LEFT JOIN locations sl ON sl.organization_id = t.organization_id AND sl.id = t.source_location_id
     LEFT JOIN locations dl ON dl.organization_id = t.organization_id AND dl.id = t.destination_location_id
     WHERE t.organization_id = $1 AND t.id = $2
     LIMIT 1 ${suffix}`,
    [organizationId, transactionId]
  );
  return rows[0] || null;
}

async function listTransactionLines(client, organizationId, transactionId) {
  const { rows } = await client.query(
    `SELECT tl.*, p.sku, p.name AS product_name
     FROM inventory_transaction_lines tl
     INNER JOIN products p ON p.organization_id = tl.organization_id AND p.id = tl.product_id
     WHERE tl.organization_id = $1 AND tl.transaction_id = $2
     ORDER BY tl.line_number ASC`,
    [organizationId, transactionId]
  );
  return rows;
}

async function listMovementsByTransaction(client, organizationId, transactionId) {
  const { rows } = await client.query(
    `SELECT m.*,
            p.sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name,
            eu.code AS entered_uom_code,
            bu.code AS base_uom_code,
            t.transaction_number
     FROM inventory_stock_movements m
     INNER JOIN products p ON p.organization_id = m.organization_id AND p.id = m.product_id
     INNER JOIN locations l ON l.organization_id = m.organization_id AND l.id = m.location_id
     INNER JOIN units_of_measure eu ON eu.organization_id = m.organization_id AND eu.id = m.entered_uom_id
     INNER JOIN units_of_measure bu ON bu.organization_id = m.organization_id AND bu.id = m.base_uom_id
     INNER JOIN inventory_transactions t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
     WHERE m.organization_id = $1 AND m.transaction_id = $2
     ORDER BY m.sequence_no ASC`,
    [organizationId, transactionId]
  );
  return rows;
}

async function listBalances(client, organizationId, filters = {}) {
  const conditions = ['b.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.productId) {
    conditions.push(`b.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.locationId) {
    conditions.push(`b.location_id = $${idx++}`);
    params.push(filters.locationId);
  }
  if (filters.variantId) {
    conditions.push(`b.variant_id = $${idx++}`);
    params.push(filters.variantId);
  }
  if (filters.includeZero === false) {
    conditions.push('(b.on_hand_qty <> 0 OR b.reserved_qty <> 0)');
  }
  if (filters.search) {
    conditions.push(
      `(p.sku ILIKE $${idx} OR p.name ILIKE $${idx} OR l.code ILIKE $${idx} OR l.name ILIKE $${idx})`
    );
    params.push(`%${filters.search}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM inventory_stock_balances b
     INNER JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
     INNER JOIN locations l ON l.organization_id = b.organization_id AND l.id = b.location_id
     WHERE ${whereSql}`,
    params
  );

  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 25);
  const offset = (page - 1) * pageSize;

  const { rows } = await client.query(
    `SELECT b.*,
            p.sku,
            p.name AS product_name,
            pv.variant_sku,
            l.code AS location_code,
            l.name AS location_name,
            u.code AS base_uom_code
     FROM inventory_stock_balances b
     INNER JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
     INNER JOIN locations l ON l.organization_id = b.organization_id AND l.id = b.location_id
     INNER JOIN units_of_measure u ON u.organization_id = b.organization_id AND u.id = b.base_uom_id
     LEFT JOIN product_variants pv ON pv.organization_id = b.organization_id AND pv.id = b.variant_id
     WHERE ${whereSql}
     ORDER BY l.code ASC, p.sku ASC, b.tracking_key ASC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, pageSize, offset]
  );

  return { rows, totalItems: countRes.rows[0]?.total || 0 };
}

async function listMovements(client, organizationId, filters = {}) {
  const conditions = ['m.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.productId) {
    conditions.push(`m.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.locationId) {
    conditions.push(`m.location_id = $${idx++}`);
    params.push(filters.locationId);
  }
  if (filters.transactionId) {
    conditions.push(`m.transaction_id = $${idx++}`);
    params.push(filters.transactionId);
  }
  if (filters.movementType) {
    conditions.push(`m.movement_type = $${idx++}`);
    params.push(filters.movementType);
  }
  if (filters.dateFrom) {
    conditions.push(`m.effective_at >= $${idx++}::date`);
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    conditions.push(`m.effective_at < ($${idx++}::date + INTERVAL '1 day')`);
    params.push(filters.dateTo);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM inventory_stock_movements m
     WHERE ${whereSql}`,
    params
  );

  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 25);
  const offset = (page - 1) * pageSize;

  const { rows } = await client.query(
    `SELECT m.*,
            p.sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name,
            eu.code AS entered_uom_code,
            bu.code AS base_uom_code,
            t.transaction_number
     FROM inventory_stock_movements m
     INNER JOIN products p ON p.organization_id = m.organization_id AND p.id = m.product_id
     INNER JOIN locations l ON l.organization_id = m.organization_id AND l.id = m.location_id
     INNER JOIN units_of_measure eu ON eu.organization_id = m.organization_id AND eu.id = m.entered_uom_id
     INNER JOIN units_of_measure bu ON bu.organization_id = m.organization_id AND bu.id = m.base_uom_id
     INNER JOIN inventory_transactions t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
     WHERE ${whereSql}
     ORDER BY m.sequence_no DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, pageSize, offset]
  );

  return { rows, totalItems: countRes.rows[0]?.total || 0 };
}

async function listTransactions(client, organizationId, filters = {}) {
  const conditions = ['t.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.transactionType) {
    conditions.push(`t.transaction_type = $${idx++}`);
    params.push(filters.transactionType);
  }
  if (filters.status) {
    conditions.push(`t.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.locationId) {
    conditions.push(`(t.source_location_id = $${idx} OR t.destination_location_id = $${idx})`);
    params.push(filters.locationId);
    idx++;
  }
  if (filters.search) {
    conditions.push(
      `(t.transaction_number ILIKE $${idx} OR t.reference_code ILIKE $${idx} OR t.reason_code ILIKE $${idx})`
    );
    params.push(`%${filters.search}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM inventory_transactions t WHERE ${whereSql}`,
    params
  );

  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 25);
  const offset = (page - 1) * pageSize;

  const { rows } = await client.query(
    `SELECT t.*,
            sl.name AS source_location_name,
            dl.name AS destination_location_name
     FROM inventory_transactions t
     LEFT JOIN locations sl ON sl.organization_id = t.organization_id AND sl.id = t.source_location_id
     LEFT JOIN locations dl ON dl.organization_id = t.organization_id AND dl.id = t.destination_location_id
     WHERE ${whereSql}
     ORDER BY t.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, pageSize, offset]
  );

  return { rows, totalItems: countRes.rows[0]?.total || 0 };
}

async function updateAdjustmentApprovalState(
  client,
  {
    organizationId,
    transactionId,
    status,
    approvedBy = null,
    rejectedBy = null,
    rejectionReason = null
  }
) {
  const { rows } = await client.query(
    `UPDATE inventory_transactions
     SET status = $3::varchar,
         approved_by = COALESCE($4::uuid, approved_by),
         approved_at = CASE WHEN $4::uuid IS NOT NULL THEN NOW() ELSE approved_at END,
         posted_by = CASE WHEN $3::varchar = 'POSTED' THEN COALESCE($4::uuid, posted_by) ELSE posted_by END,
         posted_at = CASE WHEN $3::varchar = 'POSTED' THEN NOW() ELSE posted_at END,
         rejected_by = COALESCE($5::uuid, rejected_by),
         rejected_at = CASE WHEN $5::uuid IS NOT NULL THEN NOW() ELSE rejected_at END,
         rejection_reason = COALESCE($6::text, rejection_reason),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, transactionId, status, approvedBy, rejectedBy, rejectionReason]
  );
  return rows[0] || null;
}

async function insertReservation(
  client,
  {
    organizationId,
    reservationNumber,
    locationId,
    productId,
    variantId = null,
    trackingKey = 'STANDARD',
    enteredQuantity,
    enteredUomId,
    conversionFactor,
    baseUomId,
    reservedBaseQty,
    referenceType = null,
    referenceId = null,
    referenceCode = null,
    expiresAt = null,
    notes = null,
    idempotencyKey = null,
    requestHash = null,
    createdBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_stock_reservations (
       organization_id,
       reservation_number,
       location_id,
       product_id,
       variant_id,
       tracking_key,
       entered_quantity,
       entered_uom_id,
       conversion_factor,
       base_uom_id,
       reserved_base_qty,
       status,
       reference_type,
       reference_id,
       reference_code,
       expires_at,
       notes,
       idempotency_key,
       request_hash,
       created_by,
       updated_by
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ACTIVE',$12,$13,$14,$15,$16,$17,$18,$19,$19)
     RETURNING *`,
    [
      organizationId,
      reservationNumber,
      locationId,
      productId,
      variantId,
      trackingKey,
      enteredQuantity,
      enteredUomId,
      conversionFactor,
      baseUomId,
      reservedBaseQty,
      referenceType,
      referenceId,
      referenceCode,
      expiresAt,
      notes,
      idempotencyKey,
      requestHash,
      createdBy
    ]
  );
  return rows[0];
}

async function findReservationById(
  client,
  organizationId,
  reservationId,
  { forUpdate = false } = {}
) {
  const suffix = forUpdate ? 'FOR UPDATE OF r' : '';
  const { rows } = await client.query(
    `SELECT r.*,
            p.sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name
     FROM inventory_stock_reservations r
     INNER JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     INNER JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.location_id
     WHERE r.organization_id = $1 AND r.id = $2
     LIMIT 1 ${suffix}`,
    [organizationId, reservationId]
  );
  return rows[0] || null;
}

async function updateReservationProgress(
  client,
  { organizationId, reservationId, fulfilledBaseQty, releasedBaseQty, status, updatedBy = null }
) {
  const { rows } = await client.query(
    `UPDATE inventory_stock_reservations
     SET fulfilled_base_qty = $3,
         released_base_qty = $4,
         status = $5,
         updated_by = $6,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, reservationId, fulfilledBaseQty, releasedBaseQty, status, updatedBy]
  );
  return rows[0] || null;
}

async function listReservations(client, organizationId, filters = {}) {
  const conditions = ['r.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.status) {
    conditions.push(`r.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.locationId) {
    conditions.push(`r.location_id = $${idx++}`);
    params.push(filters.locationId);
  }
  if (filters.productId) {
    conditions.push(`r.product_id = $${idx++}`);
    params.push(filters.productId);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM inventory_stock_reservations r WHERE ${whereSql}`,
    params
  );

  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 25);
  const offset = (page - 1) * pageSize;

  const { rows } = await client.query(
    `SELECT r.*,
            p.sku,
            p.name AS product_name,
            l.code AS location_code,
            l.name AS location_name
     FROM inventory_stock_reservations r
     INNER JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id
     INNER JOIN locations l ON l.organization_id = r.organization_id AND l.id = r.location_id
     WHERE ${whereSql}
     ORDER BY r.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, pageSize, offset]
  );

  return { rows, totalItems: countRes.rows[0]?.total || 0 };
}

async function computeReconciliationSnapshot(client, organizationId) {
  const { rows: balances } = await client.query(
    `SELECT b.*,
            p.sku,
            l.code AS location_code
     FROM inventory_stock_balances b
     INNER JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
     INNER JOIN locations l ON l.organization_id = b.organization_id AND l.id = b.location_id
     WHERE b.organization_id = $1
     ORDER BY b.location_id, b.product_id, b.tracking_key`,
    [organizationId]
  );

  const { rows: movementAggs } = await client.query(
    `SELECT location_id,
            product_id,
            COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) AS variant_key,
            tracking_key,
            COALESCE(SUM(quantity_delta), 0.0000)::numeric(20, 4) AS expected_on_hand
     FROM inventory_stock_movements
     WHERE organization_id = $1
     GROUP BY location_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_key`,
    [organizationId]
  );

  const { rows: reservationAggs } = await client.query(
    `SELECT location_id,
            product_id,
            COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) AS variant_key,
            tracking_key,
            COALESCE(SUM(reserved_base_qty - fulfilled_base_qty - released_base_qty), 0.0000)::numeric(20, 4) AS expected_reserved
     FROM inventory_stock_reservations
     WHERE organization_id = $1 AND status IN ('ACTIVE', 'PARTIALLY_FULFILLED')
     GROUP BY location_id, product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_key`,
    [organizationId]
  );

  return { balances, movementAggs, reservationAggs };
}

async function insertReconciliationRun(
  client,
  {
    organizationId,
    status,
    totalBalancesChecked,
    discrepancyCount,
    discrepanciesJson,
    repaired,
    executedBy
  }
) {
  const { rows } = await client.query(
    `INSERT INTO inventory_reconciliation_runs (
       organization_id,
       status,
       total_balances_checked,
       discrepancy_count,
       discrepancies_json,
       repaired,
       executed_by
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
     RETURNING *`,
    [
      organizationId,
      status,
      totalBalancesChecked,
      discrepancyCount,
      JSON.stringify(discrepanciesJson || []),
      repaired,
      executedBy
    ]
  );
  return rows[0];
}

async function listReconciliationRuns(client, organizationId) {
  const { rows } = await client.query(
    `SELECT *
     FROM inventory_reconciliation_runs
     WHERE organization_id = $1
     ORDER BY created_at DESC
     LIMIT 30`,
    [organizationId]
  );
  return rows;
}

module.exports = {
  enableEngineBalanceWrite,
  disableEngineBalanceWrite,
  allocateSequenceNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  findLocationById,
  findProductById,
  findVariantById,
  listUomConversionsForOrg,
  findUomById,
  listPolicies,
  upsertPolicy,
  getConfigAllowNegativeStock,
  listPeriodLocks,
  findPeriodLockById,
  createPeriodLock,
  updatePeriodLockStatus,
  listFiscalYears,
  ensureAndLockBalance,
  updateLockedBalance,
  insertTransaction,
  insertTransactionLine,
  insertStockMovement,
  markTransactionReversed,
  markMovementsReversed,
  findTransactionById,
  listTransactionLines,
  listMovementsByTransaction,
  listBalances,
  listMovements,
  listTransactions,
  updateAdjustmentApprovalState,
  insertReservation,
  findReservationById,
  updateReservationProgress,
  listReservations,
  computeReconciliationSnapshot,
  insertReconciliationRun,
  listReconciliationRuns
};
