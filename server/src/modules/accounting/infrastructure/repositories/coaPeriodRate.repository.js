'use strict';

const { runPagedSelect } = require('./glCommon.repository');

async function listAccounts(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.accountType) {
    params.push(query.accountType);
    where.push(`account_type = $${params.length}`);
  }
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'gl_accounts',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'account_code ASC',
    query
  });
}

async function findAccountById(client, organizationId, accountId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM gl_accounts WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, accountId]
  );
  return rows[0] || null;
}

async function findAccountsByIds(client, organizationId, accountIds) {
  const { rows } = await client.query(
    `SELECT * FROM gl_accounts WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
    [organizationId, accountIds]
  );
  return rows;
}

async function insertAccount(client, data) {
  const { rows } = await client.query(
    `INSERT INTO gl_accounts (
       organization_id, company_id, parent_account_id, account_code, name,
       account_type, normal_balance, currency_code, is_control_account,
       allow_direct_posting, description, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
     RETURNING *`,
    [
      data.organizationId,
      data.companyId || null,
      data.parentAccountId || null,
      data.accountCode,
      data.name,
      data.accountType,
      data.normalBalance,
      data.currencyCode || 'USD',
      data.isControlAccount ?? false,
      data.allowDirectPosting ?? true,
      data.description || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateAccount(client, organizationId, accountId, data) {
  const { rows } = await client.query(
    `UPDATE gl_accounts
     SET name = COALESCE($3, name),
         allow_direct_posting = COALESCE($4, allow_direct_posting),
         description = COALESCE($5, description),
         status = COALESCE($6, status),
         updated_by = $7,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [
      organizationId,
      accountId,
      data.name ?? null,
      data.allowDirectPosting ?? null,
      data.description === undefined ? null : data.description,
      data.status ?? null,
      data.actorUserId || null
    ]
  );
  return rows[0] || null;
}

async function listFiscalPeriods(client, organizationId, query = {}) {
  const params = [organizationId];
  const where = ['organization_id = $1'];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  }
  return runPagedSelect(client, {
    fromClause: 'gl_fiscal_periods',
    whereSql: where.join(' AND '),
    params,
    orderBy: 'start_date DESC',
    query
  });
}

async function findFiscalPeriodById(client, organizationId, periodId, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  const { rows } = await client.query(
    `SELECT * FROM gl_fiscal_periods WHERE organization_id = $1 AND id = $2${lock}`,
    [organizationId, periodId]
  );
  return rows[0] || null;
}

async function findFiscalPeriodForDate(client, organizationId, postingDate) {
  const { rows } = await client.query(
    `SELECT *
     FROM gl_fiscal_periods
     WHERE organization_id = $1
       AND start_date <= $2::date
       AND end_date >= $2::date
     ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, start_date DESC
     LIMIT 1`,
    [organizationId, postingDate]
  );
  return rows[0] || null;
}

async function insertFiscalPeriod(client, data) {
  const { rows } = await client.query(
    `INSERT INTO gl_fiscal_periods (
       organization_id, fiscal_year_id, period_code, name,
       start_date, end_date, status, created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
     RETURNING *`,
    [
      data.organizationId,
      data.fiscalYearId || null,
      data.periodCode,
      data.name,
      data.startDate,
      data.endDate,
      data.status || 'OPEN',
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function updateFiscalPeriodStatus(client, organizationId, periodId, { status, actorUserId }) {
  const { rows } = await client.query(
    `UPDATE gl_fiscal_periods
     SET status = $3::varchar,
         closed_by = CASE WHEN $3::varchar = 'SOFT_CLOSED' THEN $4::uuid ELSE closed_by END,
         closed_at = CASE WHEN $3::varchar = 'SOFT_CLOSED' THEN NOW() ELSE closed_at END,
         locked_by = CASE WHEN $3::varchar = 'LOCKED' THEN $4::uuid ELSE locked_by END,
         locked_at = CASE WHEN $3::varchar = 'LOCKED' THEN NOW() ELSE locked_at END,
         updated_by = $4::uuid,
         version = version + 1
     WHERE organization_id = $1 AND id = $2
     RETURNING *`,
    [organizationId, periodId, status, actorUserId || null]
  );
  return rows[0] || null;
}

async function listExchangeRates(client, organizationId, query = {}) {
  return runPagedSelect(client, {
    fromClause: 'gl_exchange_rates',
    whereSql: 'organization_id = $1',
    params: [organizationId],
    orderBy: 'effective_date DESC, created_at DESC',
    query
  });
}

async function findEffectiveExchangeRate(
  client,
  organizationId,
  fromCurrency,
  toCurrency,
  effectiveDate
) {
  const { rows } = await client.query(
    `SELECT *
     FROM gl_exchange_rates
     WHERE organization_id = $1
       AND from_currency = $2
       AND to_currency = $3
       AND effective_date <= $4::date
       AND status = 'ACTIVE'
     ORDER BY effective_date DESC
     LIMIT 1`,
    [organizationId, fromCurrency, toCurrency, effectiveDate]
  );
  return rows[0] || null;
}

async function upsertExchangeRate(client, data) {
  const { rows } = await client.query(
    `INSERT INTO gl_exchange_rates (
       organization_id, from_currency, to_currency, effective_date, rate, source, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (organization_id, from_currency, to_currency, effective_date)
     DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, status = 'ACTIVE'
     RETURNING *`,
    [
      data.organizationId,
      data.fromCurrency,
      data.toCurrency,
      data.effectiveDate,
      data.rate,
      data.source || 'MANUAL',
      data.actorUserId || null
    ]
  );
  return rows[0];
}

async function listPostingRules(client, organizationId, query = {}) {
  return runPagedSelect(client, {
    fromClause: 'gl_posting_rules',
    whereSql: 'organization_id = $1',
    params: [organizationId],
    orderBy: 'rule_code ASC',
    query
  });
}

async function findPostingRuleByCode(client, organizationId, ruleCode) {
  const { rows } = await client.query(
    `SELECT *
     FROM gl_posting_rules
     WHERE organization_id = $1 AND LOWER(TRIM(rule_code)) = LOWER(TRIM($2)) AND is_active = TRUE`,
    [organizationId, ruleCode]
  );
  return rows[0] || null;
}

async function insertPostingRule(client, data) {
  const { rows } = await client.query(
    `INSERT INTO gl_posting_rules (
       organization_id, rule_code, name, source_event_type,
       debit_account_id, credit_account_id, tax_account_id, description,
       created_by, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
     RETURNING *`,
    [
      data.organizationId,
      data.ruleCode,
      data.name,
      data.sourceEventType,
      data.debitAccountId,
      data.creditAccountId,
      data.taxAccountId || null,
      data.description || null,
      data.actorUserId || null
    ]
  );
  return rows[0];
}

module.exports = {
  listAccounts,
  findAccountById,
  findAccountsByIds,
  insertAccount,
  updateAccount,
  listFiscalPeriods,
  findFiscalPeriodById,
  findFiscalPeriodForDate,
  insertFiscalPeriod,
  updateFiscalPeriodStatus,
  listExchangeRates,
  findEffectiveExchangeRate,
  upsertExchangeRate,
  listPostingRules,
  findPostingRuleByCode,
  insertPostingRule
};
