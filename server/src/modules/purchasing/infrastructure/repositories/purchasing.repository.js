'use strict';

function buildPaginationOffset(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.pageSize, 10) || 25));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

async function allocateSequenceNumber(client, organizationId, sequenceKey, prefix) {
  const { rows } = await client.query(
    `INSERT INTO purchase_sequence_counters (organization_id, sequence_key, last_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (organization_id, sequence_key)
     DO UPDATE SET last_value = purchase_sequence_counters.last_value + 1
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
     FROM purchase_idempotency_records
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
    `INSERT INTO purchase_idempotency_records (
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
    `INSERT INTO purchase_document_events (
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
      JSON.stringify(metadata || {})
    ]
  );
  return rows[0];
}

async function listDocumentEvents(
  client,
  organizationId,
  { documentType = null, documentId = null, limit = 100 } = {}
) {
  const conditions = ['organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (documentType) {
    conditions.push(`document_type = $${idx++}`);
    params.push(documentType);
  }
  if (documentId) {
    conditions.push(`document_id = $${idx++}`);
    params.push(documentId);
  }
  params.push(Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 100)));

  const { rows } = await client.query(
    `SELECT *
     FROM purchase_document_events
     WHERE ${conditions.join(' AND ')}
     ORDER BY sequence_no DESC
     LIMIT $${idx}`,
    params
  );
  return rows;
}

// ---------------------------------------------------------------------------
// Reference lookups inside caller transaction
// ---------------------------------------------------------------------------

async function findSupplierById(client, organizationId, supplierId) {
  const { rows } = await client.query(
    `SELECT * FROM suppliers WHERE organization_id = $1 AND id = $2`,
    [organizationId, supplierId]
  );
  return rows[0] || null;
}

async function findPaymentTermById(client, organizationId, paymentTermId) {
  const { rows } = await client.query(
    `SELECT * FROM payment_terms WHERE organization_id = $1 AND id = $2`,
    [organizationId, paymentTermId]
  );
  return rows[0] || null;
}

async function findTaxProfileById(client, organizationId, taxProfileId) {
  const { rows } = await client.query(
    `SELECT * FROM tax_profiles WHERE organization_id = $1 AND id = $2`,
    [organizationId, taxProfileId]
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

async function findLocationById(client, organizationId, locationId) {
  const { rows } = await client.query(
    `SELECT * FROM locations WHERE organization_id = $1 AND id = $2`,
    [organizationId, locationId]
  );
  return rows[0] || null;
}

async function findProductById(client, organizationId, productId) {
  const { rows } = await client.query(
    `SELECT * FROM products WHERE organization_id = $1 AND id = $2`,
    [organizationId, productId]
  );
  return rows[0] || null;
}

async function findVariantById(client, organizationId, variantId) {
  const { rows } = await client.query(
    `SELECT * FROM product_variants WHERE organization_id = $1 AND id = $2`,
    [organizationId, variantId]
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

// ---------------------------------------------------------------------------
// Purchase Requisitions
// ---------------------------------------------------------------------------

async function insertRequisition(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_requisitions (
       organization_id, company_id, branch_id, department_id,
       destination_warehouse_id, destination_location_id, preferred_supplier_id,
       requisition_number, title, priority, needed_by_date, currency_code,
       estimated_total, status, justification, requested_by, submitted_at,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.destinationWarehouseId || null,
      data.destinationLocationId || null,
      data.preferredSupplierId || null,
      data.requisitionNumber,
      data.title,
      data.priority || 'NORMAL',
      data.neededByDate || null,
      data.currencyCode || 'USD',
      data.estimatedTotal || '0.0000',
      data.status || 'DRAFT',
      data.justification || null,
      data.requestedBy || null,
      data.submittedAt || null,
      data.createdBy || null,
      data.updatedBy || null
    ]
  );
  return rows[0];
}

async function insertRequisitionLine(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_requisition_lines (
       organization_id, requisition_id, line_number, product_id, variant_id,
       uom_id, requested_qty, converted_qty, estimated_unit_price,
       estimated_line_total, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      data.organizationId,
      data.requisitionId,
      data.lineNumber,
      data.productId,
      data.variantId || null,
      data.uomId,
      data.requestedQty,
      data.convertedQty || '0.0000',
      data.estimatedUnitPrice || '0.0000',
      data.estimatedLineTotal || '0.0000',
      data.notes || null
    ]
  );
  return rows[0];
}

async function findRequisitionById(client, organizationId, id, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT pr.*, s.name AS preferred_supplier_name
     FROM purchase_requisitions pr
     LEFT JOIN suppliers s ON s.organization_id = pr.organization_id AND s.id = pr.preferred_supplier_id
     WHERE pr.organization_id = $1 AND pr.id = $2
     ${forUpdate ? 'FOR UPDATE OF pr' : ''}`,
    [organizationId, id]
  );
  return rows[0] || null;
}

async function listRequisitionLines(
  client,
  organizationId,
  requisitionId,
  { forUpdate = false } = {}
) {
  const { rows } = await client.query(
    `SELECT l.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM purchase_requisition_lines l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     INNER JOIN units_of_measure u ON u.organization_id = l.organization_id AND u.id = l.uom_id
     WHERE l.organization_id = $1 AND l.requisition_id = $2
     ORDER BY l.line_number ASC
     ${forUpdate ? 'FOR UPDATE OF l' : ''}`,
    [organizationId, requisitionId]
  );
  return rows;
}

async function updateRequisitionStatus(
  client,
  {
    organizationId,
    id,
    status,
    decisionReason = undefined,
    submittedAt = undefined,
    approvedBy = undefined,
    approvedAt = undefined,
    cancelledBy = undefined,
    cancelledAt = undefined,
    updatedBy = null
  }
) {
  const sets = ['status = $3', 'version = version + 1', 'updated_by = $4'];
  const params = [organizationId, id, status, updatedBy];
  let idx = 5;

  if (decisionReason !== undefined) {
    sets.push(`decision_reason = $${idx++}`);
    params.push(decisionReason);
  }
  if (submittedAt !== undefined) {
    sets.push(`submitted_at = $${idx++}`);
    params.push(submittedAt);
  }
  if (approvedBy !== undefined) {
    sets.push(`approved_by = $${idx++}`);
    params.push(approvedBy);
  }
  if (approvedAt !== undefined) {
    sets.push(`approved_at = $${idx++}`);
    params.push(approvedAt);
  }
  if (cancelledBy !== undefined) {
    sets.push(`cancelled_by = $${idx++}`);
    params.push(cancelledBy);
  }
  if (cancelledAt !== undefined) {
    sets.push(`cancelled_at = $${idx++}`);
    params.push(cancelledAt);
  }

  const { rows } = await client.query(
    `UPDATE purchase_requisitions
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function updateRequisitionLineConvertedQty(client, { organizationId, lineId, convertedQty }) {
  const { rows } = await client.query(
    `UPDATE purchase_requisition_lines
     SET converted_qty = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, lineId, convertedQty]
  );
  return rows[0] || null;
}

async function listRequisitions(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['pr.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`pr.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.supplierId) {
    conditions.push(`pr.preferred_supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }
  if (query.q) {
    conditions.push(`(pr.requisition_number ILIKE $${idx} OR pr.title ILIKE $${idx})`);
    params.push(`%${query.q.trim()}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM purchase_requisitions pr WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT pr.*, s.name AS preferred_supplier_name
     FROM purchase_requisitions pr
     LEFT JOIN suppliers s ON s.organization_id = pr.organization_id AND s.id = pr.preferred_supplier_id
     WHERE ${whereSql}
     ORDER BY pr.created_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );

  return { rows, page, pageSize, totalItems };
}

// ---------------------------------------------------------------------------
// Purchase Orders
// ---------------------------------------------------------------------------

async function insertPurchaseOrder(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_orders (
       organization_id, company_id, branch_id, department_id, requisition_id,
       supplier_id, destination_warehouse_id, destination_location_id,
       po_number, order_date, expected_delivery_date,
       payment_term_id, payment_term_snapshot, supplier_terms_notes,
       currency_code, exchange_rate, tax_profile_id, over_delivery_tolerance_pct,
       subtotal_amount, tax_amount, total_amount, status, notes,
       submitted_by, submitted_at, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27
     )
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.departmentId || null,
      data.requisitionId || null,
      data.supplierId,
      data.destinationWarehouseId || null,
      data.destinationLocationId,
      data.poNumber,
      data.orderDate,
      data.expectedDeliveryDate || null,
      data.paymentTermId || null,
      JSON.stringify(data.paymentTermSnapshot || {}),
      data.supplierTermsNotes || null,
      data.currencyCode || 'USD',
      data.exchangeRate || '1.000000',
      data.taxProfileId || null,
      data.overDeliveryTolerancePct || '0.0000',
      data.subtotalAmount || '0.0000',
      data.taxAmount || '0.0000',
      data.totalAmount || '0.0000',
      data.status || 'DRAFT',
      data.notes || null,
      data.submittedBy || null,
      data.submittedAt || null,
      data.createdBy || null,
      data.updatedBy || null
    ]
  );
  return rows[0];
}

async function insertPurchaseOrderLine(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_order_lines (
       organization_id, purchase_order_id, requisition_line_id, line_number,
       product_id, variant_id, uom_id, ordered_qty, unit_price, tax_rate_pct,
       line_subtotal, line_tax_amount, line_total, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING *`,
    [
      data.organizationId,
      data.purchaseOrderId,
      data.requisitionLineId || null,
      data.lineNumber,
      data.productId,
      data.variantId || null,
      data.uomId,
      data.orderedQty,
      data.unitPrice,
      data.taxRatePct || '0.0000',
      data.lineSubtotal,
      data.lineTaxAmount,
      data.lineTotal,
      data.notes || null
    ]
  );
  return rows[0];
}

async function deletePurchaseOrderLines(client, organizationId, purchaseOrderId) {
  await client.query(
    `DELETE FROM purchase_order_lines WHERE organization_id = $1 AND purchase_order_id = $2`,
    [organizationId, purchaseOrderId]
  );
}

async function findPurchaseOrderById(client, organizationId, id, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT po.*,
            s.supplier_code, s.name AS supplier_name,
            w.code AS warehouse_code,
            l.code AS location_code
     FROM purchase_orders po
     INNER JOIN suppliers s ON s.organization_id = po.organization_id AND s.id = po.supplier_id
     LEFT JOIN warehouses w ON w.organization_id = po.organization_id AND w.id = po.destination_warehouse_id
     INNER JOIN locations l ON l.organization_id = po.organization_id AND l.id = po.destination_location_id
     WHERE po.organization_id = $1 AND po.id = $2
     ${forUpdate ? 'FOR UPDATE OF po' : ''}`,
    [organizationId, id]
  );
  return rows[0] || null;
}

async function listPurchaseOrderLines(
  client,
  organizationId,
  purchaseOrderId,
  { forUpdate = false } = {}
) {
  const { rows } = await client.query(
    `SELECT l.*, p.sku AS product_sku, p.name AS product_name, u.code AS uom_code
     FROM purchase_order_lines l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     INNER JOIN units_of_measure u ON u.organization_id = l.organization_id AND u.id = l.uom_id
     WHERE l.organization_id = $1 AND l.purchase_order_id = $2
     ORDER BY l.line_number ASC
     ${forUpdate ? 'FOR UPDATE OF l' : ''}`,
    [organizationId, purchaseOrderId]
  );
  return rows;
}

async function updatePurchaseOrder(client, { organizationId, id, fields = {} }) {
  const sets = ['version = version + 1'];
  const params = [organizationId, id];
  let idx = 3;

  const columnMap = {
    supplierId: 'supplier_id',
    destinationWarehouseId: 'destination_warehouse_id',
    destinationLocationId: 'destination_location_id',
    expectedDeliveryDate: 'expected_delivery_date',
    paymentTermId: 'payment_term_id',
    supplierTermsNotes: 'supplier_terms_notes',
    currencyCode: 'currency_code',
    exchangeRate: 'exchange_rate',
    taxProfileId: 'tax_profile_id',
    overDeliveryTolerancePct: 'over_delivery_tolerance_pct',
    subtotalAmount: 'subtotal_amount',
    taxAmount: 'tax_amount',
    totalAmount: 'total_amount',
    status: 'status',
    approvalRevision: 'approval_revision',
    decisionReason: 'decision_reason',
    cancellationReason: 'cancellation_reason',
    notes: 'notes',
    submittedBy: 'submitted_by',
    submittedAt: 'submitted_at',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    closedBy: 'closed_by',
    closedAt: 'closed_at',
    cancelledBy: 'cancelled_by',
    cancelledAt: 'cancelled_at',
    updatedBy: 'updated_by'
  };

  for (const [key, value] of Object.entries(fields)) {
    if (key === 'paymentTermSnapshot') {
      sets.push(`payment_term_snapshot = $${idx++}::jsonb`);
      params.push(JSON.stringify(value || {}));
    } else if (columnMap[key] && value !== undefined) {
      sets.push(`${columnMap[key]} = $${idx++}`);
      params.push(value);
    }
  }

  const { rows } = await client.query(
    `UPDATE purchase_orders
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function updatePurchaseOrderLineProgress(
  client,
  { organizationId, id, receivedQty, acceptedQty, rejectedQty, returnedQty, cancelledQty }
) {
  const sets = [];
  const params = [organizationId, id];
  let idx = 3;

  if (receivedQty !== undefined) {
    sets.push(`received_qty = $${idx++}`);
    params.push(receivedQty);
  }
  if (acceptedQty !== undefined) {
    sets.push(`accepted_qty = $${idx++}`);
    params.push(acceptedQty);
  }
  if (rejectedQty !== undefined) {
    sets.push(`rejected_qty = $${idx++}`);
    params.push(rejectedQty);
  }
  if (returnedQty !== undefined) {
    sets.push(`returned_qty = $${idx++}`);
    params.push(returnedQty);
  }
  if (cancelledQty !== undefined) {
    sets.push(`cancelled_qty = $${idx++}`);
    params.push(cancelledQty);
  }

  const { rows } = await client.query(
    `UPDATE purchase_order_lines
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function listPurchaseOrders(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['po.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`po.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.supplierId) {
    conditions.push(`po.supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }
  if (query.q) {
    conditions.push(`(po.po_number ILIKE $${idx} OR s.name ILIKE $${idx})`);
    params.push(`%${query.q.trim()}%`);
    idx++;
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM purchase_orders po
     INNER JOIN suppliers s ON s.organization_id = po.organization_id AND s.id = po.supplier_id
     WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT po.*, s.supplier_code, s.name AS supplier_name,
            w.code AS warehouse_code, l.code AS location_code
     FROM purchase_orders po
     INNER JOIN suppliers s ON s.organization_id = po.organization_id AND s.id = po.supplier_id
     LEFT JOIN warehouses w ON w.organization_id = po.organization_id AND w.id = po.destination_warehouse_id
     INNER JOIN locations l ON l.organization_id = po.organization_id AND l.id = po.destination_location_id
     WHERE ${whereSql}
     ORDER BY po.created_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );

  return { rows, page, pageSize, totalItems };
}

// ---------------------------------------------------------------------------
// Goods Receipts (GRN)
// ---------------------------------------------------------------------------

async function insertGoodsReceipt(client, data) {
  const { rows } = await client.query(
    `INSERT INTO goods_receipts (
       id, organization_id, company_id, branch_id, purchase_order_id,
       supplier_id, warehouse_id, location_id, receipt_number, receipt_date,
       supplier_delivery_note, status, inventory_tx_id, idempotency_key,
       total_accepted_amount, total_tax_amount, has_discrepancy,
       discrepancy_summary, notes, posted_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     RETURNING *`,
    [
      data.id,
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.purchaseOrderId,
      data.supplierId,
      data.warehouseId || null,
      data.locationId,
      data.receiptNumber,
      data.receiptDate,
      data.supplierDeliveryNote || null,
      data.status || 'POSTED',
      data.inventoryTxId || null,
      data.idempotencyKey || null,
      data.totalAcceptedAmount || '0.0000',
      data.totalTaxAmount || '0.0000',
      Boolean(data.hasDiscrepancy),
      data.discrepancySummary || null,
      data.notes || null,
      data.postedBy || null
    ]
  );
  return rows[0];
}

async function insertGoodsReceiptLine(client, data) {
  const { rows } = await client.query(
    `INSERT INTO goods_receipt_lines (
       organization_id, goods_receipt_id, purchase_order_line_id, line_number,
       product_id, variant_id, uom_id, bin_id, ordered_qty, received_qty,
       accepted_qty, rejected_qty, unit_cost, line_accepted_amount,
       discrepancy_type, discrepancy_qty, discrepancy_reason,
       batch_number, expiry_date, serial_numbers, notes
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21)
     RETURNING *`,
    [
      data.organizationId,
      data.goodsReceiptId,
      data.purchaseOrderLineId,
      data.lineNumber,
      data.productId,
      data.variantId || null,
      data.uomId,
      data.binId || null,
      data.orderedQty,
      data.receivedQty,
      data.acceptedQty,
      data.rejectedQty || '0.0000',
      data.unitCost,
      data.lineAcceptedAmount,
      data.discrepancyType || 'NONE',
      data.discrepancyQty || '0.0000',
      data.discrepancyReason || null,
      data.batchNumber || null,
      data.expiryDate || null,
      JSON.stringify(data.serialNumbers || []),
      data.notes || null
    ]
  );
  return rows[0];
}

async function findGoodsReceiptById(client, organizationId, id, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT gr.*, po.po_number, s.name AS supplier_name
     FROM goods_receipts gr
     INNER JOIN purchase_orders po ON po.organization_id = gr.organization_id AND po.id = gr.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = gr.organization_id AND s.id = gr.supplier_id
     WHERE gr.organization_id = $1 AND gr.id = $2
     ${forUpdate ? 'FOR UPDATE OF gr' : ''}`,
    [organizationId, id]
  );
  return rows[0] || null;
}

async function listGoodsReceiptLines(
  client,
  organizationId,
  goodsReceiptId,
  { forUpdate = false } = {}
) {
  const { rows } = await client.query(
    `SELECT l.*, p.sku AS product_sku, p.name AS product_name
     FROM goods_receipt_lines l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     WHERE l.organization_id = $1 AND l.goods_receipt_id = $2
     ORDER BY l.line_number ASC
     ${forUpdate ? 'FOR UPDATE OF l' : ''}`,
    [organizationId, goodsReceiptId]
  );
  return rows;
}

async function updateGoodsReceiptLineReturnedQty(client, { organizationId, id, returnedQty }) {
  const { rows } = await client.query(
    `UPDATE goods_receipt_lines
     SET returned_qty = $3
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, returnedQty]
  );
  return rows[0] || null;
}

async function updateGoodsReceiptStatus(client, { organizationId, id, status }) {
  const { rows } = await client.query(
    `UPDATE goods_receipts
     SET status = $3, version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, status]
  );
  return rows[0] || null;
}

async function listGoodsReceipts(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['gr.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`gr.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.purchaseOrderId) {
    conditions.push(`gr.purchase_order_id = $${idx++}`);
    params.push(query.purchaseOrderId);
  }
  if (query.supplierId) {
    conditions.push(`gr.supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM goods_receipts gr WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT gr.*, po.po_number, s.name AS supplier_name
     FROM goods_receipts gr
     INNER JOIN purchase_orders po ON po.organization_id = gr.organization_id AND po.id = gr.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = gr.organization_id AND s.id = gr.supplier_id
     WHERE ${whereSql}
     ORDER BY gr.posted_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );

  return { rows, page, pageSize, totalItems };
}

// ---------------------------------------------------------------------------
// Purchase Returns
// ---------------------------------------------------------------------------

async function insertPurchaseReturn(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_returns (
       organization_id, company_id, branch_id, purchase_order_id, goods_receipt_id,
       supplier_id, warehouse_id, location_id, return_number, return_date,
       return_reason, status, total_return_amount, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.purchaseOrderId,
      data.goodsReceiptId || null,
      data.supplierId,
      data.warehouseId || null,
      data.locationId,
      data.returnNumber,
      data.returnDate,
      data.returnReason,
      data.status || 'DRAFT',
      data.totalReturnAmount || '0.0000',
      data.createdBy || null
    ]
  );
  return rows[0];
}

async function insertPurchaseReturnLine(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_return_lines (
       organization_id, purchase_return_id, purchase_order_line_id, goods_receipt_line_id,
       line_number, product_id, variant_id, uom_id, bin_id, return_qty,
       unit_cost, line_total, batch_number, serial_numbers, reason
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
     RETURNING *`,
    [
      data.organizationId,
      data.purchaseReturnId,
      data.purchaseOrderLineId,
      data.goodsReceiptLineId || null,
      data.lineNumber,
      data.productId,
      data.variantId || null,
      data.uomId,
      data.binId || null,
      data.returnQty,
      data.unitCost,
      data.lineTotal,
      data.batchNumber || null,
      JSON.stringify(data.serialNumbers || []),
      data.reason || null
    ]
  );
  return rows[0];
}

async function findPurchaseReturnById(client, organizationId, id, { forUpdate = false } = {}) {
  const { rows } = await client.query(
    `SELECT pr.*, po.po_number, s.name AS supplier_name
     FROM purchase_returns pr
     INNER JOIN purchase_orders po ON po.organization_id = pr.organization_id AND po.id = pr.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = pr.organization_id AND s.id = pr.supplier_id
     WHERE pr.organization_id = $1 AND pr.id = $2
     ${forUpdate ? 'FOR UPDATE OF pr' : ''}`,
    [organizationId, id]
  );
  return rows[0] || null;
}

async function listPurchaseReturnLines(client, organizationId, purchaseReturnId) {
  const { rows } = await client.query(
    `SELECT l.*, p.sku AS product_sku, p.name AS product_name
     FROM purchase_return_lines l
     INNER JOIN products p ON p.organization_id = l.organization_id AND p.id = l.product_id
     WHERE l.organization_id = $1 AND l.purchase_return_id = $2
     ORDER BY l.line_number ASC`,
    [organizationId, purchaseReturnId]
  );
  return rows;
}

async function updatePurchaseReturn(client, { organizationId, id, fields = {} }) {
  const sets = ['version = version + 1'];
  const params = [organizationId, id];
  let idx = 3;

  const map = {
    status: 'status',
    inventoryTxId: 'inventory_tx_id',
    decisionReason: 'decision_reason',
    approvedBy: 'approved_by',
    approvedAt: 'approved_at',
    postedBy: 'posted_by',
    postedAt: 'posted_at',
    cancelledBy: 'cancelled_by',
    cancelledAt: 'cancelled_at'
  };

  for (const [k, v] of Object.entries(fields)) {
    if (map[k] && v !== undefined) {
      sets.push(`${map[k]} = $${idx++}`);
      params.push(v);
    }
  }

  const { rows } = await client.query(
    `UPDATE purchase_returns
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    params
  );
  return rows[0] || null;
}

async function listPurchaseReturns(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['pr.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`pr.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.purchaseOrderId) {
    conditions.push(`pr.purchase_order_id = $${idx++}`);
    params.push(query.purchaseOrderId);
  }
  if (query.supplierId) {
    conditions.push(`pr.supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM purchase_returns pr WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT pr.*, po.po_number, s.name AS supplier_name
     FROM purchase_returns pr
     INNER JOIN purchase_orders po ON po.organization_id = pr.organization_id AND po.id = pr.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = pr.organization_id AND s.id = pr.supplier_id
     WHERE ${whereSql}
     ORDER BY pr.created_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );

  return { rows, page, pageSize, totalItems };
}

// ---------------------------------------------------------------------------
// Commitments & AP Handoff Contracts
// ---------------------------------------------------------------------------

async function upsertCommitmentForPo(
  client,
  {
    organizationId,
    companyId,
    branchId,
    purchaseOrderId,
    supplierId,
    currencyCode,
    exchangeRate,
    committedAmount,
    liquidatedAmount,
    releasedAmount,
    remainingAmount,
    status
  }
) {
  const { rows } = await client.query(
    `INSERT INTO purchase_commitments (
       organization_id, company_id, branch_id, purchase_order_id, supplier_id,
       currency_code, exchange_rate, committed_amount, liquidated_amount,
       released_amount, remaining_amount, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (organization_id, purchase_order_id)
     DO UPDATE SET
       committed_amount = EXCLUDED.committed_amount,
       liquidated_amount = EXCLUDED.liquidated_amount,
       released_amount = EXCLUDED.released_amount,
       remaining_amount = EXCLUDED.remaining_amount,
       status = EXCLUDED.status,
       version = purchase_commitments.version + 1
     RETURNING *`,
    [
      organizationId,
      companyId || null,
      branchId || null,
      purchaseOrderId,
      supplierId,
      currencyCode || 'USD',
      exchangeRate || '1.000000',
      committedAmount,
      liquidatedAmount || '0.0000',
      releasedAmount || '0.0000',
      remainingAmount,
      status
    ]
  );
  return rows[0];
}

async function findCommitmentByPoId(
  client,
  organizationId,
  purchaseOrderId,
  { forUpdate = false } = {}
) {
  const { rows } = await client.query(
    `SELECT c.*, po.po_number, s.name AS supplier_name
     FROM purchase_commitments c
     INNER JOIN purchase_orders po ON po.organization_id = c.organization_id AND po.id = c.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = c.organization_id AND s.id = c.supplier_id
     WHERE c.organization_id = $1 AND c.purchase_order_id = $2
     ${forUpdate ? 'FOR UPDATE OF c' : ''}`,
    [organizationId, purchaseOrderId]
  );
  return rows[0] || null;
}

async function listCommitments(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['c.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`c.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.supplierId) {
    conditions.push(`c.supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM purchase_commitments c WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT c.*, po.po_number, s.name AS supplier_name
     FROM purchase_commitments c
     INNER JOIN purchase_orders po ON po.organization_id = c.organization_id AND po.id = c.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = c.organization_id AND s.id = c.supplier_id
     WHERE ${whereSql}
     ORDER BY c.updated_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );
  return { rows, page, pageSize, totalItems };
}

async function insertApHandoff(client, data) {
  const { rows } = await client.query(
    `INSERT INTO purchase_ap_handoffs (
       organization_id, company_id, branch_id, handoff_number, handoff_type,
       purchase_order_id, goods_receipt_id, purchase_return_id, supplier_id,
       currency_code, exchange_rate, net_amount, tax_amount, gross_amount,
       payment_term_snapshot, three_way_match_payload, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.handoffNumber,
      data.handoffType,
      data.purchaseOrderId,
      data.goodsReceiptId || null,
      data.purchaseReturnId || null,
      data.supplierId,
      data.currencyCode || 'USD',
      data.exchangeRate || '1.000000',
      data.netAmount,
      data.taxAmount || '0.0000',
      data.grossAmount,
      JSON.stringify(data.paymentTermSnapshot || {}),
      JSON.stringify(data.threeWayMatchPayload || {}),
      data.status || 'PENDING_AP_MATCH'
    ]
  );
  return rows[0];
}

async function findApHandoffById(client, organizationId, id) {
  const { rows } = await client.query(
    `SELECT h.*, po.po_number, gr.receipt_number, pr.return_number, s.name AS supplier_name
     FROM purchase_ap_handoffs h
     INNER JOIN purchase_orders po ON po.organization_id = h.organization_id AND po.id = h.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = h.organization_id AND s.id = h.supplier_id
     LEFT JOIN goods_receipts gr ON gr.organization_id = h.organization_id AND gr.id = h.goods_receipt_id
     LEFT JOIN purchase_returns pr ON pr.organization_id = h.organization_id AND pr.id = h.purchase_return_id
     WHERE h.organization_id = $1 AND h.id = $2`,
    [organizationId, id]
  );
  return rows[0] || null;
}

async function updateApHandoffStatus(client, { organizationId, id, status, apInvoiceReference }) {
  const matchedAt = ['MATCHED', 'BILLED'].includes(status) ? new Date().toISOString() : null;
  const { rows } = await client.query(
    `UPDATE purchase_ap_handoffs
     SET status = $3,
         ap_invoice_reference = COALESCE($4, ap_invoice_reference),
         matched_at = COALESCE($5, matched_at)
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, id, status, apInvoiceReference || null, matchedAt]
  );
  return rows[0] || null;
}

async function listApHandoffs(client, organizationId, query = {}) {
  const { page, pageSize, offset } = buildPaginationOffset(query);
  const conditions = ['h.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.status) {
    conditions.push(`h.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.supplierId) {
    conditions.push(`h.supplier_id = $${idx++}`);
    params.push(query.supplierId);
  }
  if (query.purchaseOrderId) {
    conditions.push(`h.purchase_order_id = $${idx++}`);
    params.push(query.purchaseOrderId);
  }

  const whereSql = conditions.join(' AND ');
  const countRes = await client.query(
    `SELECT COUNT(*)::int AS total FROM purchase_ap_handoffs h WHERE ${whereSql}`,
    params
  );
  const totalItems = countRes.rows[0]?.total || 0;

  params.push(pageSize, offset);
  const { rows } = await client.query(
    `SELECT h.*, po.po_number, gr.receipt_number, pr.return_number, s.name AS supplier_name
     FROM purchase_ap_handoffs h
     INNER JOIN purchase_orders po ON po.organization_id = h.organization_id AND po.id = h.purchase_order_id
     INNER JOIN suppliers s ON s.organization_id = h.organization_id AND s.id = h.supplier_id
     LEFT JOIN goods_receipts gr ON gr.organization_id = h.organization_id AND gr.id = h.goods_receipt_id
     LEFT JOIN purchase_returns pr ON pr.organization_id = h.organization_id AND pr.id = h.purchase_return_id
     WHERE ${whereSql}
     ORDER BY h.created_at DESC
     LIMIT $${idx++} OFFSET $${idx}`,
    params
  );
  return { rows, page, pageSize, totalItems };
}

module.exports = {
  allocateSequenceNumber,
  findIdempotencyRecord,
  insertIdempotencyRecord,
  insertDocumentEvent,
  listDocumentEvents,
  findSupplierById,
  findPaymentTermById,
  findTaxProfileById,
  findWarehouseById,
  findLocationById,
  findProductById,
  findVariantById,
  findUomById,
  insertRequisition,
  insertRequisitionLine,
  findRequisitionById,
  listRequisitionLines,
  updateRequisitionStatus,
  updateRequisitionLineConvertedQty,
  listRequisitions,
  insertPurchaseOrder,
  insertPurchaseOrderLine,
  deletePurchaseOrderLines,
  findPurchaseOrderById,
  listPurchaseOrderLines,
  updatePurchaseOrder,
  updatePurchaseOrderLineProgress,
  listPurchaseOrders,
  insertGoodsReceipt,
  insertGoodsReceiptLine,
  findGoodsReceiptById,
  listGoodsReceiptLines,
  updateGoodsReceiptLineReturnedQty,
  updateGoodsReceiptStatus,
  listGoodsReceipts,
  insertPurchaseReturn,
  insertPurchaseReturnLine,
  findPurchaseReturnById,
  listPurchaseReturnLines,
  updatePurchaseReturn,
  listPurchaseReturns,
  upsertCommitmentForPo,
  findCommitmentByPoId,
  listCommitments,
  insertApHandoff,
  findApHandoffById,
  updateApHandoffStatus,
  listApHandoffs
};
