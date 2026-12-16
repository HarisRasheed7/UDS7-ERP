'use strict';

const { runPagedSelect } = require('./arCommon.repository');

async function listReceipts(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['r.organization_id = $1'];
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`r.customer_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    where.push(`r.receipt_date >= $${params.length}::date`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`r.receipt_date <= $${params.length}::date`);
  }
  return runPagedSelect(client, {
    selectCols: 'r.*, c.name AS customer_name, c.customer_code',
    fromClause:
      'ar_receipts r INNER JOIN customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'r.receipt_date DESC, r.created_at DESC',
    query
  });
}

async function findReceiptById(client, organizationId, receiptId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF r' : '';
  const { rows } = await client.query(
    `SELECT r.*, c.name AS customer_name, c.customer_code
     FROM ar_receipts r
     INNER JOIN customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id
     WHERE r.organization_id = $1 AND r.id = $2${lock}`,
    [organizationId, receiptId]
  );
  return rows[0] || null;
}

async function findReceiptByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ar_receipts WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertReceipt(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_receipts (
       organization_id, company_id, branch_id, customer_id,
       receipt_number, receipt_date, payment_method, payment_reference,
       currency_code, functional_currency, exchange_rate,
       total_amount, allocated_amount, unapplied_amount, functional_total_amount,
       deposit_account_id, status, idempotency_key, notes, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0.0000,$12,$13,$14,'DRAFT',$15,$16,$17,$17
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.customerId,
      data.receiptNumber,
      data.receiptDate,
      data.paymentMethod || 'BANK_TRANSFER',
      data.paymentReference || null,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.totalAmount,
      data.functionalTotalAmount,
      data.depositAccountId || null,
      data.idempotencyKey || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function markReceiptPosted(
  client,
  organizationId,
  receiptId,
  { glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ar_receipts
     SET status = 'POSTED',
         gl_journal_entry_id = $3::uuid,
         posted_by = $4::uuid,
         posted_at = NOW(),
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, receiptId, glJournalEntryId || null, actorUserId || null]
  );
  return rows[0] || null;
}

async function updateReceiptAllocationTotals(
  client,
  organizationId,
  receiptId,
  { allocatedAmount, unappliedAmount, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ar_receipts
     SET allocated_amount = $3,
         unapplied_amount = $4,
         updated_by = COALESCE($5::uuid, updated_by),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, receiptId, allocatedAmount, unappliedAmount, actorUserId || null]
  );
  return rows[0] || null;
}

async function markReceiptReversed(
  client,
  organizationId,
  receiptId,
  { reversalJournalEntryId, reversalReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ar_receipts
     SET status = 'REVERSED',
         allocated_amount = 0.0000,
         unapplied_amount = 0.0000,
         reversal_journal_entry_id = $3::uuid,
         reversal_reason = $4,
         reversed_by = $5::uuid,
         reversed_at = NOW(),
         updated_by = $5::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, receiptId, reversalJournalEntryId || null, reversalReason, actorUserId || null]
  );
  return rows[0] || null;
}

async function insertPaymentAllocation(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_payment_allocations (
       organization_id, allocation_type, receipt_id, credit_note_id,
       invoice_id, customer_id, allocation_date, allocated_amount,
       functional_allocated_amount, status, idempotency_key, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ACTIVE',$10,$11)
     RETURNING *`,
    [
      data.organizationId,
      data.allocationType || 'RECEIPT',
      data.receiptId || null,
      data.creditNoteId || null,
      data.invoiceId,
      data.customerId,
      data.allocationDate,
      data.allocatedAmount,
      data.functionalAllocatedAmount,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listAllocationsByReceipt(
  client,
  organizationId,
  receiptId,
  { activeOnly = false } = {}
) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*, i.invoice_number, i.status AS invoice_status
     FROM ar_payment_allocations a
     INNER JOIN ar_invoices i ON i.organization_id = a.organization_id AND i.id = a.invoice_id
     WHERE a.organization_id = $1 AND a.receipt_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, receiptId]
  );
  return rows;
}

async function listAllocationsByInvoice(
  client,
  organizationId,
  invoiceId,
  { activeOnly = false } = {}
) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*
     FROM ar_payment_allocations a
     WHERE a.organization_id = $1 AND a.invoice_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, invoiceId]
  );
  return rows;
}

async function listAllocationsByCreditNote(
  client,
  organizationId,
  creditNoteId,
  { activeOnly = false } = {}
) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*, i.invoice_number
     FROM ar_payment_allocations a
     INNER JOIN ar_invoices i ON i.organization_id = a.organization_id AND i.id = a.invoice_id
     WHERE a.organization_id = $1 AND a.credit_note_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, creditNoteId]
  );
  return rows;
}

async function reverseAllocationRows(
  client,
  organizationId,
  allocationIds = [],
  { reversalReason, actorUserId }
) {
  if (!allocationIds || allocationIds.length === 0) return [];
  const { rows } = await client.query(
    `UPDATE ar_payment_allocations
     SET status = 'REVERSED',
         reversal_reason = $3,
         reversed_by = $4::uuid,
         reversed_at = NOW()
     WHERE organization_id = $1 AND id = ANY($2::uuid[]) AND status = 'ACTIVE'
     RETURNING *`,
    [organizationId, allocationIds, reversalReason, actorUserId || null]
  );
  return rows;
}

module.exports = {
  listReceipts,
  findReceiptById,
  findReceiptByIdempotencyKey,
  insertReceipt,
  markReceiptPosted,
  updateReceiptAllocationTotals,
  markReceiptReversed,
  insertPaymentAllocation,
  listAllocationsByReceipt,
  listAllocationsByInvoice,
  listAllocationsByCreditNote,
  reverseAllocationRows
};
