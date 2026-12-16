'use strict';

const { runPagedSelect } = require('./arCommon.repository');

async function findControlSettings(client, organizationId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM ar_control_settings WHERE organization_id = $1${lock}`,
    [organizationId]
  );
  return rows[0] || null;
}

async function upsertControlSettings(client, organizationId, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_control_settings (
       organization_id, receivables_control_account_id, revenue_account_id,
       tax_payable_account_id, cash_clearing_account_id, credit_memo_account_id,
       writeoff_expense_account_id, default_currency, enforce_credit_limit,
       auto_post_gl, aging_bucket_days, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$12)
     ON CONFLICT (organization_id)
     DO UPDATE SET
       receivables_control_account_id = EXCLUDED.receivables_control_account_id,
       revenue_account_id = EXCLUDED.revenue_account_id,
       tax_payable_account_id = EXCLUDED.tax_payable_account_id,
       cash_clearing_account_id = EXCLUDED.cash_clearing_account_id,
       credit_memo_account_id = EXCLUDED.credit_memo_account_id,
       writeoff_expense_account_id = EXCLUDED.writeoff_expense_account_id,
       default_currency = EXCLUDED.default_currency,
       enforce_credit_limit = EXCLUDED.enforce_credit_limit,
       auto_post_gl = EXCLUDED.auto_post_gl,
       aging_bucket_days = EXCLUDED.aging_bucket_days,
       updated_by = EXCLUDED.updated_by,
       version = ar_control_settings.version + 1
     RETURNING *`,
    [
      organizationId,
      data.receivablesControlAccountId,
      data.revenueAccountId,
      data.taxPayableAccountId || null,
      data.cashClearingAccountId,
      data.creditMemoAccountId || null,
      data.writeoffExpenseAccountId || null,
      data.defaultCurrency || 'USD',
      data.enforceCreditLimit ?? true,
      data.autoPostGl ?? true,
      JSON.stringify(data.agingBucketDays || [30, 60, 90]),
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function findCustomerById(client, organizationId, customerId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM customers WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, customerId]
  );
  return rows[0] || null;
}

async function findPaymentTermById(client, organizationId, paymentTermId) {
  if (!paymentTermId) return null;
  const { rows } = await client.query(
    `SELECT * FROM payment_terms WHERE organization_id = $1 AND id = $2`,
    [organizationId, paymentTermId]
  );
  return rows[0] || null;
}

async function queryCustomerOpenBalance(client, organizationId, customerId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(balance_due), 0)::numeric(20, 4) AS open_balance
     FROM ar_invoices
     WHERE organization_id = $1
       AND customer_id = $2
       AND status IN ('POSTED', 'PARTIALLY_PAID', 'DISPUTED')`,
    [organizationId, customerId]
  );
  return rows[0]?.open_balance || '0.0000';
}

async function listInvoices(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['i.organization_id = $1'];
  if (query.customerId) {
    params.push(query.customerId);
    where.push(`i.customer_id = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`i.status = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    where.push(`i.invoice_date >= $${params.length}::date`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`i.invoice_date <= $${params.length}::date`);
  }
  if (query.overdueOnly) {
    where.push(
      `i.due_date < CURRENT_DATE AND i.balance_due > 0 AND i.status IN ('POSTED', 'PARTIALLY_PAID', 'DISPUTED')`
    );
  }
  if (query.q) {
    params.push(`%${query.q}%`);
    where.push(
      `(i.invoice_number ILIKE $${params.length} OR c.name ILIKE $${params.length} OR c.customer_code ILIKE $${params.length})`
    );
  }
  return runPagedSelect(client, {
    selectCols: 'i.*, c.name AS customer_name, c.customer_code',
    fromClause:
      'ar_invoices i INNER JOIN customers c ON c.organization_id = i.organization_id AND c.id = i.customer_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'i.invoice_date DESC, i.created_at DESC',
    query
  });
}

async function findInvoiceById(client, organizationId, invoiceId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF i' : '';
  const { rows } = await client.query(
    `SELECT i.*, c.name AS customer_name, c.customer_code
     FROM ar_invoices i
     INNER JOIN customers c ON c.organization_id = i.organization_id AND c.id = i.customer_id
     WHERE i.organization_id = $1 AND i.id = $2${lock}`,
    [organizationId, invoiceId]
  );
  return rows[0] || null;
}

async function findInvoicesByIds(client, organizationId, invoiceIds = [], forUpdate = false) {
  if (!invoiceIds || invoiceIds.length === 0) return [];
  const sortedIds = [...new Set(invoiceIds)].sort();
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM ar_invoices
     WHERE organization_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id ASC${lock}`,
    [organizationId, sortedIds]
  );
  return rows;
}

async function findInvoiceByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM ar_invoices WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function findInvoiceByHandoffId(client, organizationId, handoffId) {
  if (!handoffId) return null;
  const { rows } = await client.query(
    `SELECT * FROM ar_invoices
     WHERE organization_id = $1 AND sales_handoff_id = $2 AND status <> 'VOIDED'`,
    [organizationId, handoffId]
  );
  return rows[0] || null;
}

async function listInvoiceLines(client, organizationId, invoiceId) {
  const { rows } = await client.query(
    `SELECT * FROM ar_invoice_lines
     WHERE organization_id = $1 AND invoice_id = $2
     ORDER BY line_number ASC`,
    [organizationId, invoiceId]
  );
  return rows;
}

async function insertInvoice(client, data) {
  const { rows } = await client.query(
    `INSERT INTO ar_invoices (
       organization_id, company_id, branch_id, customer_id,
       sales_order_id, sales_handoff_id, payment_term_id,
       invoice_number, invoice_date, due_date, currency_code, functional_currency,
       exchange_rate, subtotal_amount, discount_amount, tax_amount, total_amount,
       paid_amount, credited_amount, written_off_amount, balance_due,
       functional_total_amount, functional_balance_due, status,
       idempotency_key, notes, created_by, updated_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
       0.0000,0.0000,0.0000,$17,$18,$18,'DRAFT',$19,$20,$21,$21
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.customerId,
      data.salesOrderId || null,
      data.salesHandoffId || null,
      data.paymentTermId || null,
      data.invoiceNumber,
      data.invoiceDate,
      data.dueDate,
      data.currencyCode || 'USD',
      data.functionalCurrency || 'USD',
      data.exchangeRate || '1.00000000',
      data.subtotalAmount,
      data.discountAmount,
      data.taxAmount,
      data.totalAmount,
      data.functionalTotalAmount,
      data.idempotencyKey || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function insertInvoiceLines(client, organizationId, invoiceId, lines) {
  const inserted = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO ar_invoice_lines (
         organization_id, invoice_id, line_number, product_id, description,
         quantity, unit_price, discount_amount, tax_amount, line_total, revenue_account_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        organizationId,
        invoiceId,
        line.lineNumber,
        line.productId || null,
        line.description,
        line.quantity,
        line.unitPrice,
        line.discountAmount,
        line.taxAmount,
        line.lineTotal,
        line.revenueAccountId || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function markInvoicePosted(
  client,
  organizationId,
  invoiceId,
  { glJournalEntryId, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ar_invoices
     SET status = 'POSTED',
         gl_journal_entry_id = $3::uuid,
         posted_by = $4::uuid,
         posted_at = NOW(),
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, invoiceId, glJournalEntryId || null, actorUserId || null]
  );
  return rows[0] || null;
}

async function updateInvoiceBalances(
  client,
  organizationId,
  invoiceId,
  {
    paidAmount,
    creditedAmount,
    writtenOffAmount,
    balanceDue,
    functionalBalanceDue,
    status,
    actorUserId
  }
) {
  const { rows } = await client.query(
    `UPDATE ar_invoices
     SET paid_amount = $3,
         credited_amount = $4,
         written_off_amount = $5,
         balance_due = $6,
         functional_balance_due = $7,
         status = $8::varchar,
         updated_by = COALESCE($9::uuid, updated_by),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      invoiceId,
      paidAmount,
      creditedAmount,
      writtenOffAmount,
      balanceDue,
      functionalBalanceDue,
      status,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function markInvoiceVoided(
  client,
  organizationId,
  invoiceId,
  { reversalJournalEntryId, voidReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE ar_invoices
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
    [organizationId, invoiceId, reversalJournalEntryId || null, voidReason, actorUserId || null]
  );
  return rows[0] || null;
}

module.exports = {
  findControlSettings,
  upsertControlSettings,
  findCustomerById,
  findPaymentTermById,
  queryCustomerOpenBalance,
  listInvoices,
  findInvoiceById,
  findInvoicesByIds,
  findInvoiceByIdempotencyKey,
  findInvoiceByHandoffId,
  listInvoiceLines,
  insertInvoice,
  insertInvoiceLines,
  markInvoicePosted,
  updateInvoiceBalances,
  markInvoiceVoided
};
