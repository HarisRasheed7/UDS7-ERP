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
  {
    organizationId,
    quotationId,
    status,
    convertedOrderId = undefined,
    notes = undefined,
    updatedBy
  }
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

async function insertSalesOrder(client, o) {
  const { rows } = await client.query(
    `INSERT INTO sales_orders (
       organization_id, company_id, branch_id, quotation_id, customer_id,
       source_warehouse_id, source_location_id, order_number, order_date,
       requested_delivery_date, payment_term_id, currency_code, exchange_rate,
       subtotal_amount, discount_amount, tax_amount, total_amount,
       max_line_discount_pct, requires_discount_approval, status, notes,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
     RETURNING *`,
    [
      o.organizationId,
      o.companyId || null,
      o.branchId || null,
      o.quotationId || null,
      o.customerId,
      o.sourceWarehouseId || null,
      o.sourceLocationId,
      o.orderNumber,
      o.orderDate,
      o.requestedDeliveryDate || null,
      o.paymentTermId || null,
      o.currencyCode || 'USD',
      o.exchangeRate || 1,
      o.subtotalAmount,
      o.discountAmount,
      o.taxAmount,
      o.totalAmount,
      o.maxLineDiscountPct || '0.0000',
      Boolean(o.requiresDiscountApproval),
      o.status || 'DRAFT',
      o.notes || null,
      o.createdBy || null,
      o.createdBy || null
    ]
  );
  return rows[0];
}

async function insertSalesOrderLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO sales_order_lines (
       organization_id, sales_order_id, line_number, product_id, variant_id, uom_id,
       ordered_qty, reserved_qty, delivered_qty, returned_qty, cancelled_qty,
       list_unit_price, unit_price, price_overridden, discount_pct, tax_rate_pct,
       line_subtotal, line_discount_amount, line_tax_amount, line_total, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,0,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      l.organizationId,
      l.salesOrderId,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.orderedQty,
      l.listUnitPrice,
      l.unitPrice,
      Boolean(l.priceOverridden),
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

async function deleteSalesOrderLines(client, organizationId, salesOrderId) {
  await client.query(
    `DELETE FROM sales_order_lines WHERE organization_id = $1 AND sales_order_id = $2`,
    [organizationId, salesOrderId]
  );
}

async function findSalesOrderById(
  client,
  organizationId,
  salesOrderId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF so' : '';
  const { rows } = await client.query(
    `SELECT so.*,
            c.customer_code, c.name AS customer_name,
            loc.code AS location_code, loc.name AS location_name
     FROM sales_orders so
     LEFT JOIN customers c
       ON c.organization_id = so.organization_id AND c.id = so.customer_id
     LEFT JOIN locations loc
       ON loc.organization_id = so.organization_id AND loc.id = so.source_location_id
     WHERE so.organization_id = $1 AND so.id = $2${lockClause}`,
    [organizationId, salesOrderId]
  );
  return rows[0] || null;
}

async function listSalesOrderLines(
  client,
  organizationId,
  salesOrderId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sol' : '';
  const { rows } = await client.query(
    `SELECT sol.*,
            p.sku AS product_sku, p.name AS product_name,
            p.product_type, p.tracking_type, p.default_uom_id,
            u.code AS uom_code
     FROM sales_order_lines sol
     LEFT JOIN products p
       ON p.organization_id = sol.organization_id AND p.id = sol.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = sol.organization_id AND u.id = sol.uom_id
     WHERE sol.organization_id = $1 AND sol.sales_order_id = $2
     ORDER BY sol.line_number ASC${lockClause}`,
    [organizationId, salesOrderId]
  );
  return rows;
}

async function updateSalesOrderDraftHeader(
  client,
  {
    organizationId,
    salesOrderId,
    sourceWarehouseId,
    sourceLocationId,
    requestedDeliveryDate,
    paymentTermId,
    subtotalAmount,
    discountAmount,
    taxAmount,
    totalAmount,
    maxLineDiscountPct,
    requiresDiscountApproval,
    notes,
    updatedBy
  }
) {
  const { rows } = await client.query(
    `UPDATE sales_orders
     SET source_warehouse_id = $3,
         source_location_id = $4,
         requested_delivery_date = $5,
         payment_term_id = $6,
         subtotal_amount = $7,
         discount_amount = $8,
         tax_amount = $9,
         total_amount = $10,
         max_line_discount_pct = $11,
         requires_discount_approval = $12,
         notes = $13,
         updated_by = $14,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      salesOrderId,
      sourceWarehouseId || null,
      sourceLocationId,
      requestedDeliveryDate || null,
      paymentTermId || null,
      subtotalAmount,
      discountAmount,
      taxAmount,
      totalAmount,
      maxLineDiscountPct,
      Boolean(requiresDiscountApproval),
      notes || null,
      updatedBy || null
    ]
  );
  return rows[0] || null;
}

async function updateSalesOrderStatus(
  client,
  {
    organizationId,
    salesOrderId,
    status,
    decisionReason = undefined,
    cancellationReason = undefined,
    approvedBy = undefined,
    confirmedBy = undefined,
    cancelledBy = undefined,
    updatedBy = null
  }
) {
  const { rows } = await client.query(
    `UPDATE sales_orders
     SET status = $3::varchar,
         decision_reason = COALESCE($4::text, decision_reason),
         cancellation_reason = COALESCE($5::text, cancellation_reason),
         approved_by = COALESCE($6::uuid, approved_by),
         approved_at = CASE WHEN $6::uuid IS NOT NULL THEN NOW() ELSE approved_at END,
         confirmed_by = COALESCE($7::uuid, confirmed_by),
         confirmed_at = CASE WHEN $7::uuid IS NOT NULL THEN NOW() ELSE confirmed_at END,
         cancelled_by = COALESCE($8::uuid, cancelled_by),
         cancelled_at = CASE WHEN $8::uuid IS NOT NULL THEN NOW() ELSE cancelled_at END,
         updated_by = $9::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      salesOrderId,
      status,
      decisionReason === undefined ? null : decisionReason,
      cancellationReason === undefined ? null : cancellationReason,
      approvedBy === undefined ? null : approvedBy,
      confirmedBy === undefined ? null : confirmedBy,
      cancelledBy === undefined ? null : cancelledBy,
      updatedBy
    ]
  );
  return rows[0] || null;
}

async function updateSalesOrderLineReservation(
  client,
  { organizationId, lineId, reservedQty, inventoryReservationId }
) {
  const { rows } = await client.query(
    `UPDATE sales_order_lines
     SET reserved_qty = $3,
         inventory_reservation_id = $4
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, lineId, reservedQty, inventoryReservationId || null]
  );
  return rows[0] || null;
}

async function updateSalesOrderLineFulfillment(
  client,
  { organizationId, lineId, reservedQty, deliveredQty, returnedQty, cancelledQty }
) {
  const { rows } = await client.query(
    `UPDATE sales_order_lines
     SET reserved_qty = COALESCE($3, reserved_qty),
         delivered_qty = COALESCE($4, delivered_qty),
         returned_qty = COALESCE($5, returned_qty),
         cancelled_qty = COALESCE($6, cancelled_qty)
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      lineId,
      reservedQty === undefined ? null : reservedQty,
      deliveredQty === undefined ? null : deliveredQty,
      returnedQty === undefined ? null : returnedQty,
      cancelledQty === undefined ? null : cancelledQty
    ]
  );
  return rows[0] || null;
}

async function listSalesOrders(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['so.organization_id = $1'];

  if (query.status) {
    params.push(query.status);
    conditions.push(`so.status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`so.customer_id = $${params.length}`);
  }
  if (query.locationId) {
    params.push(query.locationId);
    conditions.push(`so.source_location_id = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    conditions.push(`so.order_date >= $${params.length}`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    conditions.push(`so.order_date <= $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(so.order_number ILIKE $${params.length} OR c.name ILIKE $${params.length} OR c.customer_code ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM sales_orders so
     LEFT JOIN customers c
       ON c.organization_id = so.organization_id AND c.id = so.customer_id
     WHERE ${whereClause}`,
    params
  );

  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT so.*,
            c.customer_code, c.name AS customer_name,
            loc.code AS location_code, loc.name AS location_name
     FROM sales_orders so
     LEFT JOIN customers c
       ON c.organization_id = so.organization_id AND c.id = so.customer_id
     LEFT JOIN locations loc
       ON loc.organization_id = so.organization_id AND loc.id = so.source_location_id
     WHERE ${whereClause}
     ORDER BY so.order_date DESC, so.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertDelivery(client, d) {
  const { rows } = await client.query(
    `INSERT INTO sales_deliveries (
       organization_id, company_id, branch_id, sales_order_id, customer_id,
       warehouse_id, location_id, delivery_number, delivery_date,
       carrier_name, tracking_reference, status, inventory_tx_id, idempotency_key,
       total_delivered_amount, total_tax_amount, notes, dispatched_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     RETURNING *`,
    [
      d.organizationId,
      d.companyId || null,
      d.branchId || null,
      d.salesOrderId,
      d.customerId,
      d.warehouseId || null,
      d.locationId,
      d.deliveryNumber,
      d.deliveryDate,
      d.carrierName || null,
      d.trackingReference || null,
      d.status || 'DISPATCHED',
      d.inventoryTxId || null,
      d.idempotencyKey || null,
      d.totalDeliveredAmount,
      d.totalTaxAmount,
      d.notes || null,
      d.dispatchedBy || null
    ]
  );
  return rows[0];
}

async function insertDeliveryLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO sales_delivery_lines (
       organization_id, delivery_id, sales_order_line_id, line_number,
       product_id, variant_id, uom_id, bin_id, delivered_qty, returned_qty,
       unit_price, line_total, batch_number, serial_numbers
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,$12,$13::jsonb)
     RETURNING *`,
    [
      l.organizationId,
      l.deliveryId,
      l.salesOrderLineId,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.binId || null,
      l.deliveredQty,
      l.unitPrice,
      l.lineTotal,
      l.batchNumber || null,
      JSON.stringify(l.serialNumbers || [])
    ]
  );
  return rows[0];
}

async function findDeliveryById(client, organizationId, deliveryId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sd' : '';
  const { rows } = await client.query(
    `SELECT sd.*,
            so.order_number,
            c.customer_code, c.name AS customer_name
     FROM sales_deliveries sd
     LEFT JOIN sales_orders so
       ON so.organization_id = sd.organization_id AND so.id = sd.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sd.organization_id AND c.id = sd.customer_id
     WHERE sd.organization_id = $1 AND sd.id = $2${lockClause}`,
    [organizationId, deliveryId]
  );
  return rows[0] || null;
}

async function listDeliveriesByOrder(client, organizationId, salesOrderId) {
  const { rows } = await client.query(
    `SELECT sd.*, so.order_number, c.customer_code, c.name AS customer_name
     FROM sales_deliveries sd
     LEFT JOIN sales_orders so
       ON so.organization_id = sd.organization_id AND so.id = sd.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sd.organization_id AND c.id = sd.customer_id
     WHERE sd.organization_id = $1 AND sd.sales_order_id = $2
     ORDER BY sd.delivery_date DESC, sd.created_at DESC`,
    [organizationId, salesOrderId]
  );
  return rows;
}

async function listDeliveryLines(client, organizationId, deliveryId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sdl' : '';
  const { rows } = await client.query(
    `SELECT sdl.*,
            p.sku AS product_sku, p.name AS product_name,
            u.code AS uom_code
     FROM sales_delivery_lines sdl
     LEFT JOIN products p
       ON p.organization_id = sdl.organization_id AND p.id = sdl.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = sdl.organization_id AND u.id = sdl.uom_id
     WHERE sdl.organization_id = $1 AND sdl.delivery_id = $2
     ORDER BY sdl.line_number ASC${lockClause}`,
    [organizationId, deliveryId]
  );
  return rows;
}

async function listDeliveryLinesForOrder(
  client,
  organizationId,
  salesOrderId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sdl' : '';
  const { rows } = await client.query(
    `SELECT sdl.*
     FROM sales_delivery_lines sdl
     INNER JOIN sales_deliveries sd
       ON sd.organization_id = sdl.organization_id AND sd.id = sdl.delivery_id
     WHERE sdl.organization_id = $1 AND sd.sales_order_id = $2${lockClause}`,
    [organizationId, salesOrderId]
  );
  return rows;
}

async function updateDeliveryLineReturnedQty(
  client,
  { organizationId, deliveryLineId, returnedQty }
) {
  const { rows } = await client.query(
    `UPDATE sales_delivery_lines
     SET returned_qty = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, deliveryLineId, returnedQty]
  );
  return rows[0] || null;
}

async function updateDeliveryStatus(client, { organizationId, deliveryId, status }) {
  const { rows } = await client.query(
    `UPDATE sales_deliveries
     SET status = $3, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, deliveryId, status]
  );
  return rows[0] || null;
}

async function updateDeliveryInventoryTx(client, { organizationId, deliveryId, inventoryTxId }) {
  const { rows } = await client.query(
    `UPDATE sales_deliveries
     SET inventory_tx_id = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, deliveryId, inventoryTxId]
  );
  return rows[0] || null;
}

async function listDeliveries(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['sd.organization_id = $1'];

  if (query.status) {
    params.push(query.status);
    conditions.push(`sd.status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`sd.customer_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(sd.delivery_number ILIKE $${params.length} OR so.order_number ILIKE $${params.length} OR c.name ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM sales_deliveries sd
     LEFT JOIN sales_orders so
       ON so.organization_id = sd.organization_id AND so.id = sd.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sd.organization_id AND c.id = sd.customer_id
     WHERE ${whereClause}`,
    params
  );

  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT sd.*, so.order_number, c.customer_code, c.name AS customer_name
     FROM sales_deliveries sd
     LEFT JOIN sales_orders so
       ON so.organization_id = sd.organization_id AND so.id = sd.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sd.organization_id AND c.id = sd.customer_id
     WHERE ${whereClause}
     ORDER BY sd.delivery_date DESC, sd.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertSalesReturn(client, r) {
  const { rows } = await client.query(
    `INSERT INTO sales_returns (
       organization_id, company_id, branch_id, sales_order_id, delivery_id,
       customer_id, warehouse_id, location_id, return_number, return_date,
       return_reason, restock_inventory, status, total_refund_amount, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      r.organizationId,
      r.companyId || null,
      r.branchId || null,
      r.salesOrderId,
      r.deliveryId || null,
      r.customerId,
      r.warehouseId || null,
      r.locationId,
      r.returnNumber,
      r.returnDate,
      r.returnReason,
      Boolean(r.restockInventory),
      r.status || 'PENDING_APPROVAL',
      r.totalRefundAmount,
      r.createdBy || null
    ]
  );
  return rows[0];
}

async function insertSalesReturnLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO sales_return_lines (
       organization_id, sales_return_id, sales_order_line_id, delivery_line_id,
       line_number, product_id, variant_id, uom_id, bin_id, return_qty,
       unit_price, line_total, batch_number, serial_numbers, reason
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
     RETURNING *`,
    [
      l.organizationId,
      l.salesReturnId,
      l.salesOrderLineId,
      l.deliveryLineId || null,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.binId || null,
      l.returnQty,
      l.unitPrice,
      l.lineTotal,
      l.batchNumber || null,
      JSON.stringify(l.serialNumbers || []),
      l.reason || null
    ]
  );
  return rows[0];
}

async function findSalesReturnById(
  client,
  organizationId,
  salesReturnId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sr' : '';
  const { rows } = await client.query(
    `SELECT sr.*,
            so.order_number,
            c.customer_code, c.name AS customer_name
     FROM sales_returns sr
     LEFT JOIN sales_orders so
       ON so.organization_id = sr.organization_id AND so.id = sr.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sr.organization_id AND c.id = sr.customer_id
     WHERE sr.organization_id = $1 AND sr.id = $2${lockClause}`,
    [organizationId, salesReturnId]
  );
  return rows[0] || null;
}

async function listSalesReturnLines(client, organizationId, salesReturnId) {
  const { rows } = await client.query(
    `SELECT srl.*,
            p.sku AS product_sku, p.name AS product_name,
            u.code AS uom_code
     FROM sales_return_lines srl
     LEFT JOIN products p
       ON p.organization_id = srl.organization_id AND p.id = srl.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = srl.organization_id AND u.id = srl.uom_id
     WHERE srl.organization_id = $1 AND srl.sales_return_id = $2
     ORDER BY srl.line_number ASC`,
    [organizationId, salesReturnId]
  );
  return rows;
}

async function updateSalesReturnPosted(
  client,
  {
    organizationId,
    salesReturnId,
    status,
    decisionReason = null,
    inventoryTxId = null,
    actorUserId
  }
) {
  const { rows } = await client.query(
    `UPDATE sales_returns
     SET status = $3::varchar,
         decision_reason = COALESCE($4::text, decision_reason),
         inventory_tx_id = COALESCE($5::uuid, inventory_tx_id),
         approved_by = CASE WHEN $3::varchar IN ('POSTED', 'APPROVED', 'REJECTED') THEN $6::uuid ELSE approved_by END,
         approved_at = CASE WHEN $3::varchar IN ('POSTED', 'APPROVED', 'REJECTED') THEN NOW() ELSE approved_at END,
         posted_by = CASE WHEN $3::varchar = 'POSTED' THEN $6::uuid ELSE posted_by END,
         posted_at = CASE WHEN $3::varchar = 'POSTED' THEN NOW() ELSE posted_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, salesReturnId, status, decisionReason, inventoryTxId, actorUserId || null]
  );
  return rows[0] || null;
}

async function listSalesReturns(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['sr.organization_id = $1'];

  if (query.status) {
    params.push(query.status);
    conditions.push(`sr.status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`sr.customer_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(sr.return_number ILIKE $${params.length} OR so.order_number ILIKE $${params.length} OR c.name ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM sales_returns sr
     LEFT JOIN sales_orders so
       ON so.organization_id = sr.organization_id AND so.id = sr.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sr.organization_id AND c.id = sr.customer_id
     WHERE ${whereClause}`,
    params
  );

  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT sr.*, so.order_number, c.customer_code, c.name AS customer_name
     FROM sales_returns sr
     LEFT JOIN sales_orders so
       ON so.organization_id = sr.organization_id AND so.id = sr.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sr.organization_id AND c.id = sr.customer_id
     WHERE ${whereClause}
     ORDER BY sr.return_date DESC, sr.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertInvoicingHandoff(client, h) {
  const { rows } = await client.query(
    `INSERT INTO sales_invoicing_handoffs (
       organization_id, company_id, branch_id, handoff_number, handoff_type,
       sales_order_id, delivery_id, sales_return_id, customer_id,
       currency_code, exchange_rate, net_amount, tax_amount, gross_amount,
       invoicing_payload, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
     RETURNING *`,
    [
      h.organizationId,
      h.companyId || null,
      h.branchId || null,
      h.handoffNumber,
      h.handoffType,
      h.salesOrderId,
      h.deliveryId || null,
      h.salesReturnId || null,
      h.customerId,
      h.currencyCode || 'USD',
      h.exchangeRate || 1,
      h.netAmount,
      h.taxAmount,
      h.grossAmount,
      JSON.stringify(h.invoicingPayload || {}),
      h.status || 'READY_TO_INVOICE'
    ]
  );
  return rows[0];
}

async function findInvoicingHandoffById(
  client,
  organizationId,
  handoffId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF sh' : '';
  const { rows } = await client.query(
    `SELECT sh.*, so.order_number, c.customer_code, c.name AS customer_name
     FROM sales_invoicing_handoffs sh
     LEFT JOIN sales_orders so
       ON so.organization_id = sh.organization_id AND so.id = sh.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sh.organization_id AND c.id = sh.customer_id
     WHERE sh.organization_id = $1 AND sh.id = $2${lockClause}`,
    [organizationId, handoffId]
  );
  return rows[0] || null;
}

async function updateInvoicingHandoffStatus(
  client,
  { organizationId, handoffId, status, arInvoiceReference = null }
) {
  const { rows } = await client.query(
    `UPDATE sales_invoicing_handoffs
     SET status = $3::varchar,
         ar_invoice_reference = COALESCE($4::varchar, ar_invoice_reference),
         invoiced_at = CASE WHEN $3::varchar IN ('INVOICED', 'POSTED_TO_AR') THEN COALESCE(invoiced_at, NOW()) ELSE invoiced_at END
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, handoffId, status, arInvoiceReference]
  );
  return rows[0] || null;
}

async function listInvoicingHandoffs(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['sh.organization_id = $1'];

  if (query.status) {
    params.push(query.status);
    conditions.push(`sh.status = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`sh.customer_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(sh.handoff_number ILIKE $${params.length} OR so.order_number ILIKE $${params.length} OR c.name ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM sales_invoicing_handoffs sh
     LEFT JOIN sales_orders so
       ON so.organization_id = sh.organization_id AND so.id = sh.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sh.organization_id AND c.id = sh.customer_id
     WHERE ${whereClause}`,
    params
  );

  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT sh.*, so.order_number, c.customer_code, c.name AS customer_name
     FROM sales_invoicing_handoffs sh
     LEFT JOIN sales_orders so
       ON so.organization_id = sh.organization_id AND so.id = sh.sales_order_id
     LEFT JOIN customers c
       ON c.organization_id = sh.organization_id AND c.id = sh.customer_id
     WHERE ${whereClause}
     ORDER BY sh.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function getCustomerSalesSummary(client, organizationId, customerId) {
  const { rows: statsRows } = await client.query(
    `SELECT
       COUNT(*)::INTEGER AS total_orders,
       COALESCE(SUM(CASE WHEN status NOT IN ('CANCELLED', 'REJECTED') THEN total_amount ELSE 0 END), 0)::NUMERIC(20, 4) AS lifetime_order_value,
       COALESCE(SUM(CASE WHEN status IN ('CONFIRMED', 'PARTIALLY_FULFILLED') THEN total_amount ELSE 0 END), 0)::NUMERIC(20, 4) AS active_order_value,
       MAX(order_date) AS last_order_date
     FROM sales_orders
     WHERE organization_id = $1 AND customer_id = $2`,
    [organizationId, customerId]
  );

  const { rows: quoteStats } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total_quotations
     FROM sales_quotations
     WHERE organization_id = $1 AND customer_id = $2`,
    [organizationId, customerId]
  );

  const { rows: returnStats } = await client.query(
    `SELECT
       COUNT(*)::INTEGER AS total_returns,
       COALESCE(SUM(CASE WHEN status = 'POSTED' THEN total_refund_amount ELSE 0 END), 0)::NUMERIC(20, 4) AS total_refunded_amount
     FROM sales_returns
     WHERE organization_id = $1 AND customer_id = $2`,
    [organizationId, customerId]
  );

  const openExposure = await computeCustomerOpenOrderExposure(client, organizationId, customerId);

  return {
    totalOrders: statsRows[0]?.total_orders || 0,
    totalQuotations: quoteStats[0]?.total_quotations || 0,
    totalReturns: returnStats[0]?.total_returns || 0,
    lifetimeOrderValue: statsRows[0]?.lifetime_order_value || '0.0000',
    activeOrderValue: statsRows[0]?.active_order_value || '0.0000',
    openOrderExposure: openExposure,
    totalRefundedAmount: returnStats[0]?.total_refunded_amount || '0.0000',
    lastOrderDate: statsRows[0]?.last_order_date || null
  };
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
  listQuotations,
  insertSalesOrder,
  insertSalesOrderLine,
  deleteSalesOrderLines,
  findSalesOrderById,
  listSalesOrderLines,
  updateSalesOrderDraftHeader,
  updateSalesOrderStatus,
  updateSalesOrderLineReservation,
  updateSalesOrderLineFulfillment,
  listSalesOrders,
  insertDelivery,
  insertDeliveryLine,
  findDeliveryById,
  listDeliveriesByOrder,
  listDeliveryLines,
  listDeliveryLinesForOrder,
  updateDeliveryLineReturnedQty,
  updateDeliveryStatus,
  updateDeliveryInventoryTx,
  listDeliveries,
  insertSalesReturn,
  insertSalesReturnLine,
  findSalesReturnById,
  listSalesReturnLines,
  updateSalesReturnPosted,
  listSalesReturns,
  insertInvoicingHandoff,
  findInvoicingHandoffById,
  updateInvoicingHandoffStatus,
  listInvoicingHandoffs,
  getCustomerSalesSummary
};
