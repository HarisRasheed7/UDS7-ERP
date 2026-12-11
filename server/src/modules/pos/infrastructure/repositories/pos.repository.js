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
    conditions.push(
      `(p.sku ILIKE $${sIdx} OR p.name ILIKE $${sIdx} OR pb.barcode_value ILIKE $${sIdx})`
    );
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

async function insertRegister(client, r) {
  const { rows } = await client.query(
    `INSERT INTO pos_registers (
       organization_id, company_id, branch_id, location_id, warehouse_id,
       register_code, name, currency_code, default_opening_float,
       require_customer, allow_offline_mode, receipt_header, receipt_footer,
       status, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'ACTIVE',$14,$14)
     RETURNING *`,
    [
      r.organizationId,
      r.companyId || null,
      r.branchId || null,
      r.locationId,
      r.warehouseId || null,
      r.registerCode,
      r.name,
      r.currencyCode || 'USD',
      r.defaultOpeningFloat || '0.0000',
      Boolean(r.requireCustomer),
      r.allowOfflineMode !== false,
      r.receiptHeader || null,
      r.receiptFooter || null,
      r.createdBy || null
    ]
  );
  return rows[0];
}

async function findRegisterById(client, organizationId, registerId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF pr' : '';
  const { rows } = await client.query(
    `SELECT pr.*,
            loc.code AS location_code,
            w.code AS warehouse_code
     FROM pos_registers pr
     LEFT JOIN locations loc
       ON loc.organization_id = pr.organization_id AND loc.id = pr.location_id
     LEFT JOIN warehouses w
       ON w.organization_id = pr.organization_id AND w.id = pr.warehouse_id
     WHERE pr.organization_id = $1 AND pr.id = $2${lockClause}`,
    [organizationId, registerId]
  );
  return rows[0] || null;
}

async function updateRegister(client, { organizationId, registerId, patch, updatedBy }) {
  const { rows } = await client.query(
    `UPDATE pos_registers
     SET name = COALESCE($3::varchar, name),
         default_opening_float = COALESCE($4::numeric, default_opening_float),
         require_customer = COALESCE($5::boolean, require_customer),
         allow_offline_mode = COALESCE($6::boolean, allow_offline_mode),
         receipt_header = CASE WHEN $7::boolean THEN $8::text ELSE receipt_header END,
         receipt_footer = CASE WHEN $9::boolean THEN $10::text ELSE receipt_footer END,
         status = COALESCE($11::varchar, status),
         updated_by = $12::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      registerId,
      patch.name ?? null,
      patch.defaultOpeningFloat ?? null,
      patch.requireCustomer ?? null,
      patch.allowOfflineMode ?? null,
      patch.receiptHeader !== undefined,
      patch.receiptHeader ?? null,
      patch.receiptFooter !== undefined,
      patch.receiptFooter ?? null,
      patch.status ?? null,
      updatedBy || null
    ]
  );
  return rows[0] || null;
}

async function listRegisters(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['pr.organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    conditions.push(`pr.status = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(pr.register_code ILIKE $${params.length} OR pr.name ILIKE $${params.length})`
    );
  }
  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total FROM pos_registers pr WHERE ${whereClause}`,
    params
  );
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT pr.*, loc.code AS location_code, w.code AS warehouse_code
     FROM pos_registers pr
     LEFT JOIN locations loc ON loc.organization_id = pr.organization_id AND loc.id = pr.location_id
     LEFT JOIN warehouses w ON w.organization_id = pr.organization_id AND w.id = pr.warehouse_id
     WHERE ${whereClause}
     ORDER BY pr.register_code ASC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertSession(client, s) {
  const { rows } = await client.query(
    `INSERT INTO pos_sessions (
       organization_id, company_id, branch_id, register_id, session_number,
       cashier_user_id, status, opening_float, expected_cash_amount, open_notes
     ) VALUES ($1,$2,$3,$4,$5,$6,'OPEN',$7,$7,$8)
     RETURNING *`,
    [
      s.organizationId,
      s.companyId || null,
      s.branchId || null,
      s.registerId,
      s.sessionNumber,
      s.cashierUserId,
      s.openingFloat || '0.0000',
      s.openNotes || null
    ]
  );
  return rows[0];
}

async function findSessionById(client, organizationId, sessionId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF ps' : '';
  const { rows } = await client.query(
    `SELECT ps.*, pr.register_code, pr.name AS register_name
     FROM pos_sessions ps
     LEFT JOIN pos_registers pr
       ON pr.organization_id = ps.organization_id AND pr.id = ps.register_id
     WHERE ps.organization_id = $1 AND ps.id = $2${lockClause}`,
    [organizationId, sessionId]
  );
  return rows[0] || null;
}

async function findOpenSessionForRegister(client, organizationId, registerId) {
  const { rows } = await client.query(
    `SELECT ps.*, pr.register_code, pr.name AS register_name
     FROM pos_sessions ps
     LEFT JOIN pos_registers pr
       ON pr.organization_id = ps.organization_id AND pr.id = ps.register_id
     WHERE ps.organization_id = $1 AND ps.register_id = $2 AND ps.status = 'OPEN'`,
    [organizationId, registerId]
  );
  return rows[0] || null;
}

async function updateSessionBalancesAndTotals(
  client,
  {
    organizationId,
    sessionId,
    expectedCashDelta = '0',
    salesGrossDelta = '0',
    refundsGrossDelta = '0'
  }
) {
  const { rows } = await client.query(
    `UPDATE pos_sessions
     SET expected_cash_amount = expected_cash_amount + $3::numeric,
         total_sales_gross = total_sales_gross + $4::numeric,
         total_refunds_gross = total_refunds_gross + $5::numeric
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, sessionId, expectedCashDelta, salesGrossDelta, refundsGrossDelta]
  );
  return rows[0] || null;
}

async function closeSession(
  client,
  { organizationId, sessionId, countedCashAmount, cashVarianceAmount, closeNotes = null, closedBy }
) {
  const { rows } = await client.query(
    `UPDATE pos_sessions
     SET status = 'CLOSED',
         counted_cash_amount = $3::numeric,
         cash_variance_amount = $4::numeric,
         close_notes = $5::text,
         closed_by = $6::uuid,
         closed_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, sessionId, countedCashAmount, cashVarianceAmount, closeNotes, closedBy || null]
  );
  return rows[0] || null;
}

async function reconcileSession(
  client,
  { organizationId, sessionId, reconciliationNotes = null, reconciledBy }
) {
  const { rows } = await client.query(
    `UPDATE pos_sessions
     SET status = 'RECONCILED',
         reconciliation_notes = $3::text,
         reconciled_by = $4::uuid,
         reconciled_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, sessionId, reconciliationNotes, reconciledBy || null]
  );
  return rows[0] || null;
}

async function listSessions(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['ps.organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    conditions.push(`ps.status = $${params.length}`);
  }
  if (query.registerId) {
    params.push(query.registerId);
    conditions.push(`ps.register_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(ps.session_number ILIKE $${params.length} OR pr.register_code ILIKE $${params.length})`
    );
  }
  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM pos_sessions ps
     LEFT JOIN pos_registers pr
       ON pr.organization_id = ps.organization_id AND pr.id = ps.register_id
     WHERE ${whereClause}`,
    params
  );
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT ps.*, pr.register_code, pr.name AS register_name
     FROM pos_sessions ps
     LEFT JOIN pos_registers pr
       ON pr.organization_id = ps.organization_id AND pr.id = ps.register_id
     WHERE ${whereClause}
     ORDER BY ps.opened_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertCashMovement(client, m) {
  const { rows } = await client.query(
    `INSERT INTO pos_cash_movements (
       organization_id, session_id, register_id, movement_type, amount, reason, performed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING *`,
    [
      m.organizationId,
      m.sessionId,
      m.registerId,
      m.movementType,
      m.amount,
      m.reason,
      m.performedBy || null
    ]
  );
  return rows[0];
}

async function listCashMovementsBySession(client, organizationId, sessionId) {
  const { rows } = await client.query(
    `SELECT * FROM pos_cash_movements
     WHERE organization_id = $1 AND session_id = $2
     ORDER BY occurred_at DESC`,
    [organizationId, sessionId]
  );
  return rows;
}

async function insertCart(client, c) {
  const { rows } = await client.query(
    `INSERT INTO pos_carts (
       organization_id, register_id, session_id, customer_id, cart_number,
       status, tax_exempt, tax_exempt_reason, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,'SUSPENDED',$6,$7,$8,$9)
     RETURNING *`,
    [
      c.organizationId,
      c.registerId,
      c.sessionId || null,
      c.customerId || null,
      c.cartNumber,
      Boolean(c.taxExempt),
      c.taxExemptReason || null,
      c.notes || null,
      c.createdBy || null
    ]
  );
  return rows[0];
}

async function insertCartLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO pos_cart_lines (
       organization_id, cart_id, line_number, product_id, variant_id, uom_id,
       quantity, list_unit_price, unit_price, price_overridden, discount_pct, tax_rate_pct, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      l.organizationId,
      l.cartId,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.quantity,
      l.listUnitPrice,
      l.unitPrice,
      Boolean(l.priceOverridden),
      l.discountPct || '0.0000',
      l.taxRatePct || '0.0000',
      l.notes || null
    ]
  );
  return rows[0];
}

async function findCartById(client, organizationId, cartId, { forUpdate = false } = {}) {
  const lockClause = forUpdate ? ' FOR UPDATE OF pc' : '';
  const { rows } = await client.query(
    `SELECT pc.*, c.name AS customer_name
     FROM pos_carts pc
     LEFT JOIN customers c
       ON c.organization_id = pc.organization_id AND c.id = pc.customer_id
     WHERE pc.organization_id = $1 AND pc.id = $2${lockClause}`,
    [organizationId, cartId]
  );
  return rows[0] || null;
}

async function listCartLines(client, organizationId, cartId) {
  const { rows } = await client.query(
    `SELECT pcl.*,
            p.sku AS product_sku, p.name AS product_name,
            u.code AS uom_code
     FROM pos_cart_lines pcl
     LEFT JOIN products p
       ON p.organization_id = pcl.organization_id AND p.id = pcl.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = pcl.organization_id AND u.id = pcl.uom_id
     WHERE pcl.organization_id = $1 AND pcl.cart_id = $2
     ORDER BY pcl.line_number ASC`,
    [organizationId, cartId]
  );
  return rows;
}

async function updateCartStatus(client, { organizationId, cartId, status }) {
  const { rows } = await client.query(
    `UPDATE pos_carts
     SET status = $3::varchar, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, cartId, status]
  );
  return rows[0] || null;
}

async function listCarts(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['pc.organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    conditions.push(`pc.status = $${params.length}`);
  } else {
    conditions.push(`pc.status = 'SUSPENDED'`);
  }
  if (query.registerId) {
    params.push(query.registerId);
    conditions.push(`pc.register_id = $${params.length}`);
  }
  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total FROM pos_carts pc WHERE ${whereClause}`,
    params
  );
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT pc.*, c.name AS customer_name
     FROM pos_carts pc
     LEFT JOIN customers c
       ON c.organization_id = pc.organization_id AND c.id = pc.customer_id
     WHERE ${whereClause}
     ORDER BY pc.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertTransaction(client, t) {
  const { rows } = await client.query(
    `INSERT INTO pos_transactions (
       organization_id, company_id, branch_id, register_id, session_id, customer_id,
       original_transaction_id, source_cart_id, transaction_number, transaction_type,
       status, tax_exempt, tax_exempt_reason, subtotal_amount, discount_amount,
       tax_amount, total_amount, paid_amount, change_due_amount, currency_code,
       inventory_tx_id, offline_local_id, idempotency_key, receipt_payload,
       cashier_user_id, authorized_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25,$26)
     RETURNING *`,
    [
      t.organizationId,
      t.companyId || null,
      t.branchId || null,
      t.registerId,
      t.sessionId,
      t.customerId || null,
      t.originalTransactionId || null,
      t.sourceCartId || null,
      t.transactionNumber,
      t.transactionType || 'SALE',
      t.status || 'COMPLETED',
      Boolean(t.taxExempt),
      t.taxExemptReason || null,
      t.subtotalAmount,
      t.discountAmount,
      t.taxAmount,
      t.totalAmount,
      t.paidAmount,
      t.changeDueAmount || '0.0000',
      t.currencyCode || 'USD',
      t.inventoryTxId || null,
      t.offlineLocalId || null,
      t.idempotencyKey || null,
      JSON.stringify(t.receiptPayload || {}),
      t.cashierUserId || null,
      t.authorizedBy || null
    ]
  );
  return rows[0];
}

async function insertTransactionLine(client, l) {
  const { rows } = await client.query(
    `INSERT INTO pos_transaction_lines (
       organization_id, transaction_id, original_line_id, line_number,
       product_id, variant_id, uom_id, quantity, refunded_qty,
       list_unit_price, unit_price, price_overridden, discount_pct, tax_rate_pct,
       line_subtotal, line_discount_amount, line_tax_amount, line_total
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      l.organizationId,
      l.transactionId,
      l.originalLineId || null,
      l.lineNumber,
      l.productId,
      l.variantId || null,
      l.uomId,
      l.quantity,
      l.listUnitPrice,
      l.unitPrice,
      Boolean(l.priceOverridden),
      l.discountPct || '0.0000',
      l.taxRatePct || '0.0000',
      l.lineSubtotal,
      l.lineDiscountAmount,
      l.lineTaxAmount,
      l.lineTotal
    ]
  );
  return rows[0];
}

async function findTransactionById(
  client,
  organizationId,
  transactionId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF pt' : '';
  const { rows } = await client.query(
    `SELECT pt.*,
            pr.register_code,
            ps.session_number,
            c.name AS customer_name
     FROM pos_transactions pt
     LEFT JOIN pos_registers pr
       ON pr.organization_id = pt.organization_id AND pr.id = pt.register_id
     LEFT JOIN pos_sessions ps
       ON ps.organization_id = pt.organization_id AND ps.id = pt.session_id
     LEFT JOIN customers c
       ON c.organization_id = pt.organization_id AND c.id = pt.customer_id
     WHERE pt.organization_id = $1 AND pt.id = $2${lockClause}`,
    [organizationId, transactionId]
  );
  return rows[0] || null;
}

async function findTransactionByOfflineLocalId(client, organizationId, offlineLocalId) {
  if (!offlineLocalId) return null;
  const { rows } = await client.query(
    `SELECT * FROM pos_transactions
     WHERE organization_id = $1 AND offline_local_id = $2`,
    [organizationId, offlineLocalId]
  );
  return rows[0] || null;
}

async function listTransactionLines(
  client,
  organizationId,
  transactionId,
  { forUpdate = false } = {}
) {
  const lockClause = forUpdate ? ' FOR UPDATE OF ptl' : '';
  const { rows } = await client.query(
    `SELECT ptl.*,
            p.sku AS product_sku,
            p.name AS product_name,
            p.product_type,
            p.standard_cost,
            u.code AS uom_code
     FROM pos_transaction_lines ptl
     LEFT JOIN products p
       ON p.organization_id = ptl.organization_id AND p.id = ptl.product_id
     LEFT JOIN units_of_measure u
       ON u.organization_id = ptl.organization_id AND u.id = ptl.uom_id
     WHERE ptl.organization_id = $1 AND ptl.transaction_id = $2
     ORDER BY ptl.line_number ASC${lockClause}`,
    [organizationId, transactionId]
  );
  return rows;
}

async function updateTransactionReceiptAndInventory(
  client,
  { organizationId, transactionId, inventoryTxId = null, receiptPayload }
) {
  const { rows } = await client.query(
    `UPDATE pos_transactions
     SET inventory_tx_id = COALESCE($3::uuid, inventory_tx_id),
         receipt_payload = $4::jsonb
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, transactionId, inventoryTxId, JSON.stringify(receiptPayload || {})]
  );
  return rows[0] || null;
}

async function updateTransactionStatusAndVoid(
  client,
  { organizationId, transactionId, status, voidReason = null, voidedBy = null }
) {
  const { rows } = await client.query(
    `UPDATE pos_transactions
     SET status = $3::varchar,
         void_reason = COALESCE($4::text, void_reason),
         voided_by = COALESCE($5::uuid, voided_by),
         voided_at = CASE WHEN $3::varchar = 'VOIDED' THEN COALESCE(voided_at, NOW()) ELSE voided_at END,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, transactionId, status, voidReason, voidedBy]
  );
  return rows[0] || null;
}

async function incrementLineRefundedQty(client, { organizationId, lineId, addQty }) {
  const { rows } = await client.query(
    `UPDATE pos_transaction_lines
     SET refunded_qty = refunded_qty + $3::numeric
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, lineId, addQty]
  );
  return rows[0] || null;
}

async function listTransactions(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['pt.organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    conditions.push(`pt.status = $${params.length}`);
  }
  if (query.registerId) {
    params.push(query.registerId);
    conditions.push(`pt.register_id = $${params.length}`);
  }
  if (query.sessionId) {
    params.push(query.sessionId);
    conditions.push(`pt.session_id = $${params.length}`);
  }
  if (query.customerId) {
    params.push(query.customerId);
    conditions.push(`pt.customer_id = $${params.length}`);
  }
  if (query.search) {
    params.push(`%${query.search}%`);
    conditions.push(
      `(pt.transaction_number ILIKE $${params.length} OR c.name ILIKE $${params.length})`
    );
  }
  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total
     FROM pos_transactions pt
     LEFT JOIN customers c
       ON c.organization_id = pt.organization_id AND c.id = pt.customer_id
     WHERE ${whereClause}`,
    params
  );
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT pt.*, pr.register_code, ps.session_number, c.name AS customer_name
     FROM pos_transactions pt
     LEFT JOIN pos_registers pr
       ON pr.organization_id = pt.organization_id AND pr.id = pt.register_id
     LEFT JOIN pos_sessions ps
       ON ps.organization_id = pt.organization_id AND ps.id = pt.session_id
     LEFT JOIN customers c
       ON c.organization_id = pt.organization_id AND c.id = pt.customer_id
     WHERE ${whereClause}
     ORDER BY pt.posted_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { total: countRows[0]?.total || 0, limit, offset, items: rows };
}

async function insertPayment(client, p) {
  const { rows } = await client.query(
    `INSERT INTO pos_payments (
       organization_id, transaction_id, session_id, payment_method,
       amount, tendered_amount, change_amount, external_reference, token_last4, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      p.organizationId,
      p.transactionId,
      p.sessionId,
      p.paymentMethod,
      p.amount,
      p.tenderedAmount,
      p.changeAmount || '0.0000',
      p.externalReference || null,
      p.tokenLast4 || null,
      p.status || 'CAPTURED'
    ]
  );
  return rows[0];
}

async function listPaymentsByTransaction(client, organizationId, transactionId) {
  const { rows } = await client.query(
    `SELECT * FROM pos_payments
     WHERE organization_id = $1 AND transaction_id = $2
     ORDER BY created_at ASC`,
    [organizationId, transactionId]
  );
  return rows;
}

async function updatePaymentsStatusByTransaction(
  client,
  { organizationId, transactionId, status }
) {
  await client.query(
    `UPDATE pos_payments
     SET status = $3::varchar
     WHERE organization_id = $1 AND transaction_id = $2`,
    [organizationId, transactionId, status]
  );
}

async function insertFinancialHandoff(client, h) {
  const { rows } = await client.query(
    `INSERT INTO pos_financial_handoffs (
       organization_id, company_id, branch_id, handoff_number, handoff_type,
       pos_transaction_id, pos_session_id, currency_code, net_amount, tax_amount,
       gross_amount, payload, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'PENDING_POSTING')
     RETURNING *`,
    [
      h.organizationId,
      h.companyId || null,
      h.branchId || null,
      h.handoffNumber,
      h.handoffType,
      h.posTransactionId || null,
      h.posSessionId,
      h.currencyCode || 'USD',
      h.netAmount,
      h.taxAmount,
      h.grossAmount,
      JSON.stringify(h.payload || {})
    ]
  );
  return rows[0];
}

async function listFinancialHandoffs(client, organizationId, query = {}) {
  const { limit, offset } = buildLimitOffset(query);
  const params = [organizationId];
  const conditions = ['organization_id = $1'];
  if (query.sessionId) {
    params.push(query.sessionId);
    conditions.push(`pos_session_id = $${params.length}`);
  }
  const whereClause = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS total FROM pos_financial_handoffs WHERE ${whereClause}`,
    params
  );
  params.push(limit, offset);
  const { rows } = await client.query(
    `SELECT * FROM pos_financial_handoffs
     WHERE ${whereClause}
     ORDER BY created_at DESC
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
  insertAuditEvent,
  listAuditEvents,
  findLocationById,
  findWarehouseById,
  findCustomerById,
  computeCustomerOpenExposure,
  findProductWithTaxById,
  findVariantById,
  findUomById,
  lookupPosCatalogItems,
  insertRegister,
  findRegisterById,
  updateRegister,
  listRegisters,
  insertSession,
  findSessionById,
  findOpenSessionForRegister,
  updateSessionBalancesAndTotals,
  closeSession,
  reconcileSession,
  listSessions,
  insertCashMovement,
  listCashMovementsBySession,
  insertCart,
  insertCartLine,
  findCartById,
  listCartLines,
  updateCartStatus,
  listCarts,
  insertTransaction,
  insertTransactionLine,
  findTransactionById,
  findTransactionByOfflineLocalId,
  listTransactionLines,
  updateTransactionReceiptAndInventory,
  updateTransactionStatusAndVoid,
  incrementLineRefundedQty,
  listTransactions,
  insertPayment,
  listPaymentsByTransaction,
  updatePaymentsStatusByTransaction,
  insertFinancialHandoff,
  listFinancialHandoffs
};
