'use strict';

async function listBankStatements(client, organizationId, query = {}) {
  const conditions = ['bs.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.bankAccountId) {
    conditions.push(`bs.bank_account_id = $${idx++}`);
    params.push(query.bankAccountId);
  }
  if (query.status) {
    conditions.push(`bs.status = $${idx++}`);
    params.push(query.status);
  }

  const where = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM bank_statements bs WHERE ${where}`,
    params
  );
  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows } = await client.query(
    `SELECT bs.*, ba.account_code, ba.account_name
     FROM bank_statements bs
     LEFT JOIN bank_accounts ba ON ba.organization_id = bs.organization_id AND ba.id = bs.bank_account_id
     WHERE ${where}
     ORDER BY bs.statement_date DESC, bs.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );
  return { items: rows, total: countRows[0]?.total || 0, limit, offset };
}

async function findBankStatementById(client, organizationId, statementId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM bank_statements WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, statementId]
  );
  return rows[0] || null;
}

async function findBankStatementByIdempotencyKey(client, organizationId, idempotencyKey) {
  if (!idempotencyKey) return null;
  const { rows } = await client.query(
    `SELECT * FROM bank_statements WHERE organization_id = $1 AND idempotency_key = $2`,
    [organizationId, idempotencyKey]
  );
  return rows[0] || null;
}

async function insertBankStatement(client, data) {
  const { rows } = await client.query(
    `INSERT INTO bank_statements (
       organization_id, bank_account_id, statement_number, statement_date,
       period_start_date, period_end_date, opening_balance, closing_balance,
       currency_code, status, idempotency_key, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      data.organizationId,
      data.bankAccountId,
      data.statementNumber,
      data.statementDate,
      data.periodStartDate,
      data.periodEndDate,
      data.openingBalance,
      data.closingBalance,
      data.currencyCode || 'PKR',
      data.status || 'IMPORTED',
      data.idempotencyKey || null,
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function insertBankStatementLines(client, organizationId, statementId, lines) {
  const inserted = [];
  for (const line of lines) {
    const { rows } = await client.query(
      `INSERT INTO bank_statement_lines (
         organization_id, statement_id, line_number, tx_date, value_date,
         reference, description, direction, amount, signed_amount
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        organizationId,
        statementId,
        line.lineNumber,
        line.txDate,
        line.valueDate || line.txDate,
        line.reference || null,
        line.description,
        line.direction,
        line.amount,
        line.signedAmount
      ]
    );
    inserted.push(rows[0]);
  }
  return inserted;
}

async function listBankStatementLines(client, organizationId, statementId) {
  const { rows } = await client.query(
    `SELECT * FROM bank_statement_lines
     WHERE organization_id = $1 AND statement_id = $2
     ORDER BY line_number ASC`,
    [organizationId, statementId]
  );
  return rows;
}

async function findBankStatementLineById(client, organizationId, lineId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM bank_statement_lines WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, lineId]
  );
  return rows[0] || null;
}

async function updateStatementLineMatch(
  client,
  organizationId,
  lineId,
  { matchStatus, matchedBankTxId = null, adjustmentBankTxId = null }
) {
  const { rows } = await client.query(
    `UPDATE bank_statement_lines
     SET match_status = $3,
         matched_bank_tx_id = $4::uuid,
         adjustment_bank_tx_id = COALESCE($5::uuid, adjustment_bank_tx_id),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, lineId, matchStatus, matchedBankTxId, adjustmentBankTxId]
  );
  return rows[0] || null;
}

async function updateStatementStatus(client, organizationId, statementId, status) {
  const { rows } = await client.query(
    `UPDATE bank_statements
     SET status = $3,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, statementId, status]
  );
  return rows[0] || null;
}

async function listBankReconciliations(client, organizationId, query = {}) {
  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM bank_reconciliations WHERE organization_id = $1`,
    [organizationId]
  );
  const { rows } = await client.query(
    `SELECT br.*, ba.account_code, ba.account_name, bs.statement_number
     FROM bank_reconciliations br
     LEFT JOIN bank_accounts ba ON ba.organization_id = br.organization_id AND ba.id = br.bank_account_id
     LEFT JOIN bank_statements bs ON bs.organization_id = br.organization_id AND bs.id = br.statement_id
     WHERE br.organization_id = $1
     ORDER BY br.as_of_date DESC, br.created_at DESC
     LIMIT $2 OFFSET $3`,
    [organizationId, limit, offset]
  );
  return { items: rows, total: countRows[0]?.total || 0, limit, offset };
}

async function findBankReconciliationById(client, organizationId, reconId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM bank_reconciliations WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, reconId]
  );
  return rows[0] || null;
}

async function findOpenReconciliationByStatementId(client, organizationId, statementId) {
  const { rows } = await client.query(
    `SELECT * FROM bank_reconciliations
     WHERE organization_id = $1 AND statement_id = $2 AND status = 'OPEN'`,
    [organizationId, statementId]
  );
  return rows[0] || null;
}

async function insertBankReconciliation(client, data) {
  const { rows } = await client.query(
    `INSERT INTO bank_reconciliations (
       organization_id, reconciliation_number, bank_account_id, statement_id,
       as_of_date, statement_closing_balance, book_balance_snapshot,
       unreconciled_book_inflows, unreconciled_book_outflows,
       unmatched_statement_net, adjusted_book_balance, difference_amount,
       status, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      data.organizationId,
      data.reconciliationNumber,
      data.bankAccountId,
      data.statementId,
      data.asOfDate,
      data.statementClosingBalance,
      data.bookBalanceSnapshot,
      data.unreconciledBookInflows,
      data.unreconciledBookOutflows,
      data.unmatchedStatementNet,
      data.adjustedBookBalance,
      data.differenceAmount,
      data.status || 'OPEN',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function completeBankReconciliation(
  client,
  organizationId,
  reconId,
  { summary, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_reconciliations
     SET book_balance_snapshot = $3,
         unreconciled_book_inflows = $4,
         unreconciled_book_outflows = $5,
         unmatched_statement_net = $6,
         adjusted_book_balance = $7,
         difference_amount = $8,
         status = 'COMPLETED',
         approved_by = $9::uuid,
         approved_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      reconId,
      summary.bookBalanceSnapshot,
      summary.unreconciledBookInflows,
      summary.unreconciledBookOutflows,
      summary.unmatchedStatementNet,
      summary.adjustedBookBalance,
      summary.differenceAmount,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function reverseBankReconciliation(
  client,
  organizationId,
  reconId,
  { reversalReason, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_reconciliations
     SET status = 'REVERSED',
         reversal_reason = $3,
         reversed_by = $4::uuid,
         reversed_at = NOW(),
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, reconId, reversalReason, actorUserId || null]
  );
  return rows[0] || null;
}

module.exports = {
  listBankStatements,
  findBankStatementById,
  findBankStatementByIdempotencyKey,
  insertBankStatement,
  insertBankStatementLines,
  listBankStatementLines,
  findBankStatementLineById,
  updateStatementLineMatch,
  updateStatementStatus,
  listBankReconciliations,
  findBankReconciliationById,
  findOpenReconciliationByStatementId,
  insertBankReconciliation,
  completeBankReconciliation,
  reverseBankReconciliation
};
