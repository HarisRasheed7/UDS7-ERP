'use strict';

const { runPagedSelect } = require('./apCommon.repository');

async function listDebitNotes(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['dn.organization_id = $1'];
  if (query.supplierId) {
    params.push(query.supplierId);
    where.push(`dn.supplier_id = $${params.length}`);
  }
  if (query.documentType) {
    params.push(query.documentType);
    where.push(`dn.document_type = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`dn.status = $${params.length}`);
  }
  return runPagedSelect(client, {
    selectCols: 'dn.*, s.name AS supplier_name, s.supplier_code',
    fromClause:
      'ap_debit_notes dn INNER JOIN suppliers s ON s.organization_id = dn.organization_id AND s.id = dn.supplier_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'dn.issue_date DESC, dn.created_at DESC',
    query
  });
}

async function findDebitNoteById(client, organizationId, debitId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF dn' : '';
  const { rows } = await client.query(
    `SELECT dn.*, s.name AS supplier_name, s.supplier_code
     FROM ap_debit_notes dn
     INNER JOIN suppliers s ON s.organization_id = dn.organization_id AND s.id = dn.supplier_id
     WHERE dn.organization_id = $1 AND dn.id = $2${lock}`,
    [organizationId, debitId]
  );
  return rows[0] || null;
}

async function findDebitNoteByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ap_debit_notes WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertDebitNote(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ap_debit_notes (
       organization_id, company_id, branch_id, document_type, supplier_id,
       bill_id, purchase_return_id, purchase_handoff_id, note_number, issue_date,
       currency_code, functional_currency, exchange_rate, net_amount, tax_amount,
       total_amount, applied_amount, remaining_amount, functional_total_amount,
       reason, status, idempotency_key, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0.0000,$16,$17,$18,$19,$20,$21
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.documentType || 'DEBIT_NOTE',
      data.supplierId,
      data.billId || null,
      data.purchaseReturnId || null,
      data.purchaseHandoffId || null,
      data.noteNumber,
      data.issueDate,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.netAmount,
      data.taxAmount || '0.0000',
      data.totalAmount,
      data.functionalTotalAmount,
      data.reason,
      data.status || 'PENDING_APPROVAL',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function transitionDebitNoteStatus(client, organizationId, debitId, data) {
  const { rows } = await client.query(
    `UPDATE ap_debit_notes
     SET status = $3::varchar,
         approved_by = COALESCE($4::uuid, approved_by),
         approved_at = CASE WHEN $3::varchar = 'APPROVED' THEN COALESCE(approved_at, NOW()) ELSE approved_at END,
         posted_by = COALESCE($5::uuid, posted_by),
         posted_at = CASE WHEN $3::varchar IN ('POSTED', 'APPLIED') THEN COALESCE(posted_at, NOW()) ELSE posted_at END,
         gl_journal_entry_id = COALESCE($6::uuid, gl_journal_entry_id),
         applied_amount = COALESCE($7, applied_amount),
         remaining_amount = COALESCE($8, remaining_amount),
         reversal_journal_entry_id = COALESCE($9::uuid, reversal_journal_entry_id),
         reversed_by = COALESCE($10::uuid, reversed_by),
         reversed_at = CASE WHEN $3::varchar = 'REVERSED' THEN NOW() ELSE reversed_at END,
         reversal_reason = COALESCE($11, reversal_reason),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      debitId,
      data.status,
      data.approvedBy ?? null,
      data.postedBy ?? null,
      data.glJournalEntryId ?? null,
      data.appliedAmount ?? null,
      data.remainingAmount ?? null,
      data.reversalJournalEntryId ?? null,
      data.reversedBy ?? null,
      data.reversalReason ?? null
    ]
  );
  return rows[0] || null;
}

async function queryOpenBillsForAging(
  client,
  organizationId,
  { supplierId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = [
    'b.organization_id = $1',
    `b.status IN ('POSTED', 'PARTIALLY_PAID')`,
    'b.balance_due > 0'
  ];
  if (supplierId) {
    params.push(supplierId);
    where.push(`b.supplier_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`b.bill_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT b.*, s.name AS supplier_name, s.supplier_code
     FROM ap_bills b
     INNER JOIN suppliers s ON s.organization_id = b.organization_id AND s.id = b.supplier_id
     WHERE ${where.join(' AND ')}
     ORDER BY s.name ASC, b.due_date ASC`,
    params
  );
  return rows;
}

async function queryUnappliedPayments(
  client,
  organizationId,
  { supplierId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = ['p.organization_id = $1', `p.status = 'POSTED'`, 'p.unapplied_amount > 0'];
  if (supplierId) {
    params.push(supplierId);
    where.push(`p.supplier_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`p.payment_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT p.*, s.name AS supplier_name, s.supplier_code
     FROM ap_payments p
     INNER JOIN suppliers s ON s.organization_id = p.organization_id AND s.id = p.supplier_id
     WHERE ${where.join(' AND ')}`,
    params
  );
  return rows;
}

async function queryUnappliedDebitNotes(
  client,
  organizationId,
  { supplierId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = [
    'dn.organization_id = $1',
    `dn.status IN ('POSTED', 'APPLIED')`,
    'dn.remaining_amount > 0'
  ];
  if (supplierId) {
    params.push(supplierId);
    where.push(`dn.supplier_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`dn.issue_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT dn.*, s.name AS supplier_name, s.supplier_code
     FROM ap_debit_notes dn
     INNER JOIN suppliers s ON s.organization_id = dn.organization_id AND s.id = dn.supplier_id
     WHERE ${where.join(' AND ')}`,
    params
  );
  return rows;
}

async function querySupplierStatementData(client, organizationId, supplierId) {
  const billsRes = await client.query(
    `SELECT * FROM ap_bills WHERE organization_id = $1 AND supplier_id = $2 ORDER BY bill_date ASC`,
    [organizationId, supplierId]
  );
  const payRes = await client.query(
    `SELECT * FROM ap_payments WHERE organization_id = $1 AND supplier_id = $2 ORDER BY payment_date ASC`,
    [organizationId, supplierId]
  );
  const dnRes = await client.query(
    `SELECT * FROM ap_debit_notes WHERE organization_id = $1 AND supplier_id = $2 ORDER BY issue_date ASC`,
    [organizationId, supplierId]
  );
  return {
    bills: billsRes.rows,
    payments: payRes.rows,
    debitNotes: dnRes.rows
  };
}

async function queryUnpostedApReferences(client, organizationId) {
  const billsRes = await client.query(
    `SELECT id, bill_number AS doc_number, 'BILL' AS doc_type
     FROM ap_bills
     WHERE organization_id = $1 AND status IN ('POSTED', 'PARTIALLY_PAID', 'PAID') AND gl_journal_entry_id IS NULL`,
    [organizationId]
  );
  const payRes = await client.query(
    `SELECT id, payment_number AS doc_number, 'PAYMENT' AS doc_type
     FROM ap_payments
     WHERE organization_id = $1 AND status = 'POSTED' AND gl_journal_entry_id IS NULL`,
    [organizationId]
  );
  const dnRes = await client.query(
    `SELECT id, note_number AS doc_number, document_type AS doc_type
     FROM ap_debit_notes
     WHERE organization_id = $1 AND status IN ('POSTED', 'APPLIED') AND gl_journal_entry_id IS NULL`,
    [organizationId]
  );
  return [...billsRes.rows, ...payRes.rows, ...dnRes.rows];
}

module.exports = {
  listDebitNotes,
  findDebitNoteById,
  findDebitNoteByIdempotencyKey,
  insertDebitNote,
  transitionDebitNoteStatus,
  queryOpenBillsForAging,
  queryUnappliedPayments,
  queryUnappliedDebitNotes,
  querySupplierStatementData,
  queryUnpostedApReferences
};
