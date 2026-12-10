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

async function insertQuotation(client, q) {
  const { rows } = await client.query(
    `INSERT INTO sales_quotations (
       organization_id, company_id, branch_id, customer_id,
       source_warehouse_id, source_location_id, quotation_number, quote_date,
       valid_until, payment_term_id, currency_code, exchange_rate,
       subtotal_amount, discount_amount, tax_amount, total_amount,
       status, notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     RETURNING *`,
    [
      q.organizationId,
      q.companyId || null,
      q.branchId || null,
      q.customerId,
      q.sourceWarehouseId || null,
      q.sourceLocationId,
      q.quotationNumber,
      q.quoteDate,
      q.validUntil || null,
      q.paymentTermId || null,
      q.currencyCode || 'USD',
      q.exchangeRate || 1,
      q.subtotalAmount,
      q.discountAmount,
      q.taxAmount,
      q.totalAmount,
      q.status || 'DRAFT',
      q.notes || null,
      q.createdBy || null,
      q.createdBy || null
    ]
  );
  return rows[0];
}

async function insertQuotationLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO sales_quotation_lines (
       organization_id, quotation_id, line_number, product_id, variant_id, uom_id,
       quantity, list_unit_price, unit_price, discount_pct, tax_rate_pct,
       line_subtotal, line_discount_amount, line_tax_amount, line_total, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING *`,
    [
      l.organizationId,
      l.quotationId,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.quantity,
      l.listUnitPrice,
      l.unitPrice,
      l.discountPct || '0.0000',
      l.taxRatePct || '0.0000',
      l.lineSubtotal,
      l.lineDiscountAmount,
      l.lineTaxAmount,
      l.lineTotal,
      l.notes || null
    ]
  );
  return rows[0];
}

async function findQuotationById(client, organizationId, quotationId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sq' : '';
  const { rows } = await client.query(
    `SELECT sq.*,
            c.customer_code, c.name AS customer_name,
            loc.code AS location_code, loc.name AS location_name
     FROM sales_quotations sq
     LEFT JOIN customers c
       ON c.organization_id = sq.organization_id AND c.id = sq.customer_id
     LEFT JOIN locations loc
       ON loc.organization_id = sq.organization_id AND loc.id = sq.source_location_id
     WHERE sq.organization_id = $1 AND sq.id = $2${lockClause}`,
    [organizationId, quotationId]
  );
  return rows[0] || null;
}

async function listQuotationLines(client, organizationId, quotationId) {
  const { rows } = await client.query(
    `SELECT sql.*,
            p.sku AS product_sku, p.name AS product_name,
            u.code AS uom_code
     FROM sales_quotation_lines sql
     LEFT JOIN products p
       ON p.organization_id = sql.organization_id AND p.id = sql.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = sql.organization_id AND u.id = sql.uom_id
     WHERE sql.organization_id = $1 AND sql.quotation_id = $2
     ORDER BY sql.line_number ASC`,
    [organizationId, quotationId]
  );
  return rows;
}

async function updateQuotationStatus(
  client,
  { organizationId, quotationId, status, convertedOrderId = undefined, notes = undefined, updatedBy }
) {
  const { rows } = await client.query(
    `UPDATE sales_quotations
     SET status = $3,
         converted_order_id = COALESCE($4, converted_order_id),
         notes = COALESCE($5, notes),
         updated_by = $6,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      quotationId,
      status,
      convertedOrderId === undefined ? null : convertedOrderId,
      notes === undefined ? null : notes,
      updatedBy || null
    ]
  );
  return rows[0] || null;
}

async function listQuotations(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['sq.organization_id = $1'];

  if (query.status) {
    params.push(query.status);
    conditions.push(`sq.status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`sq.customer_id = $${params.length}`);
  }
  if (query.locationId) {
    params.push(query.locationId);
    conditions.push(`sq.source_location_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(sq.quotation_number ILIKE $${params.length} OR c.name ILIKE $${params.length} OR c.customer_code ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM sales_quotations sq
     LEFT JOIN customers c
       ON c.organization_id = sq.organization_id AND c.id = sq.customer_id
     WHERE ${whereClause}`,
    params
  );

  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT sq.*,
            c.customer_code, c.name AS customer_name,
            loc.code AS location_code, loc.name AS location_name
     FROM sales_quotations sq
     LEFT JOIN customers c
       ON c.organization_id = sq.organization_id AND c.id = sq.customer_id
     LEFT JOIN locations loc
       ON loc.organization_id = sq.organization_id AND loc.id = sq.source_location_id
     WHERE ${whereClause}
     ORDER BY sq.quote_date DESC, sq.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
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
  findUomById,
  insertQuotation,
  insertQuotationLine,
  findQuotationById,
  listQuotationLines,
  updateQuotationStatus,
  listQuotations
};
