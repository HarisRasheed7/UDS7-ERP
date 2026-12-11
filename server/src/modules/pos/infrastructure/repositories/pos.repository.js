'use strict';

function buildLimitOffset(query = {}) {
  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
  return { limit, offset };
}

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO pos_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = pos_sequence_counters.last_value + 1
     RETURNING last_value`,
    [organizationId, sequenceKey]
  );
  const seq = Number(rows[0].last_value);
  return `${prefix}-${String(seq).padStart(6, '0')}`;
}

async function findIdempotencyRecord(client, organizationId, operationScope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT *
     FROM pos_idempotency_records
     WHERE organization_id = $1 AND operation_scope = $2 AND idempotency_key = $3`,
    [organizationId, operationScope, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertIdempotencyRecord(
  client,
  { organizationId, operationScope, idempotencyKey, requestHash, responseStatus, responseBody }
) {
  const { rows } = await client.query(
    `INSERT INTO pos_idempotency_records (
       organization_id, operation_scope, idempotency_key,
       request_hash, response_status, response_body
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (organization_id, operation_scope, idempotency_key) DO NOTHING
     RETURNING *`,
    [
      organizationId,
      operationScope,
      idempotencyKey,
      requestHash,
      responseStatus,
      JSON.stringify(responseBody)
    ]
  );
  return rows[0] || null;
}

async function insertAuditEvent(
  client,
  {
    organizationId,
    entityType,
    entityId,
    documentNumber,
    eventType,
    actorUserId = null,
    summary,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO pos_audit_events (
       organization_id, entity_type, entity_id, document_number,
       event_type, actor_user_id, summary, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING *`,
    [
      organizationId,
      entityType,
      entityId,
      documentNumber,
      eventType,
      actorUserId,
      summary,
      JSON.stringify(metadata)
    ]
  );
  return rows[0];
}

async function listAuditEvents(client, organizationId, entityType, entityId) {
  const { rows } = await client.query(
    `SELECT *
     FROM pos_audit_events
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3
     ORDER BY sequence_no ASC`,
    [organizationId, entityType, entityId]
  );
  return rows;
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT * FROM locations WHERE organization_id = $1 AND id = $2`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT * FROM warehouses WHERE organization_id = $1 AND id = $2`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findCustomerById(client, organizationId, customerId, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT * FROM customers WHERE organization_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [organizationId, customerId]
  );
  return rows[0] || null;
}

async function computeCustomerOpenExposure(client, organizationId, customerId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(total_amount), 0)::NUMERIC(20, 4) AS open_exposure
     FROM sales_orders
     WHERE organization_id = $1
       AND customer_id = $2
       AND status IN ('CONFIRMED', 'PARTIALLY_FULFILLED')`,
    [organizationId, customerId]
  );
  return rows[0]?.open_exposure || '0.0000';
}

async function findProductWithTaxById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT p.*, tp.rate_percent AS default_tax_rate_percent, u.code AS uom_code
     FROM products p
     LEFT JOIN tax_profiles tp
       ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = p.organization_id AND u.id = p.default_uom_id
     WHERE p.organization_id = $1 AND p.id = $2`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findVariantById(client, organizationId, variantId, productId) {
  const { rows } = await client.query(
    `SELECT * FROM product_variants
     WHERE organization_id = $1 AND id = $2 AND product_id = $3`,
    [organizationId, variantId, productId]
  );
  return rows[0] || null;
}

async function findUomById(client, organizationId, uomId) {
  const { rows } = await client.query(
    `SELECT * FROM units_of_measure WHERE organization_id = $1 AND id = $2`,
    [organizationId, uomId]
  );
  return rows[0] || null;
}

/**
 * Resolves barcode matches cleanly (exact barcode_value or exact SKU) and text search tiles,
 * optionally joined with location stock availability for live cashier feedback.
 */
async function lookupPosCatalogItems(
  client,
  organizationId,
  { barcode = null, search = null, locationId = null, limit = 30 }
) {
  const cleanLimit = Math.min(100, Math.max(1, Number(limit) || 30));

  if (barcode && String(barcode).trim()) {
    const codeNorm = String(barcode).trim().toLowerCase();
    const params = [organizationId, codeNorm];
    let stockSelect = `NULL::NUMERIC(20,4) AS available_qty`;
    let stockJoin = '';
    if (locationId) {
      params.push(locationId);
      stockSelect = `COALESCE(SUM(GREATEST(0, isb.on_hand_qty - isb.reserved_qty)), 0)::NUMERIC(20,4) AS available_qty`;
      stockJoin = `LEFT JOIN inventory_stock_balances isb
         ON isb.organization_id = p.organization_id
        AND isb.product_id = p.id
        AND isb.location_id = $3`;
    }
    const { rows } = await client.query(
      `SELECT p.id AS product_id,
              p.sku,
              p.name,
              p.product_type,
              p.default_uom_id AS uom_id,
              u.code AS uom_code,
              pb.variant_id,
              pv.variant_sku,
              pv.name AS variant_name,
              pb.barcode_value,
              COALESCE(pv.selling_price_override, p.selling_price) AS selling_price,
              COALESCE(tp.rate_percent, 0) AS tax_rate_pct,
              ${stockSelect}
       FROM products p
       LEFT JOIN product_barcodes pb
         ON pb.organization_id = p.organization_id AND pb.product_id = p.id
       LEFT JOIN product_variants pv
         ON pv.organization_id = p.organization_id AND pv.id = pb.variant_id
       LEFT JOIN tax_profiles tp
         ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id
       LEFT JOIN units_of_measure u
         ON u.organization_id = p.organization_id AND u.id = p.default_uom_id
       ${stockJoin}
       WHERE p.organization_id = $1
         AND p.status = 'ACTIVE'
         AND (
           LOWER(TRIM(pb.barcode_value)) = $2
           OR LOWER(TRIM(p.sku)) = $2
           OR LOWER(TRIM(pv.variant_sku)) = $2
         )
       GROUP BY p.id, p.sku, p.name, p.product_type, p.default_uom_id, u.code,
                pb.variant_id, pv.variant_sku, pv.name, pb.barcode_value,
                pv.selling_price_override, p.selling_price, tp.rate_percent
       LIMIT 10`,
      params
    );
    return rows;
  }

  const params = [organizationId];
  let locationIdx = null;
  let stockSelect = `NULL::NUMERIC(20,4) AS available_qty`;
  let stockJoin = '';
  if (locationId) {
    params.push(locationId);
    locationIdx = params.length;
    stockSelect = `COALESCE(SUM(GREATEST(0, isb.on_hand_qty - isb.reserved_qty)), 0)::NUMERIC(20,4) AS available_qty`;
    stockJoin = `LEFT JOIN inventory_stock_balances isb
       ON isb.organization_id = p.organization_id
      AND isb.product_id = p.id
      AND isb.location_id = $${locationIdx}`;
  }

  const conditions = [`p.organization_id = $1`, `p.status = 'ACTIVE'`];
  if (search && String(search).trim()) {
    params.push(`%${String(search).trim()}%`);
    const sIdx = params.length;
    conditions.push(`(p.sku ILIKE $${sIdx} OR p.name ILIKE $${sIdx} OR pb.barcode_value ILIKE $${sIdx})`);
  }

  params.push(cleanLimit);
  const limitIdx = params.length;

  const { rows } = await client.query(
    `SELECT p.id AS product_id,
            p.sku,
            p.name,
            p.product_type,
            p.default_uom_id AS uom_id,
            u.code AS uom_code,
            NULL::uuid AS variant_id,
            MAX(pb.barcode_value) AS barcode_value,
            p.selling_price,
            COALESCE(tp.rate_percent, 0) AS tax_rate_pct,
            ${stockSelect}
     FROM products p
     LEFT JOIN product_barcodes pb
       ON pb.organization_id = p.organization_id AND pb.product_id = p.id
     LEFT JOIN tax_profiles tp
       ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = p.organization_id AND u.id = p.default_uom_id
     ${stockJoin}
     WHERE ${conditions.join(' AND ')}
     GROUP BY p.id, p.sku, p.name, p.product_type, p.default_uom_id, u.code, p.selling_price, tp.rate_percent
     ORDER BY p.name ASC
     LIMIT $${limitIdx}`,
    params
  );
  return rows;
}

module.exports = {
  buildLimitOffset,
  allocateSequenceNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertAuditEvent,
  listAuditEvents,
  findLocationById,
  findWarehouseById,
  findCustomerById,
  computeCustomerOpenExposure,
  findProductWithTaxById,
  findVariantById,
  findUomById,
  lookupPosCatalogItems
};
