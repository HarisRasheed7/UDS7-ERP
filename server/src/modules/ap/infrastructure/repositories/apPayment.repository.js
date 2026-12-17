'use strict';

const { runPagedSelect } = require('./apCommon.repository');

async function listPayments(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['p.organization_id = $1'];
  if (query.supplierId) {
    params.push(query.supplierId);
    where.push(`p.supplier_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`p.status = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    where.push(`p.payment_date >= $${params.length}::date`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`p.payment_date <= $${params.length}::date`);
  }
  return runPagedSelect(client, {
    selectCols: 'p.*, s.name AS supplier_name, s.supplier_code',
    fromClause:
      'ap_payments p INNER JOIN suppliers s ON s.organization_id = p.organization_id AND s.id = p.supplier_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'p.payment_date DESC, p.created_at DESC',
    query
  });
}

async function findPaymentById(client, organizationId, paymentId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF p' : '';
  const { rows } = await client.query(
    `SELECT p.*, s.name AS supplier_name, s.supplier_code
     FROM ap_payments p
     INNER JOIN suppliers s ON s.organization_id = p.organization_id AND s.id = p.supplier_id
     WHERE p.organization_id = $1 AND p.id = $2${lock}`,
    [organizationId, paymentId]
  );
  return rows[0] || null;
}

async function findPaymentByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ap_payments WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertPayment(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_payments (
       organization_id, company_id, branch_id, supplier_id,
       payment_number, payment_date, payment_method, payment_reference,
       currency_code, functional_currency, exchange_rate,
       total_amount, allocated_amount, unapplied_amount, functional_total_amount,
       payment_account_id, status, idempotency_key, notes, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0.0000,$12,$13,$14,$15,$16,$17,$18,$18
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.supplierId,
      data.paymentNumber,
      data.paymentDate,
      data.paymentMethod || 'BANK_TRANSFER',
      data.paymentReference || null,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.totalAmount,
      data.functionalTotalAmount,
      data.paymentAccountId || null,
      data.status || 'PENDING_APPROVAL',
      data.idempotencyKey || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function markPaymentApprovedAndPosted(
  client,
  organizationId,
  paymentId,
  { glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_payments
     SET status = 'POSTED',
         gl_journal_entry_id = $3::uuid,
         approved_by = $4::uuid,
         approved_at = NOW(),
         posted_by = $4::uuid,
         posted_at = NOW(),
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, paymentId, glJournalEntryId || null, actorUserId || null]
  );
  return rows[0] || null;
}

async function updatePaymentAllocationTotals(
  client,
  organizationId,
  paymentId,
  { allocatedAmount, unappliedAmount, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_payments
     SET allocated_amount = $3,
         unapplied_amount = $4,
         updated_by = COALESCE($5::uuid, updated_by),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, paymentId, allocatedAmount, unappliedAmount, actorUserId || null]
  );
  return rows[0] || null;
}

async function markPaymentReversed(
  client,
  organizationId,
  paymentId,
  { reversalJournalEntryId, reversalReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ap_payments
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
    [organizationId, paymentId, reversalJournalEntryId || null, reversalReason, actorUserId || null]
  );
  return rows[0] || null;
}

async function insertPaymentAllocation(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_payment_allocations (
       organization_id, allocation_type, payment_id, debit_note_id,
       bill_id, supplier_id, allocation_date, allocated_amount,
       functional_allocated_amount, status, idempotency_key, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'ACTIVE',$10,$11)
     RETURNING *`,
    [
      data.organizationId,
      data.allocationType || 'PAYMENT',
      data.paymentId || null,
      data.debitNoteId || null,
      data.billId,
      data.supplierId,
      data.allocationDate,
      data.allocatedAmount,
      data.functionalAllocatedAmount,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listAllocationsByPayment(
  client,
  organizationId,
  paymentId,
  { activeOnly = false } = {}
) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*, b.bill_number, b.supplier_invoice_number
     FROM ap_payment_allocations a
     INNER JOIN ap_bills b ON b.organization_id = a.organization_id AND b.id = a.bill_id
     WHERE a.organization_id = $1 AND a.payment_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, paymentId]
  );
  return rows;
}

async function listAllocationsByBill(client, organizationId, billId, { activeOnly = false } = {}) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*
     FROM ap_payment_allocations a
     WHERE a.organization_id = $1 AND a.bill_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, billId]
  );
  return rows;
}

async function listAllocationsByDebitNote(
  client,
  organizationId,
  debitNoteId,
  { activeOnly = false } = {}
) {
  const activeFilter = activeOnly ? ` AND a.status = 'ACTIVE'` : '';
  const { rows } = await client.query(
    `SELECT a.*, b.bill_number
     FROM ap_payment_allocations a
     INNER JOIN ap_bills b ON b.organization_id = a.organization_id AND b.id = a.bill_id
     WHERE a.organization_id = $1 AND a.debit_note_id = $2${activeFilter}
     ORDER BY a.created_at ASC`,
    [organizationId, debitNoteId]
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
    `UPDATE ap_payment_allocations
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
  listPayments,
  findPaymentById,
  findPaymentByIdempotencyKey,
  insertPayment,
  markPaymentApprovedAndPosted,
  updatePaymentAllocationTotals,
  markPaymentReversed,
  insertPaymentAllocation,
  listAllocationsByPayment,
  listAllocationsByBill,
  listAllocationsByDebitNote,
  reverseAllocationRows
};
