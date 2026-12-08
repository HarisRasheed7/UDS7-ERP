'use strict';

const { SYSTEM_TRANSIT_LOCATION_CODE, ZERO_UUID } = require('../../domain/engine');

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = warehouse_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  return `${prefix}-${String(Number(rows[0].last_value)).padStart(6, '0')}`;
}

async function ensureSystemTransitLocation(client, organizationId) {
  await client.query(
    `INSERT INTO locations (organization_id, code, name, location_type, status)
     VALUES ($1, $2, 'System In-Transit Staging', 'OTHER', 'ACTIVE')
     ON CONFLICT (organization_id, code) DO NOTHING`,
    [organizationId, SYSTEM_TRANSIT_LOCATION_CODE]
  );
  const { rows } = await client.query(
    `SELECT id, organization_id, company_id, branch_id, code, name, location_type, status
     FROM locations
     WHERE organization_id = $1 AND code = $2
     LIMIT 1`,
    [organizationId, SYSTEM_TRANSIT_LOCATION_CODE]
  );
  return rows[0];
}

async function findOrCreateWarehouseLocation(
  client,
  organizationId,
  { locationId = null, companyId = null, branchId = null, warehouseCode, warehouseName }
) {
  if (locationId) {
    const { rows } = await client.query(
      `SELECT id, organization_id, company_id, branch_id, code, name, location_type, status
       FROM locations
       WHERE organization_id = $1 AND id = $2
       LIMIT 1`,
      [organizationId, locationId]
    );
    return rows[0] || null;
  }

  const baseCode = `WHL-${String(warehouseCode).trim().toUpperCase()}`.slice(0, 64);
  const { rows } = await client.query(
    `INSERT INTO locations (organization_id, company_id, branch_id, code, name, location_type, status)
     VALUES ($1, $2, $3, $4, $5, 'WAREHOUSE', 'ACTIVE')
     RETURNING id, organization_id, company_id, branch_id, code, name, location_type, status`,
    [organizationId, companyId, branchId, baseCode, warehouseName]
  );
  return rows[0];
}

async function insertWarehouse(
  client,
  {
    organizationId,
    companyId = null,
    branchId = null,
    locationId,
    code,
    name,
    warehouseType,
    pickingStrategy,
    restrictToAssignedUsers,
    allowPartialTransfers,
    settings = {},
    createdBy = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouses (
       organization_id,
       company_id,
       branch_id,
       location_id,
       code,
       name,
       warehouse_type,
       picking_strategy,
       restrict_to_assigned_users,
       allow_partial_transfers,
       settings,
       created_by,
       updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $12)
     RETURNING *`,
    [
      organizationId,
      companyId,
      branchId,
      locationId,
      code,
      name,
      warehouseType,
      pickingStrategy,
      restrictToAssignedUsers,
      allowPartialTransfers,
      JSON.stringify(settings || {}),
      createdBy
    ]
  );
  return rows[0];
}

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT w.*, l.code AS location_code
     FROM warehouses w
     INNER JOIN locations l ON l.organization_id = w.organization_id AND l.id = w.location_id
     WHERE w.organization_id = $1 AND w.id = $2
     LIMIT 1`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findWarehouseByCode(client, organizationId, code) {
  const { rows } = await client.query(
    `SELECT * FROM warehouses
     WHERE organization_id = $1 AND LOWER(TRIM(code)) = LOWER(TRIM($2))
     LIMIT 1`,
    [organizationId, code]
  );
  return rows[0] || null;
}

async function findWarehouseByLocationId(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT * FROM warehouses WHERE organization_id = $1 AND location_id = $2 LIMIT 1`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function updateWarehouse(client, organizationId, warehouseId, patch, updatedBy) {
  const { rows } = await client.query(
    `UPDATE warehouses
     SET name = COALESCE($3::varchar, name),
         warehouse_type = COALESCE($4::varchar, warehouse_type),
         picking_strategy = COALESCE($5::varchar, picking_strategy),
         restrict_to_assigned_users = COALESCE($6::boolean, restrict_to_assigned_users),
         allow_partial_transfers = COALESCE($7::boolean, allow_partial_transfers),
         status = COALESCE($8::varchar, status),
         settings = COALESCE($9::jsonb, settings),
         updated_by = $10::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      warehouseId,
      patch.name ?? null,
      patch.warehouseType ?? null,
      patch.pickingStrategy ?? null,
      patch.restrictToAssignedUsers ?? null,
      patch.allowPartialTransfers ?? null,
      patch.status ?? null,
      patch.settings ? JSON.stringify(patch.settings) : null,
      updatedBy
    ]
  );
  return rows[0] || null;
}

async function listWarehouses(client, organizationId, filters = {}) {
  const conditions = ['w.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.status) {
    conditions.push(`w.status = $${idx++}`);
    params.push(filters.status);
  }
  if (filters.warehouseType) {
    conditions.push(`w.warehouse_type = $${idx++}`);
    params.push(filters.warehouseType);
  }
  if (filters.branchId) {
    conditions.push(`w.branch_id = $${idx++}`);
    params.push(filters.branchId);
  }
  if (filters.search) {
    conditions.push(`(w.code ILIKE $${idx} OR w.name ILIKE $${idx})`);
    params.push(`%${filters.search}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM warehouses w WHERE ${whereSql}`,
    params
  );

  const page = Number(filters.page || 1);
  const pageSize = Number(filters.pageSize || 25);
  const offset = (page - 1) * pageSize;

  const { rows } = await client.query(
    `SELECT w.*, l.code AS location_code
     FROM warehouses w
     INNER JOIN locations l ON l.organization_id = w.organization_id AND l.id = w.location_id
     WHERE ${whereSql}
     ORDER BY w.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, pageSize, offset]
  );

  return { rows, totalItems: countRes.rows[0]?.total || 0 };
}

async function insertBin(
  client,
  {
    organizationId,
    warehouseId,
    parentBinId = null,
    code,
    name,
    binLevel,
    barcode = null,
    maxCapacityQty = null,
    pickPriority = 100,
    isPickable = true,
    isReceivable = true,
    status = 'ACTIVE'
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_bins (
       organization_id, warehouse_id, parent_bin_id, code, name, bin_level,
       barcode, max_capacity_qty, pick_priority, is_pickable, is_receivable, status
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *`,
    [
      organizationId,
      warehouseId,
      parentBinId,
      code,
      name,
      binLevel,
      barcode,
      maxCapacityQty,
      pickPriority,
      isPickable,
      isReceivable,
      status
    ]
  );
  return rows[0];
}

async function findBinById(client, organizationId, warehouseId, binId) {
  const { rows } = await client.query(
    `SELECT b.*,
            COALESCE((
              SELECT SUM(bb.on_hand_qty)::numeric(20, 4)
              FROM warehouse_bin_balances bb
              WHERE bb.organization_id = b.organization_id AND bb.bin_id = b.id
            ), 0.0000) AS current_on_hand_qty
     FROM warehouse_bins b
     WHERE b.organization_id = $1 AND b.warehouse_id = $2 AND b.id = $3
     LIMIT 1`,
    [organizationId, warehouseId, binId]
  );
  return rows[0] || null;
}

async function findDefaultBinByLevel(client, organizationId, warehouseId, binLevels) {
  const { rows } = await client.query(
    `SELECT *
     FROM warehouse_bins
     WHERE organization_id = $1
       AND warehouse_id = $2
       AND bin_level = ANY($3::varchar[])
       AND status = 'ACTIVE'
     ORDER BY pick_priority ASC, created_at ASC
     LIMIT 1`,
    [organizationId, warehouseId, binLevels]
  );
  return rows[0] || null;
}

async function listBinsForWarehouse(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT b.*,
            COALESCE((
              SELECT SUM(bb.on_hand_qty)::numeric(20, 4)
              FROM warehouse_bin_balances bb
              WHERE bb.organization_id = b.organization_id AND bb.bin_id = b.id
            ), 0.0000) AS current_on_hand_qty
     FROM warehouse_bins b
     WHERE b.organization_id = $1 AND b.warehouse_id = $2
     ORDER BY b.pick_priority ASC, b.code ASC`,
    [organizationId, warehouseId]
  );
  return rows;
}

async function updateBin(client, organizationId, warehouseId, binId, patch) {
  const { rows } = await client.query(
    `UPDATE warehouse_bins
     SET name = COALESCE($4::varchar, name),
         barcode = COALESCE($5::varchar, barcode),
         max_capacity_qty = COALESCE($6::numeric, max_capacity_qty),
         pick_priority = COALESCE($7::int, pick_priority),
         is_pickable = COALESCE($8::boolean, is_pickable),
         is_receivable = COALESCE($9::boolean, is_receivable),
         status = COALESCE($10::varchar, status),
         version = version + 1
     WHERE organization_id = $1 AND warehouse_id = $2 AND id = $3
     RETURNING *`,
    [
      organizationId,
      warehouseId,
      binId,
      patch.name ?? null,
      patch.barcode ?? null,
      patch.maxCapacityQty ?? null,
      patch.pickPriority ?? null,
      patch.isPickable ?? null,
      patch.isReceivable ?? null,
      patch.status ?? null
    ]
  );
  return rows[0] || null;
}

async function findAccessGrant(client, organizationId, warehouseId, userId) {
  if (!userId) return null;
  const { rows } = await client.query(
    `SELECT g.*, u.email AS user_email, u.full_name AS user_full_name
     FROM warehouse_access_grants g
     INNER JOIN users u ON u.id = g.user_id
     WHERE g.organization_id = $1 AND g.warehouse_id = $2 AND g.user_id = $3
     LIMIT 1`,
    [organizationId, warehouseId, userId]
  );
  return rows[0] || null;
}

async function listAccessGrants(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT g.*, u.email AS user_email, u.full_name AS user_full_name
     FROM warehouse_access_grants g
     INNER JOIN users u ON u.id = g.user_id
     WHERE g.organization_id = $1 AND g.warehouse_id = $2
     ORDER BY g.created_at DESC`,
    [organizationId, warehouseId]
  );
  return rows;
}

async function verifyOrgMemberExists(client, organizationId, userId) {
  const { rows } = await client.query(
    `SELECT id FROM organization_memberships
     WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'
     LIMIT 1`,
    [organizationId, userId]
  );
  return Boolean(rows[0]);
}

async function upsertAccessGrant(
  client,
  {
    organizationId,
    warehouseId,
    userId,
    canView,
    canManageBins,
    canPutaway,
    canPick,
    canTransferOut,
    canTransferIn,
    canManageTraceability,
    expiresAt = null,
    grantedBy = null,
    notes = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_access_grants (
       organization_id, warehouse_id, user_id,
       can_view, can_manage_bins, can_putaway, can_pick, can_transfer_out, can_transfer_in, can_manage_traceability,
       status, expires_at, granted_by, revoked_by, revoked_at, notes
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACTIVE',$11,$12,NULL,NULL,$13)
     ON CONFLICT (organization_id, warehouse_id, user_id)
     DO UPDATE SET
       can_view = EXCLUDED.can_view,
       can_manage_bins = EXCLUDED.can_manage_bins,
       can_putaway = EXCLUDED.can_putaway,
       can_pick = EXCLUDED.can_pick,
       can_transfer_out = EXCLUDED.can_transfer_out,
       can_transfer_in = EXCLUDED.can_transfer_in,
       can_manage_traceability = EXCLUDED.can_manage_traceability,
       status = 'ACTIVE',
       expires_at = EXCLUDED.expires_at,
       granted_by = EXCLUDED.granted_by,
       revoked_by = NULL,
       revoked_at = NULL,
       notes = EXCLUDED.notes,
       version = warehouse_access_grants.version + 1
     RETURNING *`,
    [
      organizationId,
      warehouseId,
      userId,
      canView,
      canManageBins,
      canPutaway,
      canPick,
      canTransferOut,
      canTransferIn,
      canManageTraceability,
      expiresAt,
      grantedBy,
      notes
    ]
  );
  return rows[0];
}

async function revokeAccessGrant(
  client,
  { organizationId, warehouseId, userId, revokedBy, reason }
) {
  const { rows } = await client.query(
    `UPDATE warehouse_access_grants
     SET status = 'REVOKED',
         revoked_by = $4::uuid,
         revoked_at = NOW(),
         notes = COALESCE($5::text, notes),
         version = version + 1
     WHERE organization_id = $1 AND warehouse_id = $2 AND user_id = $3
     RETURNING *`,
    [organizationId, warehouseId, userId, revokedBy, reason ?? null]
  );
  return rows[0] || null;
}

async function upsertLot(
  client,
  {
    organizationId,
    productId,
    variantId = null,
    batchNumber,
    manufactureDate = null,
    expiryDate = null,
    supplierId = null,
    qcStatus = 'RELEASED',
    qcNotes = null,
    actorUserId = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_lots (
       organization_id, product_id, variant_id, batch_number,
       manufacture_date, expiry_date, supplier_id, qc_status, qc_notes, qc_updated_by, qc_updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
     ON CONFLICT (organization_id, product_id, batch_number)
     DO UPDATE SET
       manufacture_date = COALESCE(EXCLUDED.manufacture_date, warehouse_lots.manufacture_date),
       expiry_date = COALESCE(EXCLUDED.expiry_date, warehouse_lots.expiry_date),
       supplier_id = COALESCE(EXCLUDED.supplier_id, warehouse_lots.supplier_id),
       version = warehouse_lots.version + 1
     RETURNING id, organization_id, product_id, variant_id, batch_number,
               manufacture_date::text AS manufacture_date, expiry_date::text AS expiry_date,
               supplier_id, qc_status, qc_notes, qc_updated_by, qc_updated_at, version, created_at, updated_at`,
    [
      organizationId,
      productId,
      variantId,
      batchNumber,
      manufactureDate,
      expiryDate,
      supplierId,
      qcStatus,
      qcNotes,
      actorUserId
    ]
  );
  return rows[0];
}

async function findLotById(client, organizationId, lotId) {
  const { rows } = await client.query(
    `SELECT l.id, l.organization_id, l.product_id, l.variant_id, l.batch_number,
            l.manufacture_date::text AS manufacture_date, l.expiry_date::text AS expiry_date,
            l.supplier_id, l.qc_status, l.qc_notes, l.version, l.created_at, l.updated_at,
            p.sku, p.name AS product_name
     FROM warehouse_lots l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     WHERE l.organization_id = $1 AND l.id = $2
     LIMIT 1`,
    [organizationId, lotId]
  );
  return rows[0] || null;
}

async function findLotByBatch(client, organizationId, productId, batchNumber) {
  const { rows } = await client.query(
    `SELECT l.id, l.organization_id, l.product_id, l.variant_id, l.batch_number,
            l.manufacture_date::text AS manufacture_date, l.expiry_date::text AS expiry_date,
            l.supplier_id, l.qc_status, l.qc_notes, l.version, l.created_at, l.updated_at
     FROM warehouse_lots l
     WHERE l.organization_id = $1 AND l.product_id = $2 AND l.batch_number = $3
     LIMIT 1`,
    [organizationId, productId, batchNumber]
  );
  return rows[0] || null;
}

async function updateLotQcStatus(
  client,
  { organizationId, lotId, qcStatus, qcNotes, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE warehouse_lots
     SET qc_status = $3::varchar,
         qc_notes = COALESCE($4::text, qc_notes),
         qc_updated_by = $5::uuid,
         qc_updated_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING id, organization_id, product_id, variant_id, batch_number,
               manufacture_date::text AS manufacture_date, expiry_date::text AS expiry_date,
               supplier_id, qc_status, qc_notes, version, created_at, updated_at`,
    [organizationId, lotId, qcStatus, qcNotes ?? null, actorUserId]
  );
  return rows[0] || null;
}

async function listLots(client, organizationId, filters = {}) {
  const conditions = ['l.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.productId) {
    conditions.push(`l.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.batchNumber) {
    conditions.push(`l.batch_number ILIKE $${idx++}`);
    params.push(`%${filters.batchNumber}%`);
  }
  if (filters.expiringWithinDays !== undefined && filters.expiringWithinDays !== null) {
    conditions.push(
      `l.expiry_date IS NOT NULL AND l.expiry_date <= (CURRENT_DATE + ($${idx++}::int * INTERVAL '1 day'))`
    );
    params.push(Number(filters.expiringWithinDays));
  }

  const { rows } = await client.query(
    `SELECT l.id, l.organization_id, l.product_id, l.variant_id, l.batch_number,
            l.manufacture_date::text AS manufacture_date, l.expiry_date::text AS expiry_date,
            l.supplier_id, l.qc_status, l.qc_notes, l.version, l.created_at, l.updated_at,
            p.sku, p.name AS product_name
     FROM warehouse_lots l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY l.expiry_date ASC NULLS LAST, l.created_at DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function findSerialByNumber(client, organizationId, productId, serialNumber) {
  const { rows } = await client.query(
    `SELECT * FROM warehouse_serials
     WHERE organization_id = $1 AND product_id = $2 AND serial_number = $3
     LIMIT 1`,
    [organizationId, productId, serialNumber]
  );
  return rows[0] || null;
}

async function insertSerial(
  client,
  {
    organizationId,
    productId,
    variantId = null,
    serialNumber,
    lotId = null,
    warehouseId,
    binId = null,
    status = 'IN_STOCK',
    lastTransactionId = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_serials (
       organization_id, product_id, variant_id, serial_number, lot_id,
       current_warehouse_id, current_bin_id, status, last_transaction_id
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      organizationId,
      productId,
      variantId,
      serialNumber,
      lotId,
      warehouseId,
      binId,
      status,
      lastTransactionId
    ]
  );
  return rows[0];
}

async function updateSerialLocationAndStatus(
  client,
  {
    organizationId,
    serialId,
    warehouseId = undefined,
    binId = undefined,
    status,
    lastTransactionId = null,
    notes = undefined
  }
) {
  const { rows } = await client.query(
    `UPDATE warehouse_serials
     SET current_warehouse_id = CASE WHEN $3::boolean THEN $4::uuid ELSE current_warehouse_id END,
         current_bin_id = CASE WHEN $5::boolean THEN $6::uuid ELSE current_bin_id END,
         status = COALESCE($7::varchar, status),
         last_transaction_id = COALESCE($8::uuid, last_transaction_id),
         notes = COALESCE($9::text, notes),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      serialId,
      warehouseId !== undefined,
      warehouseId ?? null,
      binId !== undefined,
      binId ?? null,
      status ?? null,
      lastTransactionId ?? null,
      notes ?? null
    ]
  );
  return rows[0] || null;
}

async function listSerials(client, organizationId, filters = {}) {
  const conditions = ['s.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.productId) {
    conditions.push(`s.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.warehouseId) {
    conditions.push(`s.current_warehouse_id = $${idx++}`);
    params.push(filters.warehouseId);
  }
  if (filters.serialNumber) {
    conditions.push(`s.serial_number ILIKE $${idx++}`);
    params.push(`%${filters.serialNumber}%`);
  }

  const { rows } = await client.query(
    `SELECT s.*,
            p.sku,
            p.name AS product_name,
            l.batch_number,
            w.code AS warehouse_code,
            b.code AS bin_code
     FROM warehouse_serials s
     INNER JOIN products p ON p.organization_id = s.organization_id AND p.id = s.product_id
     LEFT JOIN warehouse_lots l ON l.organization_id = s.organization_id AND l.id = s.lot_id
     LEFT JOIN warehouses w ON w.organization_id = s.organization_id AND w.id = s.current_warehouse_id
     LEFT JOIN warehouse_bins b ON b.organization_id = s.organization_id AND b.id = s.current_bin_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY s.updated_at DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function ensureAndLockBinBalance(
  client,
  { organizationId, warehouseId, binId, productId, variantId = null, lotId = null, baseUomId }
) {
  await client.query(
    `INSERT INTO warehouse_bin_balances (
       organization_id, warehouse_id, bin_id, product_id, variant_id, lot_id, base_uom_id
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (
       organization_id,
       bin_id,
       product_id,
       COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid),
       COALESCE(lot_id, '00000000-0000-0000-0000-000000000000'::uuid)
     ) DO NOTHING`,
    [organizationId, warehouseId, binId, productId, variantId, lotId, baseUomId]
  );

  const { rows } = await client.query(
    `SELECT *
     FROM warehouse_bin_balances
     WHERE organization_id = $1
       AND bin_id = $2
       AND product_id = $3
       AND COALESCE(variant_id, $4::uuid) = COALESCE($5::uuid, $4::uuid)
       AND COALESCE(lot_id, $4::uuid) = COALESCE($6::uuid, $4::uuid)
     FOR UPDATE`,
    [organizationId, binId, productId, ZERO_UUID, variantId, lotId]
  );
  return rows[0];
}

async function updateBinBalanceQty(client, { organizationId, id, onHandQty, reservedQty }) {
  const { rows } = await client.query(
    `UPDATE warehouse_bin_balances
     SET on_hand_qty = $3,
         reserved_qty = $4,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, onHandQty, reservedQty]
  );
  return rows[0];
}

async function listBinBalancesForWarehouse(client, organizationId, warehouseId, filters = {}) {
  const conditions = ['bb.organization_id = $1', 'bb.warehouse_id = $2'];
  const params = [organizationId, warehouseId];
  let idx = 3;

  if (filters.productId) {
    conditions.push(`bb.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.variantId) {
    conditions.push(`bb.variant_id = $${idx++}`);
    params.push(filters.variantId);
  }
  if (!filters.includeZero) {
    conditions.push('bb.on_hand_qty > 0');
  }

  const { rows } = await client.query(
    `SELECT bb.*,
            b.code AS bin_code,
            b.name AS bin_name,
            b.bin_level,
            b.status AS bin_status,
            b.is_pickable,
            b.pick_priority,
            p.sku,
            p.name AS product_name,
            u.code AS base_uom_code,
            l.batch_number,
            l.expiry_date::text AS expiry_date,
            l.qc_status,
            l.created_at AS lot_created_at
     FROM warehouse_bin_balances bb
     INNER JOIN warehouse_bins b ON b.organization_id = bb.organization_id AND b.id = bb.bin_id
     INNER JOIN products p ON p.organization_id = bb.organization_id AND p.id = bb.product_id
     INNER JOIN units_of_measure u ON u.organization_id = bb.organization_id AND u.id = bb.base_uom_id
     LEFT JOIN warehouse_lots l ON l.organization_id = bb.organization_id AND l.id = bb.lot_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY b.pick_priority ASC, b.code ASC, p.sku ASC`,
    params
  );
  return rows;
}

async function getProductWarehouseStockSummary(
  client,
  organizationId,
  warehouseId,
  locationId,
  productId,
  variantId = null
) {
  const { rows: invRows } = await client.query(
    `SELECT COALESCE(SUM(on_hand_qty), 0.0000)::numeric(20, 4) AS warehouse_on_hand
     FROM inventory_stock_balances
     WHERE organization_id = $1
       AND location_id = $2
       AND product_id = $3
       AND COALESCE(variant_id, $4::uuid) = COALESCE($5::uuid, $4::uuid)`,
    [organizationId, locationId, productId, ZERO_UUID, variantId]
  );

  const { rows: binRows } = await client.query(
    `SELECT COALESCE(SUM(on_hand_qty), 0.0000)::numeric(20, 4) AS assigned_in_bins
     FROM warehouse_bin_balances
     WHERE organization_id = $1
       AND warehouse_id = $2
       AND product_id = $3
       AND COALESCE(variant_id, $4::uuid) = COALESCE($5::uuid, $4::uuid)`,
    [organizationId, warehouseId, productId, ZERO_UUID, variantId]
  );

  return {
    warehouseOnHand: invRows[0]?.warehouse_on_hand || '0.0000',
    assignedInBins: binRows[0]?.assigned_in_bins || '0.0000'
  };
}

async function computeWarehouseBinReconciliation(client, organizationId, warehouseId, locationId) {
  const { rows: invAggs } = await client.query(
    `SELECT b.product_id,
            p.sku,
            p.name AS product_name,
            COALESCE(b.variant_id, '00000000-0000-0000-0000-000000000000'::uuid) AS variant_key,
            COALESCE(SUM(b.on_hand_qty), 0.0000)::numeric(20, 4) AS warehouse_on_hand
     FROM inventory_stock_balances b
     INNER JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
     WHERE b.organization_id = $1 AND b.location_id = $2
     GROUP BY b.product_id, p.sku, p.name, COALESCE(b.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [organizationId, locationId]
  );

  const { rows: binAggs } = await client.query(
    `SELECT product_id,
            COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid) AS variant_key,
            COALESCE(SUM(on_hand_qty), 0.0000)::numeric(20, 4) AS bin_assigned
     FROM warehouse_bin_balances
     WHERE organization_id = $1 AND warehouse_id = $2
     GROUP BY product_id, COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [organizationId, warehouseId]
  );

  return { invAggs, binAggs };
}

async function insertTask(
  client,
  {
    organizationId,
    taskNumber,
    warehouseId,
    taskType,
    status = 'COMPLETED',
    productId,
    variantId = null,
    uomId,
    plannedQty,
    completedQty,
    sourceBinId = null,
    destinationBinId = null,
    lotId = null,
    serialNumbers = [],
    referenceType = null,
    referenceId = null,
    referenceCode = null,
    inventoryTxId = null,
    completedBy = null,
    notes = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_tasks (
       organization_id, task_number, warehouse_id, task_type, status,
       product_id, variant_id, uom_id, planned_qty, completed_qty,
       source_bin_id, destination_bin_id, lot_id, serial_numbers,
       reference_type, reference_id, reference_code, inventory_tx_id,
       completed_by, completed_at, notes
     )
     VALUES ($1,$2,$3,$4,$5::varchar,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,CASE WHEN $5::varchar = 'COMPLETED' THEN NOW() ELSE NULL END,$20)
     RETURNING *`,
    [
      organizationId,
      taskNumber,
      warehouseId,
      taskType,
      status,
      productId,
      variantId,
      uomId,
      plannedQty,
      completedQty,
      sourceBinId,
      destinationBinId,
      lotId,
      JSON.stringify(serialNumbers || []),
      referenceType,
      referenceId,
      referenceCode,
      inventoryTxId,
      completedBy,
      notes
    ]
  );
  return rows[0];
}

async function listTasks(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT t.*,
            p.sku,
            p.name AS product_name,
            sb.code AS source_bin_code,
            db.code AS destination_bin_code,
            l.batch_number
     FROM warehouse_tasks t
     INNER JOIN products p ON p.organization_id = t.organization_id AND p.id = t.product_id
     LEFT JOIN warehouse_bins sb ON sb.organization_id = t.organization_id AND sb.id = t.source_bin_id
     LEFT JOIN warehouse_bins db ON db.organization_id = t.organization_id AND db.id = t.destination_bin_id
     LEFT JOIN warehouse_lots l ON l.organization_id = t.organization_id AND l.id = t.lot_id
     WHERE t.organization_id = $1 AND t.warehouse_id = $2
     ORDER BY t.created_at DESC
     LIMIT 50`,
    [organizationId, warehouseId]
  );
  return rows;
}

async function insertTraceEvent(
  client,
  {
    organizationId,
    productId,
    variantId = null,
    lotId = null,
    serialId = null,
    warehouseId = null,
    binId = null,
    eventType,
    quantityDelta = null,
    uomId = null,
    inventoryTxId = null,
    transferId = null,
    taskId = null,
    actorUserId = null,
    notes = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_trace_events (
       organization_id, product_id, variant_id, lot_id, serial_id,
       warehouse_id, bin_id, event_type, quantity_delta, uom_id,
       inventory_tx_id, transfer_id, task_id, actor_user_id, notes
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      organizationId,
      productId,
      variantId,
      lotId,
      serialId,
      warehouseId,
      binId,
      eventType,
      quantityDelta,
      uomId,
      inventoryTxId,
      transferId,
      taskId,
      actorUserId,
      notes
    ]
  );
  return rows[0];
}

async function listTraceEvents(client, organizationId, filters = {}) {
  const conditions = ['te.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.productId) {
    conditions.push(`te.product_id = $${idx++}`);
    params.push(filters.productId);
  }
  if (filters.warehouseId) {
    conditions.push(`te.warehouse_id = $${idx++}`);
    params.push(filters.warehouseId);
  }
  if (filters.batchNumber) {
    conditions.push(`l.batch_number = $${idx++}`);
    params.push(filters.batchNumber);
  }
  if (filters.serialNumber) {
    conditions.push(`s.serial_number = $${idx++}`);
    params.push(filters.serialNumber);
  }

  const { rows } = await client.query(
    `SELECT te.*,
            p.sku,
            p.name AS product_name,
            l.batch_number,
            s.serial_number,
            w.code AS warehouse_code,
            b.code AS bin_code
     FROM warehouse_trace_events te
     INNER JOIN products p ON p.organization_id = te.organization_id AND p.id = te.product_id
     LEFT JOIN warehouse_lots l ON l.organization_id = te.organization_id AND l.id = te.lot_id
     LEFT JOIN warehouse_serials s ON s.organization_id = te.organization_id AND s.id = te.serial_id
     LEFT JOIN warehouses w ON w.organization_id = te.organization_id AND w.id = te.warehouse_id
     LEFT JOIN warehouse_bins b ON b.organization_id = te.organization_id AND b.id = te.bin_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY te.sequence_no ASC
     LIMIT 100`,
    params
  );
  return rows;
}

async function insertTransfer(
  client,
  {
    organizationId,
    transferNumber,
    sourceWarehouseId,
    destinationWarehouseId,
    transferMode,
    status,
    priority,
    expectedDeliveryAt = null,
    requestedBy = null,
    approvedBy = null,
    notes = null,
    idempotencyKey = null,
    requestHash = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_transfers (
       organization_id, transfer_number, source_warehouse_id, destination_warehouse_id,
       transfer_mode, status, priority, expected_delivery_at,
       requested_by, requested_at, approved_by, approved_at, notes, idempotency_key, request_hash
     )
     VALUES ($1,$2,$3,$4,$5,$6::varchar,$7,$8,$9,NOW(),$10,CASE WHEN $6::varchar = 'APPROVED' THEN NOW() ELSE NULL END,$11,$12,$13)
     RETURNING *`,
    [
      organizationId,
      transferNumber,
      sourceWarehouseId,
      destinationWarehouseId,
      transferMode,
      status,
      priority,
      expectedDeliveryAt,
      requestedBy,
      approvedBy,
      notes,
      idempotencyKey,
      requestHash
    ]
  );
  return rows[0];
}

async function insertTransferLine(
  client,
  {
    organizationId,
    transferId,
    lineNumber,
    productId,
    variantId = null,
    uomId,
    requestedQty,
    sourceBinId = null,
    destinationBinId = null,
    lotId = null,
    batchNumber = null,
    serialNumbers = [],
    expiryDate = null,
    notes = null
  }
) {
  const { rows } = await client.query(
    `INSERT INTO warehouse_transfer_lines (
       organization_id, transfer_id, line_number, product_id, variant_id, uom_id,
       requested_qty, source_bin_id, destination_bin_id, lot_id, batch_number, serial_numbers, expiry_date, notes
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
     RETURNING id, organization_id, transfer_id, line_number, product_id, variant_id, uom_id,
               requested_qty, dispatched_qty, received_qty, source_bin_id, destination_bin_id,
               lot_id, batch_number, serial_numbers, expiry_date::text AS expiry_date, notes, created_at`,
    [
      organizationId,
      transferId,
      lineNumber,
      productId,
      variantId,
      uomId,
      requestedQty,
      sourceBinId,
      destinationBinId,
      lotId,
      batchNumber,
      JSON.stringify(serialNumbers || []),
      expiryDate,
      notes
    ]
  );
  return rows[0];
}

async function findTransferById(client, organizationId, transferId, { forUpdate = false } = {}) {
  const lockSql = forUpdate ? 'FOR UPDATE OF t' : '';
  const { rows } = await client.query(
    `SELECT t.*,
            sw.code AS source_warehouse_code,
            sw.name AS source_warehouse_name,
            dw.code AS destination_warehouse_code,
            dw.name AS destination_warehouse_name
     FROM warehouse_transfers t
     INNER JOIN warehouses sw ON sw.organization_id = t.organization_id AND sw.id = t.source_warehouse_id
     INNER JOIN warehouses dw ON dw.organization_id = t.organization_id AND dw.id = t.destination_warehouse_id
     WHERE t.organization_id = $1 AND t.id = $2
     LIMIT 1 ${lockSql}`,
    [organizationId, transferId]
  );
  return rows[0] || null;
}

async function listTransferLines(client, organizationId, transferId) {
  const { rows } = await client.query(
    `SELECT tl.id, tl.organization_id, tl.transfer_id, tl.line_number, tl.product_id, tl.variant_id,
            tl.uom_id, tl.requested_qty, tl.dispatched_qty, tl.received_qty,
            tl.source_bin_id, tl.destination_bin_id, tl.lot_id, tl.batch_number,
            tl.serial_numbers, tl.expiry_date::text AS expiry_date, tl.notes,
            p.sku, p.name AS product_name, u.code AS uom_code
     FROM warehouse_transfer_lines tl
     INNER JOIN products p ON p.organization_id = tl.organization_id AND p.id = tl.product_id
     INNER JOIN units_of_measure u ON u.organization_id = tl.organization_id AND u.id = tl.uom_id
     WHERE tl.organization_id = $1 AND tl.transfer_id = $2
     ORDER BY tl.line_number ASC`,
    [organizationId, transferId]
  );
  return rows;
}

async function listTransfers(client, organizationId, filters = {}) {
  const conditions = ['t.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (filters.warehouseId) {
    conditions.push(`(t.source_warehouse_id = $${idx} OR t.destination_warehouse_id = $${idx})`);
    params.push(filters.warehouseId);
    idx++;
  }

  const { rows } = await client.query(
    `SELECT t.*,
            sw.code AS source_warehouse_code,
            sw.name AS source_warehouse_name,
            dw.code AS destination_warehouse_code,
            dw.name AS destination_warehouse_name
     FROM warehouse_transfers t
     INNER JOIN warehouses sw ON sw.organization_id = t.organization_id AND sw.id = t.source_warehouse_id
     INNER JOIN warehouses dw ON dw.organization_id = t.organization_id AND dw.id = t.destination_warehouse_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.created_at DESC
     LIMIT 50`,
    params
  );
  return rows;
}

async function updateTransferState(
  client,
  {
    organizationId,
    transferId,
    status,
    approvedBy = null,
    rejectedBy = null,
    rejectionReason = null,
    dispatchedBy = null,
    dispatchInventoryTxId = null,
    receivedBy = null
  }
) {
  const { rows } = await client.query(
    `UPDATE warehouse_transfers
     SET status = $3::varchar,
         approved_by = COALESCE($4::uuid, approved_by),
         approved_at = CASE WHEN $4::uuid IS NOT NULL THEN NOW() ELSE approved_at END,
         rejected_by = COALESCE($5::uuid, rejected_by),
         rejected_at = CASE WHEN $5::uuid IS NOT NULL THEN NOW() ELSE rejected_at END,
         rejection_reason = COALESCE($6::text, rejection_reason),
         dispatched_by = COALESCE($7::uuid, dispatched_by),
         dispatched_at = CASE WHEN $7::uuid IS NOT NULL THEN NOW() ELSE dispatched_at END,
         dispatch_inventory_tx_id = COALESCE($8::uuid, dispatch_inventory_tx_id),
         received_by = COALESCE($9::uuid, received_by),
         received_at = CASE WHEN $9::uuid IS NOT NULL THEN NOW() ELSE received_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      transferId,
      status,
      approvedBy,
      rejectedBy,
      rejectionReason,
      dispatchedBy,
      dispatchInventoryTxId,
      receivedBy
    ]
  );
  return rows[0] || null;
}

async function updateTransferLineQuantities(
  client,
  { organizationId, lineId, dispatchedQty, receivedQty }
) {
  const { rows } = await client.query(
    `UPDATE warehouse_transfer_lines
     SET dispatched_qty = COALESCE($3::numeric, dispatched_qty),
         received_qty = COALESCE($4::numeric, received_qty)
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, lineId, dispatchedQty ?? null, receivedQty ?? null]
  );
  return rows[0] || null;
}

async function findProductAndConversions(client, organizationId, productId) {
  const { rows: pRows } = await client.query(
    `SELECT id, sku, name, product_type, tracking_type, default_uom_id, standard_cost, inventory_config, status
     FROM products
     WHERE organization_id = $1 AND id = $2
     LIMIT 1`,
    [organizationId, productId]
  );
  const { rows: conversions } = await client.query(
    `SELECT id, from_uom_id, to_uom_id, conversion_factor, status
     FROM uom_conversions
     WHERE organization_id = $1`,
    [organizationId]
  );
  return { product: pRows[0] || null, conversions };
}

module.exports = {
  allocateSequenceNumber,
  ensureSystemTransitLocation,
  findOrCreateWarehouseLocation,
  insertWarehouse,
  findWarehouseById,
  findWarehouseByCode,
  findWarehouseByLocationId,
  updateWarehouse,
  listWarehouses,
  insertBin,
  findBinById,
  findDefaultBinByLevel,
  listBinsForWarehouse,
  updateBin,
  findAccessGrant,
  listAccessGrants,
  verifyOrgMemberExists,
  upsertAccessGrant,
  revokeAccessGrant,
  upsertLot,
  findLotById,
  findLotByBatch,
  updateLotQcStatus,
  listLots,
  findSerialByNumber,
  insertSerial,
  updateSerialLocationAndStatus,
  listSerials,
  ensureAndLockBinBalance,
  updateBinBalanceQty,
  listBinBalancesForWarehouse,
  getProductWarehouseStockSummary,
  computeWarehouseBinReconciliation,
  insertTask,
  listTasks,
  insertTraceEvent,
  listTraceEvents,
  insertTransfer,
  insertTransferLine,
  findTransferById,
  listTransferLines,
  listTransfers,
  updateTransferState,
  updateTransferLineQuantities,
  findProductAndConversions
};
