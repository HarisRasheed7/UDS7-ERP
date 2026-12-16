'use strict';

const { runPagedSelect } = require('./arCommon.repository');

async function listCreditNotes(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['cn.organization_id = $1'];
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`cn.customer_id = $${params.length}`);
  }
  if (query.documentType) {
    params.push(query.documentType);
    where.push(`cn.document_type = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`cn.status = $${params.length}`);
  }
  return runPagedSelect(client, {
    selectCols: 'cn.*, c.name AS customer_name, c.customer_code',
    fromClause:
      'ar_credit_notes cn INNER JOIN customers c ON c.organization_id = cn.organization_id AND c.id = cn.customer_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'cn.issue_date DESC, cn.created_at DESC',
    query
  });
}

async function findCreditNoteById(client, organizationId, creditId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF cn' : '';
  const { rows } = await client.query(
    `SELECT cn.*, c.name AS customer_name, c.customer_code
     FROM ar_credit_notes cn
     INNER JOIN customers c ON c.organization_id = cn.organization_id AND c.id = cn.customer_id
     WHERE cn.organization_id = $1 AND cn.id = $2${lock}`,
    [organizationId, creditId]
  );
  return rows[0] || null;
}

async function findCreditNoteByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ar_credit_notes WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertCreditNote(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_credit_notes (
       organization_id, company_id, branch_id, document_type, customer_id,
       invoice_id, sales_return_id, sales_handoff_id, credit_number, issue_date,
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
      data.documentType || 'CREDIT_NOTE',
      data.customerId,
      data.invoiceId || null,
      data.salesReturnId || null,
      data.salesHandoffId || null,
      data.creditNumber,
      data.issueDate,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.netAmount,
      data.taxAmount || '0.0000',
      data.totalAmount,
      data.functionalTotalAmount,
      data.reason,
      data.status || 'DRAFT',
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function transitionCreditNoteStatus(client, organizationId, creditId, data) {
  const { rows } = await client.query(
    `UPDATE ar_credit_notes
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
      creditId,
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

async function listDisputes(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['d.organization_id = $1'];
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`d.customer_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`d.status = $${params.length}`);
  }
  return runPagedSelect(client, {
    selectCols: 'd.*, c.name AS customer_name, i.invoice_number',
    fromClause:
      'ar_collection_disputes d INNER JOIN customers c ON c.organization_id = d.organization_id AND c.id = d.customer_id INNER JOIN ar_invoices i ON i.organization_id = d.organization_id AND i.id = d.invoice_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'd.opened_at DESC',
    query
  });
}

async function findDisputeById(client, organizationId, disputeId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF d' : '';
  const { rows } = await client.query(
    `SELECT d.*, c.name AS customer_name, i.invoice_number
     FROM ar_collection_disputes d
     INNER JOIN customers c ON c.organization_id = d.organization_id AND c.id = d.customer_id
     INNER JOIN ar_invoices i ON i.organization_id = d.organization_id AND i.id = d.invoice_id
     WHERE d.organization_id = $1 AND d.id = $2${lock}`,
    [organizationId, disputeId]
  );
  return rows[0] || null;
}

async function insertDispute(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_collection_disputes (
       organization_id, customer_id, invoice_id, dispute_number,
       reason_code, disputed_amount, status, owner_user_id,
       due_follow_up_date, resolution_notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,'OPEN',$7,$8,$9,$10,$10)
     RETURNING *`,
    [
      data.organizationId,
      data.customerId,
      data.invoiceId,
      data.disputeNumber,
      data.reasonCode,
      data.disputedAmount,
      data.ownerUserId || null,
      data.dueFollowUpDate || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateDispute(client, organizationId, disputeId, data) {
  const { rows } = await client.query(
    `UPDATE ar_collection_disputes
     SET status = $3::varchar,
         due_follow_up_date = COALESCE($4::date, due_follow_up_date),
         resolution_notes = COALESCE($5, resolution_notes),
         resolved_at = CASE WHEN $3::varchar IN ('RESOLVED_COLLECTIBLE', 'RESOLVED_CREDIT_ISSUED', 'CLOSED') THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
         updated_by = $6::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      disputeId,
      data.status,
      data.dueFollowUpDate ?? null,
      data.resolutionNotes ?? null,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function countOpenDisputesForInvoice(client, organizationId, invoiceId) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS cnt
     FROM ar_collection_disputes
     WHERE organization_id = $1 AND invoice_id = $2 AND status IN ('OPEN', 'IN_REVIEW')`,
    [organizationId, invoiceId]
  );
  return rows[0]?.cnt || 0;
}

async function setInvoiceDisputeStatus(client, organizationId, invoiceId, status) {
  const { rows } = await client.query(
    `UPDATE ar_invoices
     SET status = $3::varchar,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, invoiceId, status]
  );
  return rows[0] || null;
}

async function listReminders(client, organizationId, query = {}) {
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
  return runPagedSelect(client, {
    selectCols: 'r.*, c.name AS customer_name',
    fromClause:
      'ar_collection_reminders r INNER JOIN customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'r.created_at DESC',
    query
  });
}

async function insertReminder(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_collection_reminders (
       organization_id, customer_id, invoice_id, reminder_number,
       reminder_level, channel, sent_to, outstanding_snapshot,
       status, scheduled_for, sent_at, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      data.organizationId,
      data.customerId,
      data.invoiceId || null,
      data.reminderNumber,
      data.reminderLevel,
      data.channel || 'EMAIL',
      data.sentTo || null,
      data.outstandingSnapshot || '0.0000',
      data.status || 'SENT',
      data.scheduledFor || null,
      data.status === 'SCHEDULED' ? null : new Date(),
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function queryOpenInvoicesForAging(
  client,
  organizationId,
  { customerId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = [
    'i.organization_id = $1',
    `i.status IN ('POSTED', 'PARTIALLY_PAID', 'DISPUTED')`,
    'i.balance_due > 0'
  ];
  if (customerId) {
    params.push(customerId);
    where.push(`i.customer_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`i.invoice_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT i.*, c.name AS customer_name, c.customer_code
     FROM ar_invoices i
     INNER JOIN customers c ON c.organization_id = i.organization_id AND c.id = i.customer_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.name ASC, i.due_date ASC`,
    params
  );
  return rows;
}

async function queryUnappliedReceipts(
  client,
  organizationId,
  { customerId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = ['r.organization_id = $1', `r.status = 'POSTED'`, 'r.unapplied_amount > 0'];
  if (customerId) {
    params.push(customerId);
    where.push(`r.customer_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`r.receipt_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT r.*, c.name AS customer_name, c.customer_code
     FROM ar_receipts r
     INNER JOIN customers c ON c.organization_id = r.organization_id AND c.id = r.customer_id
     WHERE ${where.join(' AND ')}`,
    params
  );
  return rows;
}

async function queryUnappliedCreditNotes(
  client,
  organizationId,
  { customerId = null, asOfDate = null } = {}
) {
  const params = [organizationId];
  const where = [
    'cn.organization_id = $1',
    `cn.status IN ('POSTED', 'APPLIED')`,
    'cn.remaining_amount > 0'
  ];
  if (customerId) {
    params.push(customerId);
    where.push(`cn.customer_id = $${params.length}`);
  }
  if (asOfDate) {
    params.push(asOfDate);
    where.push(`cn.issue_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT cn.*, c.name AS customer_name, c.customer_code
     FROM ar_credit_notes cn
     INNER JOIN customers c ON c.organization_id = cn.organization_id AND c.id = cn.customer_id
     WHERE ${where.join(' AND ')}`,
    params
  );
  return rows;
}

async function queryCustomerStatementData(client, organizationId, customerId) {
  const [invRes, recRes, crRes] = await Promise.all([
    client.query(
      `SELECT * FROM ar_invoices WHERE organization_id = $1 AND customer_id = $2 ORDER BY invoice_date ASC`,
      [organizationId, customerId]
    ),
    client.query(
      `SELECT * FROM ar_receipts WHERE organization_id = $1 AND customer_id = $2 ORDER BY receipt_date ASC`,
      [organizationId, customerId]
    ),
    client.query(
      `SELECT * FROM ar_credit_notes WHERE organization_id = $1 AND customer_id = $2 ORDER BY issue_date ASC`,
      [organizationId, customerId]
    )
  ]);
  return {
    invoices: invRes.rows,
    receipts: recRes.rows,
    creditNotes: crRes.rows
  };
}

async function queryUnpostedArReferences(client, organizationId) {
  const [invRes, recRes, crRes] = await Promise.all([
    client.query(
      `SELECT id, invoice_number AS doc_number, 'INVOICE' AS doc_type
       FROM ar_invoices
       WHERE organization_id = $1 AND status IN ('POSTED', 'PARTIALLY_PAID', 'PAID', 'DISPUTED', 'WRITTEN_OFF') AND gl_journal_entry_id IS NULL`,
      [organizationId]
    ),
    client.query(
      `SELECT id, receipt_number AS doc_number, 'RECEIPT' AS doc_type
       FROM ar_receipts
       WHERE organization_id = $1 AND status = 'POSTED' AND gl_journal_entry_id IS NULL`,
      [organizationId]
    ),
    client.query(
      `SELECT id, credit_number AS doc_number, document_type AS doc_type
       FROM ar_credit_notes
       WHERE organization_id = $1 AND status IN ('POSTED', 'APPLIED') AND gl_journal_entry_id IS NULL`,
      [organizationId]
    )
  ]);
  return [...invRes.rows, ...recRes.rows, ...crRes.rows];
}

module.exports = {
  listCreditNotes,
  findCreditNoteById,
  findCreditNoteByIdempotencyKey,
  insertCreditNote,
  transitionCreditNoteStatus,
  listDisputes,
  findDisputeById,
  insertDispute,
  updateDispute,
  countOpenDisputesForInvoice,
  setInvoiceDisputeStatus,
  listReminders,
  insertReminder,
  queryOpenInvoicesForAging,
  queryUnappliedReceipts,
  queryUnappliedCreditNotes,
  queryCustomerStatementData,
  queryUnpostedArReferences
};
