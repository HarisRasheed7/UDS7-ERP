'use strict';

async function listBankAccounts(client, organizationId, query = {}) {
  const conditions = ['ba.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.accountType) {
    conditions.push(`ba.account_type = $${idx++}`);
    params.push(query.accountType);
  }
  if (query.isActive !== undefined) {
    conditions.push(`ba.is_active = $${idx++}`);
    params.push(query.isActive);
  }
  if (query.q) {
    conditions.push(
      `(ba.account_code ILIKE $${idx} OR ba.account_name ILIKE $${idx} OR COALESCE(ba.bank_name, '') ILIKE $${idx})`
    );
    params.push(`%${query.q}%`);
    idx += 1;
  }

  const where = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM bank_accounts ba WHERE ${where}`,
    params
  );
  const total = countRows[0]?.total || 0;

  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows } = await client.query(
    `SELECT ba.*, ga.account_code AS gl_account_code, ga.name AS gl_account_name
     FROM bank_accounts ba
     LEFT JOIN gl_accounts ga ON ga.organization_id = ba.organization_id AND ga.id = ba.gl_account_id
     WHERE ${where}
     ORDER BY ba.account_code ASC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  return { items: rows, total, limit, offset };
}

async function findBankAccountById(client, organizationId, accountId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE OF ba' : '';
  const { rows } = await client.query(
    `SELECT ba.*, ga.account_code AS gl_account_code, ga.name AS gl_account_name
     FROM bank_accounts ba
     LEFT JOIN gl_accounts ga ON ga.organization_id = ba.organization_id AND ga.id = ba.gl_account_id
     WHERE ba.organization_id = $1 AND ba.id = $2${lock}`,
    [organizationId, accountId]
  );
  return rows[0] || null;
}

async function findBankAccountByCode(client, organizationId, accountCode) {
  const { rows } = await client.query(
    `SELECT * FROM bank_accounts
     WHERE organization_id = $1 AND LOWER(account_code) = LOWER($2)`,
    [organizationId, accountCode]
  );
  return rows[0] || null;
}

async function insertBankAccount(client, data) {
  const { rows } = await client.query(
    `INSERT INTO bank_accounts (
       organization_id, company_id, branch_id, gl_account_id,
       account_code, account_name, account_type, bank_name,
       account_number_masked, routing_or_iban_masked, currency_code,
       opening_balance, book_balance, reconciled_balance,
       notes, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12,$13,$14,$14)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.branchId || null,
      data.glAccountId,
      data.accountCode,
      data.accountName,
      data.accountType || 'CHECKING',
      data.bankName || null,
      data.accountNumberMasked || null,
      data.routingOrIbanMasked || null,
      data.currencyCode || 'PKR',
      data.openingBalance || '0.0000',
      data.notes || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateBankAccount(client, organizationId, accountId, patch) {
  const { rows } = await client.query(
    `UPDATE bank_accounts
     SET account_name = COALESCE($3, account_name),
         bank_name = COALESCE($4, bank_name),
         is_active = COALESCE($5::boolean, is_active),
         notes = COALESCE($6, notes),
         updated_by = $7::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      accountId,
      patch.accountName ?? null,
      patch.bankName ?? null,
      patch.isActive ?? null,
      patch.notes ?? null,
      patch.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function updateBankAccountBalances(
  client,
  organizationId,
  accountId,
  { bookBalance, reconciledBalance, lastReconciledDate, actorUserId }
) {
  const { rows } = await client.query(
    `UPDATE bank_accounts
     SET book_balance = COALESCE($3::numeric, book_balance),
         reconciled_balance = COALESCE($4::numeric, reconciled_balance),
         last_reconciled_date = COALESCE($5::date, last_reconciled_date),
         updated_by = $6::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      accountId,
      bookBalance ?? null,
      reconciledBalance ?? null,
      lastReconciledDate ?? null,
      actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function listPaymentInstruments(client, organizationId, query = {}) {
  const conditions = ['pi.organization_id = $1'];
  const params = [organizationId];
  let idx = 2;

  if (query.bankAccountId) {
    conditions.push(`pi.bank_account_id = $${idx++}`);
    params.push(query.bankAccountId);
  }
  if (query.instrumentType) {
    conditions.push(`pi.instrument_type = $${idx++}`);
    params.push(query.instrumentType);
  }
  if (query.status) {
    conditions.push(`pi.status = $${idx++}`);
    params.push(query.status);
  }
  if (query.q) {
    conditions.push(
      `(pi.instrument_code ILIKE $${idx} OR pi.instrument_number ILIKE $${idx} OR COALESCE(pi.counterparty_name, '') ILIKE $${idx})`
    );
    params.push(`%${query.q}%`);
    idx += 1;
  }

  const where = conditions.join(' AND ');
  const { rows: countRows } = await client.query(
    `SELECT COUNT(*)::int AS total FROM payment_instruments pi WHERE ${where}`,
    params
  );
  const total = countRows[0]?.total || 0;

  const limit = Number(query.limit || 50);
  const offset = Number(query.offset || 0);
  const { rows } = await client.query(
    `SELECT pi.*, ba.account_code, ba.account_name
     FROM payment_instruments pi
     LEFT JOIN bank_accounts ba ON ba.organization_id = pi.organization_id AND ba.id = pi.bank_account_id
     WHERE ${where}
     ORDER BY pi.issue_date DESC, pi.created_at DESC
     LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );

  return { items: rows, total, limit, offset };
}

async function findPaymentInstrumentById(client, organizationId, instrumentId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM payment_instruments
     WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, instrumentId]
  );
  return rows[0] || null;
}

async function insertPaymentInstrument(client, data) {
  const { rows } = await client.query(
    `INSERT INTO payment_instruments (
       organization_id, bank_account_id, instrument_code, instrument_type,
       instrument_number, counterparty_type, counterparty_id, counterparty_name,
       issue_date, maturity_date, currency_code, amount, status, status_reason,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
     RETURNING *`,
    [
      data.organizationId,
      data.bankAccountId,
      data.instrumentCode,
      data.instrumentType,
      data.instrumentNumber,
      data.counterpartyType || 'OTHER',
      data.counterpartyId || null,
      data.counterpartyName || null,
      data.issueDate,
      data.maturityDate || null,
      data.currencyCode || 'PKR',
      data.amount,
      data.status || 'ISSUED',
      data.statusReason || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function transitionPaymentInstrument(client, organizationId, instrumentId, patch) {
  const { rows } = await client.query(
    `UPDATE payment_instruments
     SET status = $3,
         cleared_date = COALESCE($4::date, cleared_date),
         status_reason = COALESCE($5, status_reason),
         updated_by = $6::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      instrumentId,
      patch.status,
      patch.clearedDate ?? null,
      patch.statusReason ?? null,
      patch.actorUserId || null
    ]
  );
  return rows[0] || null;
}

module.exports = {
  listBankAccounts,
  findBankAccountById,
  findBankAccountByCode,
  insertBankAccount,
  updateBankAccount,
  updateBankAccountBalances,
  listPaymentInstruments,
  findPaymentInstrumentById,
  insertPaymentInstrument,
  transitionPaymentInstrument
};
