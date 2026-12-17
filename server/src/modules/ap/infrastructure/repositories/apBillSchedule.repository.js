'use strict';

const { runPagedSelect } = require('./apCommon.repository');

async function findControlSettings(client, organizationId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM ap_control_settings WHERE organization_id = $1${lock}`,
    [organizationId]
  );
  return rows[0] || null;
}

async function upsertControlSettings(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_control_settings (
       organization_id, payables_control_account_id, expense_or_grni_account_id,
       tax_receivable_account_id, cash_clearing_account_id,
       withholding_tax_payable_account_id, debit_memo_account_id,
       price_variance_account_id, default_currency,
       three_way_match_tolerance_pct, enforce_three_way_match,
       auto_post_gl, aging_bucket_days, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$14)
     ON CONFLICT (organization_id)
     DO UPDATE SET
       payables_control_account_id = EXCLUDED.payables_control_account_id,
       expense_or_grni_account_id = EXCLUDED.expense_or_grni_account_id,
       tax_receivable_account_id = EXCLUDED.tax_receivable_account_id,
       cash_clearing_account_id = EXCLUDED.cash_clearing_account_id,
       withholding_tax_payable_account_id = EXCLUDED.withholding_tax_payable_account_id,
       debit_memo_account_id = EXCLUDED.debit_memo_account_id,
       price_variance_account_id = EXCLUDED.price_variance_account_id,
       default_currency = EXCLUDED.default_currency,
       three_way_match_tolerance_pct = EXCLUDED.three_way_match_tolerance_pct,
       enforce_three_way_match = EXCLUDED.enforce_three_way_match,
       auto_post_gl = EXCLUDED.auto_post_gl,
       aging_bucket_days = EXCLUDED.aging_bucket_days,
       updated_by = EXCLUDED.updated_by,
       version = ap_control_settings.version + 1
     RETURNING *`,
    [
      organizationId,
      data.payablesControlAccountId,
      data.expenseOrGrniAccountId,
      data.taxReceivableAccountId || null,
      data.cashClearingAccountId,
      data.withholdingTaxPayableAccountId || null,
      data.debitMemoAccountId || null,
      data.priceVarianceAccountId || null,
      data.defaultCurrency || 'USD',
      data.threeWayMatchTolerancePct ?? 2,
      data.enforceThreeWayMatch ?? true,
      data.autoPostGl ?? true,
      JSON.stringify(data.agingBucketDays || [30, 60, 90]),
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function findPaymentTermById(client, organizationId, paymentTermId) {
  if (!paymentTermId) return null;
  const { rows } = await client.query(
    `SELECT * FROM payment_terms WHERE organization_id = $1 AND id = $2`,
    [organizationId, paymentTermId]
  );
  return rows[0] || null;
}

async function findDuplicateSupplierInvoice(
  client,
  organizationId,
  supplierId,
  supplierInvoiceNumber
) {
  const { rows } = await client.query(
    `SELECT id, bill_number, supplier_invoice_number, status
     FROM ap_bills
     WHERE organization_id = $1
       AND supplier_id = $2
       AND LOWER(TRIM(supplier_invoice_number)) = LOWER(TRIM($3))
       AND status <> 'VOIDED'
     LIMIT 1`,
    [organizationId, supplierId, supplierInvoiceNumber]
  );
  return rows[0] || null;
}

async function listBills(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['b.organization_id = $1'];
  if (query.supplierId) {
    params.push(query.supplierId);
    where.push(`b.supplier_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`b.status = $${params.length}`);
  }
  if (query.matchStatus) {
    params.push(query.matchStatus);
    where.push(`b.match_status = $${params.length}`);
  }
  if (query.paymentHold !== undefined) {
    params.push(query.paymentHold);
    where.push(`b.payment_hold = $${params.length}`);
  }
  if (query.overdueOnly) {
    where.push(
      `b.due_date < CURRENT_DATE AND b.balance_due > 0 AND b.status IN ('POSTED', 'PARTIALLY_PAID')`
    );
  }
  if (query.q) {
    params.push(`%${query.q}%`);
    where.push(
      `(b.bill_number ILIKE $${params.length} OR b.supplier_invoice_number ILIKE $${params.length} OR s.name ILIKE $${params.length})`
    );
  }
  return runPagedSelect(client, {
    selectCols: 'b.*, s.name AS supplier_name, s.supplier_code',
    fromClause:
      'ap_bills b INNER JOIN suppliers s ON s.organization_id = b.organization_id AND s.id = b.supplier_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'b.bill_date DESC, b.created_at DESC',
    query
  });
}

async function findBillById(client, organizationId, billId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF b' : '';
  const { rows } = await client.query(
    `SELECT b.*, s.name AS supplier_name, s.supplier_code
     FROM ap_bills b
     INNER JOIN suppliers s ON s.organization_id = b.organization_id AND s.id = b.supplier_id
     WHERE b.organization_id = $1 AND b.id = $2${lock}`,
    [organizationId, billId]
  );
  return rows[0] || null;
}

async function findBillsByIds(client, organizationId, billIds = [], forUpdate = false) {
  if (!billIds || billIds.length === 0) return [];
  const sortedIds = [...new Set(billIds)].sort();
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM ap_bills
     WHERE organization_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id ASC${lock}`,
    [organizationId, sortedIds]
  );
  return rows;
}

async function findBillByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ap_bills WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function findBillByHandoffId(client, organizationId, handoffId) {
  if (!handoffId) return null;
  const { rows } = await client.query(
    `SELECT * FROM ap_bills
     WHERE organization_id = $1 AND purchase_handoff_id = $2 AND status <> 'VOIDED'`,
    [organizationId, handoffId]
  );
  return rows[0] || null;
}

async function listBillLines(client, organizationId, billId) {
  const { rows } = await client.query(
    `SELECT * FROM ap_bill_lines
     WHERE organization_id = $1 AND bill_id = $2
     ORDER BY line_number ASC`,
    [organizationId, billId]
  );
  return rows;
}

async function findThreeWayMatchByBillId(client, organizationId, billId) {
  const { rows } = await client.query(
    `SELECT * FROM ap_three_way_matches WHERE organization_id = $1 AND bill_id = $2`,
    [organizationId, billId]
  );
  return rows[0] || null;
}

async function insertBill(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_bills (
       organization_id, company_id, branch_id, supplier_id,
       purchase_order_id, goods_receipt_id, purchase_handoff_id, payment_term_id,
       bill_number, supplier_invoice_number, bill_date, due_date,
       currency_code, functional_currency, exchange_rate,
       subtotal_amount, discount_amount, tax_amount, total_amount,
       withholding_tax_rate_pct, withholding_tax_amount, net_payable_amount,
       paid_amount, debited_amount, balance_due,
       functional_net_payable, functional_balance_due,
       match_status, status, idempotency_key, notes, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
       $20,$21,$22,0.0000,0.0000,$22,$23,$23,$24,$25,$26,$27,$28,$28
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.supplierId,
      data.purchaseOrderId || null,
      data.goodsReceiptId || null,
      data.purchaseHandoffId || null,
      data.paymentTermId || null,
      data.billNumber,
      data.supplierInvoiceNumber,
      data.billDate,
      data.dueDate,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.subtotalAmount,
      data.discountAmount,
      data.taxAmount,
      data.totalAmount,
      data.withholdingTaxRatePct || '0.0000',
      data.withholdingTaxAmount || '0.0000',
      data.netPayableAmount,
      data.functionalNetPayable,
      data.matchStatus || 'UNMATCHED',
      data.status || 'PENDING_APPROVAL',
      data.idempotencyKey || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function insertBillLines(client, organizationId, billId, lines) {
  const inserted = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO ap_bill_lines (
         organization_id, bill_id, line_number, product_id,
         purchase_order_line_id, goods_receipt_line_id, description,
         quantity, unit_price, discount_amount, tax_amount, line_total, expense_account_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        organizationId,
        billId,
        line.lineNumber,
        line.productId || null,
        line.purchaseOrderLineId || null,
        line.goodsReceiptLineId || null,
        line.description,
        line.quantity,
        line.unitPrice,
        line.discountAmount,
        line.taxAmount,
        line.lineTotal,
        line.expenseAccountId || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function upsertThreeWayMatch(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_three_way_matches (
       organization_id, bill_id, purchase_order_id, goods_receipt_id,
       purchase_handoff_id, po_amount, receipt_accepted_amount,
       billed_net_amount, variance_amount, variance_pct, tolerance_pct,
       match_outcome, override_reason, evaluated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ON CONFLICT (organization_id, bill_id)
     DO UPDATE SET
       match_outcome = EXCLUDED.match_outcome,
       override_reason = COALESCE(EXCLUDED.override_reason, ap_three_way_matches.override_reason),
       evaluated_by = EXCLUDED.evaluated_by,
       evaluated_at = NOW()
     RETURNING *`,
    [
      data.organizationId,
      data.billId,
      data.purchaseOrderId || null,
      data.goodsReceiptId || null,
      data.purchaseHandoffId || null,
      data.poAmount,
      data.receiptAcceptedAmount,
      data.billedNetAmount,
      data.varianceAmount,
      data.variancePct,
      data.tolerancePct,
      data.matchOutcome,
      data.overrideReason || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function markBillApprovedAndPosted(
  client,
  organizationId,
  billId,
  { matchStatus, glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_bills
     SET status = 'POSTED',
         match_status = COALESCE($3::varchar, match_status),
         gl_journal_entry_id = $4::uuid,
         approved_by = $5::uuid,
         approved_at = NOW(),
         posted_by = $5::uuid,
         posted_at = NOW(),
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, billId, matchStatus ?? null, glJournalEntryId || null, actorUserId || null]
  );
  return rows[0] || null;
}

async function updateBillHold(
  client,
  organizationId,
  billId,
  { paymentHold, holdReason = null, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_bills
     SET payment_hold = $3::boolean,
         hold_reason = CASE WHEN $3::boolean THEN $4 ELSE NULL END,
         held_by = CASE WHEN $3::boolean THEN $5::uuid ELSE NULL END,
         held_at = CASE WHEN $3::boolean THEN NOW() ELSE NULL END,
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, billId, paymentHold, holdReason, actorUserId || null]
  );
  return rows[0] || null;
}

async function updateBillBalances(
  client,
  organizationId,
  billId,
  { paidAmount, debitedAmount, balanceDue, functionalBalanceDue, status, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_bills
     SET paid_amount = $3,
         debited_amount = $4,
         balance_due = $5,
         functional_balance_due = $6,
         status = $7::varchar,
         updated_by = COALESCE($8::uuid, updated_by),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      billId,
      paidAmount,
      debitedAmount,
      balanceDue,
      functionalBalanceDue,
      status,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function markBillVoided(
  client,
  organizationId,
  billId,
  { reversalJournalEntryId, voidReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_bills
     SET status = 'VOIDED',
         balance_due = 0.0000,
         functional_balance_due = 0.0000,
         reversal_journal_entry_id = $3::uuid,
         void_reason = $4,
         voided_by = $5::uuid,
         voided_at = NOW(),
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, billId, reversalJournalEntryId || null, voidReason, actorUserId || null]
  );
  return rows[0] || null;
}

async function listPaymentSchedules(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['ps.organization_id = $1'];
  if (query.supplierId) {
    params.push(query.supplierId);
    where.push(`ps.supplier_id = $${params.length}`);
  }
  if (query.billId) {
    params.push(query.billId);
    where.push(`ps.bill_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`ps.status = $${params.length}`);
  }
  return runPagedSelect(client, {
    selectCols: 'ps.*, b.bill_number, b.payment_hold, s.name AS supplier_name',
    fromClause:
      'ap_payment_schedules ps INNER JOIN ap_bills b ON b.organization_id = ps.organization_id AND b.id = ps.bill_id INNER JOIN suppliers s ON s.organization_id = ps.organization_id AND s.id = ps.supplier_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'ps.scheduled_date ASC, ps.installment_number ASC',
    query
  });
}

async function getNextScheduleInstallmentNumber(client, organizationId, billId) {
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(installment_number), 0)::int + 1 AS next_num
     FROM ap_payment_schedules
     WHERE organization_id = $1 AND bill_id = $2`,
    [organizationId, billId]
  );
  return rows[0]?.next_num || 1;
}

async function insertPaymentSchedule(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_payment_schedules (
       organization_id, bill_id, supplier_id, installment_number,
       scheduled_date, scheduled_amount, status, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      data.organizationId,
      data.billId,
      data.supplierId,
      data.installmentNumber,
      data.scheduledDate,
      data.scheduledAmount,
      data.status || 'SCHEDULED',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

module.exports = {
  findControlSettings,
  upsertControlSettings,
  findPaymentTermById,
  findDuplicateSupplierInvoice,
  listBills,
  findBillById,
  findBillsByIds,
  findBillByIdempotencyKey,
  findBillByHandoffId,
  listBillLines,
  findThreeWayMatchByBillId,
  insertBill,
  insertBillLines,
  upsertThreeWayMatch,
  markBillApprovedAndPosted,
  updateBillHold,
  updateBillBalances,
  markBillVoided,
  listPaymentSchedules,
  getNextScheduleInstallmentNumber,
  insertPaymentSchedule
};
