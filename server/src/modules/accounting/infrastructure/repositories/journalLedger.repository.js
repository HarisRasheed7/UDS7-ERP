'use strict';

const { runPagedSelect } = require('./glCommon.repository');

async function listJournalEntries(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  if (query.fiscalPeriodId) {
    params.push(query.fiscalPeriodId);
    where.push(`fiscal_period_id = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    where.push(`posting_date >= $${params.length}::date`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`posting_date <= $${params.length}::date`);
  }
  return runPagedSelect(client, {
    fromClause: 'gl_journal_entries',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'posting_date DESC, created_at DESC',
    query
  });
}

async function findJournalEntryById(client, organizationId, entryId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM gl_journal_entries WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, entryId]
  );
  return rows[0] || null;
}

async function findJournalByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM gl_journal_entries WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function listJournalLines(client, organizationId, journalEntryId) {
  const { rows } = await client.query(
    `SELECT l.*, a.account_code, a.name AS account_name
     FROM gl_journal_lines l
     INNER JOIN gl_accounts a ON a.organization_id = l.organization_id AND a.id = l.account_id
     WHERE l.organization_id = $1 AND l.journal_entry_id = $2
     ORDER BY l.line_number ASC`,
    [organizationId, journalEntryId]
  );
  return rows;
}

async function insertJournalEntry(client, data) {
  const { rows } = await client.query(
    `INSERT INTO gl_journal_entries (
       organization_id, company_id, branch_id, fiscal_period_id, entry_number,
       journal_type, source_module, source_document_type, source_document_id,
       posting_date, currency_code, functional_currency, exchange_rate,
       total_debit, total_credit, functional_total_debit, functional_total_credit,
       memo, status, reversed_entry_id, reversal_reason, idempotency_key, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23
     ) RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.fiscalPeriodId,
      data.entryNumber,
      data.journalType || 'GENERAL',
      data.sourceModule || 'ACCOUNTING',
      data.sourceDocumentType || null,
      data.sourceDocumentId || null,
      data.postingDate,
      data.currencyCode || 'PKR',
      data.functionalCurrency || 'PKR',
      data.exchangeRate || '1.00000000',
      data.totalDebit,
      data.totalCredit,
      data.functionalTotalDebit,
      data.functionalTotalCredit,
      data.memo || null,
      data.status || 'DRAFT',
      data.reversedEntryId || null,
      data.reversalReason || null,
      data.idempotencyKey || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function insertJournalLines(client, organizationId, journalEntryId, lines) {
  const inserted = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO gl_journal_lines (
         organization_id, journal_entry_id, line_number, account_id,
         cost_center_code, profit_center_code,
         debit_amount, credit_amount, functional_debit, functional_credit, description
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        organizationId,
        journalEntryId,
        line.lineNumber,
        line.accountId,
        line.costCenterCode || null,
        line.profitCenterCode || null,
        line.debitAmount,
        line.creditAmount,
        line.functionalDebit,
        line.functionalCredit,
        line.description || null
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function replaceDraftJournalLines(client, organizationId, journalEntryId, lines) {
  await client.query(
    `DELETE FROM gl_journal_lines WHERE organization_id = $1 AND journal_entry_id = $2`,
    [organizationId, journalEntryId]
  );
  return insertJournalLines(client, organizationId, journalEntryId, lines);
}

async function updateDraftJournalEntry(client, organizationId, entryId, data) {
  const { rows } = await client.query(
    `UPDATE gl_journal_entries
     SET fiscal_period_id = COALESCE($3, fiscal_period_id),
         posting_date = COALESCE($4, posting_date),
         memo = COALESCE($5, memo),
         total_debit = COALESCE($6, total_debit),
         total_credit = COALESCE($7, total_credit),
         functional_total_debit = COALESCE($8, functional_total_debit),
         functional_total_credit = COALESCE($9, functional_total_credit),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      entryId,
      data.fiscalPeriodId ?? null,
      data.postingDate ?? null,
      data.memo === undefined ? null : data.memo,
      data.totalDebit ?? null,
      data.totalCredit ?? null,
      data.functionalTotalDebit ?? null,
      data.functionalTotalCredit ?? null
    ]
  );
  return rows[0] || null;
}

async function transitionJournalStatus(client, organizationId, entryId, data) {
  const { rows } = await client.query(
    `UPDATE gl_journal_entries
     SET status = $3::varchar,
         approved_by = COALESCE($4::uuid, approved_by),
         approved_at = CASE WHEN $3::varchar = 'APPROVED' THEN NOW() ELSE approved_at END,
         posted_by = COALESCE($5::uuid, posted_by),
         posted_at = CASE WHEN $3::varchar = 'POSTED' THEN NOW() ELSE posted_at END,
         reversed_by_entry_id = COALESCE($6::uuid, reversed_by_entry_id),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      entryId,
      data.status,
      data.approvedBy ?? null,
      data.postedBy ?? null,
      data.reversedByEntryId ?? null
    ]
  );
  return rows[0] || null;
}

async function appendLedgerPostings(client, { entry, lines, actorUserId }) {
  const postings = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO gl_ledger_postings (
         organization_id, company_id, branch_id, fiscal_period_id,
         journal_entry_id, journal_line_id, account_id, posting_date,
         currency_code, functional_currency, exchange_rate,
         debit_amount, credit_amount, functional_debit, functional_credit,
         cost_center_code, posted_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        entry.organization_id,
        entry.company_id || null,
        entry.branch_id || null,
        entry.fiscal_period_id,
        entry.id,
        line.id,
        line.account_id,
        entry.posting_date,
        entry.currency_code,
        entry.functional_currency,
        entry.exchange_rate,
        line.debit_amount,
        line.credit_amount,
        line.functional_debit,
        line.functional_credit,
        line.cost_center_code || null,
        actorUserId || null
      ]
    );
    postings.push(rows[0]);
  }
  return postings;
}

async function listLedgerPostings(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['p.organization_id = $1'];
  if (query.accountId) {
    params.push(query.accountId);
    where.push(`p.account_id = $${params.length}`);
  }
  if (query.fiscalPeriodId) {
    params.push(query.fiscalPeriodId);
    where.push(`p.fiscal_period_id = $${params.length}`);
  }
  if (query.fromDate) {
    params.push(query.fromDate);
    where.push(`p.posting_date >= $${params.length}::date`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`p.posting_date <= $${params.length}::date`);
  }
  return runPagedSelect(client, {
    selectCols: 'p.*, a.account_code, a.name AS account_name, a.account_type',
    fromClause:
      'gl_ledger_postings p INNER JOIN gl_accounts a ON a.organization_id = p.organization_id AND a.id = p.account_id',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'p.posting_sequence DESC',
    query
  });
}

async function queryTrialBalanceAggregates(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['p.organization_id = $1'];
  if (query.fiscalPeriodId) {
    params.push(query.fiscalPeriodId);
    where.push(`p.fiscal_period_id = $${params.length}`);
  }
  if (query.toDate) {
    params.push(query.toDate);
    where.push(`p.posting_date <= $${params.length}::date`);
  }
  const { rows } = await client.query(
    `SELECT
       a.id AS account_id,
       a.account_code,
       a.name,
       a.account_type,
       a.normal_balance,
       COALESCE(SUM(p.functional_debit), 0)::numeric(20, 4) AS functional_debit,
       COALESCE(SUM(p.functional_credit), 0)::numeric(20, 4) AS functional_credit
     FROM gl_accounts a
     LEFT JOIN gl_ledger_postings p
       ON p.organization_id = a.organization_id
      AND p.account_id = a.id
      AND ${where.slice(1).join(' AND ') || 'TRUE'}
     WHERE a.organization_id = $1
     GROUP BY a.id, a.account_code, a.name, a.account_type, a.normal_balance
     HAVING COALESCE(SUM(p.functional_debit), 0) > 0 OR COALESCE(SUM(p.functional_credit), 0) > 0
     ORDER BY a.account_code ASC`,
    params
  );
  return rows;
}

async function queryAccountPostingTotals(client, organizationId, accountId, { asOfDate } = {}) {
  const params = [organizationId, accountId];
  let dateFilter = '';
  if (asOfDate) {
    params.push(asOfDate);
    dateFilter = ` AND p.posting_date <= $${params.length}::date`;
  }
  const { rows } = await client.query(
    `SELECT
       a.id AS account_id,
       a.account_code,
       a.name,
       a.account_type,
       a.normal_balance,
       a.is_control_account,
       COALESCE(SUM(p.functional_debit), 0)::numeric(20, 4) AS functional_debit,
       COALESCE(SUM(p.functional_credit), 0)::numeric(20, 4) AS functional_credit
     FROM gl_accounts a
     LEFT JOIN gl_ledger_postings p
       ON p.organization_id = a.organization_id
      AND p.account_id = a.id${dateFilter}
     WHERE a.organization_id = $1 AND a.id = $2
     GROUP BY a.id, a.account_code, a.name, a.account_type, a.normal_balance, a.is_control_account`,
    params
  );
  return rows[0] || null;
}

module.exports = {
  listJournalEntries,
  findJournalEntryById,
  findJournalByIdempotencyKey,
  listJournalLines,
  insertJournalEntry,
  insertJournalLines,
  replaceDraftJournalLines,
  updateDraftJournalEntry,
  transitionJournalStatus,
  appendLedgerPostings,
  listLedgerPostings,
  queryTrialBalanceAggregates,
  queryAccountPostingTotals
};
