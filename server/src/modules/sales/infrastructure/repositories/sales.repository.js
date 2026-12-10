'use strict';

function buildLimitOffset(query = {}) {
  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
  return { limit, offset };
}

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO sales_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = sales_sequence_counters.last_value + 1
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
     FROM sales_idempotency_records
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
    `INSERT INTO sales_idempotency_records (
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

async function insertDocumentEvent(
  client,
  {
    organizationId,
    documentType,
    documentId,
    documentNumber,
    eventType,
    fromStatus = null,
    toStatus = null,
    actorUserId = null,
    summary,
    metadata = {}
  }
) {
  const { rows } = await client.query(
    `INSERT INTO sales_document_events (
       organization_id, document_type, document_id, document_number,
       event_type, from_status, to_status, actor_user_id, summary, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     RETURNING *`,
    [
      organizationId,
      documentType,
      documentId,
      documentNumber,
      eventType,
      fromStatus,
      toStatus,
      actorUserId,
      summary,
      JSON.stringify(metadata)
    ]
  );
  return rows[0];
}

async function listDocumentEvents(client, organizationId, documentType, documentId) {
  const { rows } = await client.query(
    `SELECT *
     FROM sales_document_events
     WHERE organization_id = $1 AND document_type = $2 AND document_id = $3
     ORDER BY sequence_no ASC`,
    [organizationId, documentType, documentId]
  );
  return rows;
}

async function findCustomerById(client, organizationId, customerId, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT * FROM customers WHERE organization_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [organizationId, customerId]
  );
  return rows[0] || null;
}

async function computeCustomerOpenOrderExposure(
  client,
  organizationId,
  customerId,
  excludeOrderId = null
) {
  const params = [organizationId, customerId];
  let excludeClause = '';
  if (excludeOrderId) {
    params.push(excludeOrderId);
    excludeClause = ` AND so.id <> $3`;
  }
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(
       CASE
         WHEN so.status = 'CONFIRMED' THEN so.total_amount
         WHEN so.status = 'PARTIALLY_FULFILLED' THEN GREATEST(
           0,
           so.total_amount - COALESCE((
             SELECT SUM(sd.total_delivered_amount + sd.total_tax_amount)
             FROM sales_deliveries sd
             WHERE sd.organization_id = so.organization_id AND sd.sales_order_id = so.id
           ), 0)
         )
         ELSE 0
       END
     ), 0)::NUMERIC(20, 4) AS open_exposure
     FROM sales_orders so
     WHERE so.organization_id = $1
       AND so.customer_id = $2
       AND so.status IN ('CONFIRMED', 'PARTIALLY_FULFILLED')${excludeClause}`,
    params
  );
  return rows[0]?.open_exposure || '0.0000';
}

async function findWarehouseById(client, organizationId, warehouseId) {
  const { rows } = await client.query(
    `SELECT * FROM warehouses WHERE organization_id = $1 AND id = $2`,
    [organizationId, warehouseId]
  );
  return rows[0] || null;
}

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT * FROM locations WHERE organization_id = $1 AND id = $2`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findProductWithTaxById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT p.*, tp.rate_percent AS default_tax_rate_percent
     FROM products p
     LEFT JOIN tax_profiles tp
       ON tp.organization_id = p.organization_id AND tp.id = p.tax_profile_id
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

module.exports = {
  buildLimitOffset,
  allocateSequenceNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertDocumentEvent,
  listDocumentEvents,
  findCustomerById,
  computeCustomerOpenOrderExposure,
  findWarehouseById,
  findLocationById,
  findProductWithTaxById,
  findVariantById,
  findUomById
};
