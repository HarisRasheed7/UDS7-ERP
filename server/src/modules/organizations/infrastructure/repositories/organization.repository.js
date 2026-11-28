'use strict';

/**
 * PostgreSQL repository for Module 01 (Organization Management).
 * All tenant-owned queries execute inside RLS-scoped `withTenantTransaction` clients
 * AND maintain explicit `organization_id` predicates (defense-in-depth).
 */

async function listOrganizationsForUser(db, userId) {
  const res = await db.query(
    `SELECT
       o.id,
       o.code,
       o.name,
       o.legal_name,
       o.status,
       o.default_currency,
       o.timezone,
       o.locale,
       o.version,
       o.created_at,
       m.id AS membership_id,
       m.status AS membership_status,
       m.is_owner,
       m.is_default,
       m.default_company_id,
       m.default_branch_id
     FROM organization_memberships m
     INNER JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1
       AND m.status = 'ACTIVE'
       AND o.status = 'ACTIVE'
       AND o.deleted_at IS NULL
     ORDER BY m.is_default DESC, o.created_at ASC`,
    [userId]
  );
  return res.rows;
}

async function insertOrganization(
  client,
  { code, name, legalName = null, defaultCurrency, timezone, locale }
) {
  const res = await client.query(
    `INSERT INTO organizations (code, name, legal_name, default_currency, timezone, locale)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [code, name, legalName, defaultCurrency, timezone, locale]
  );
  return res.rows[0];
}

async function findCurrentOrganization(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM organizations WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [organizationId]
  );
  return res.rows[0] || null;
}

async function insertOrganizationSettings(
  client,
  {
    organizationId,
    fiscalYearStartMonth,
    fiscalYearStartDay,
    defaultCurrency,
    supportedCurrencies,
    timezone,
    defaultLanguage,
    dateFormat = 'YYYY-MM-DD',
    multiCompanyEnabled = false
  }
) {
  const res = await client.query(
    `INSERT INTO organization_settings
       (organization_id, fiscal_year_start_month, fiscal_year_start_day,
        default_currency, supported_currencies, timezone, default_language,
        date_format, multi_company_enabled)
     VALUES
       ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
     RETURNING *`,
    [
      organizationId,
      fiscalYearStartMonth,
      fiscalYearStartDay,
      defaultCurrency,
      JSON.stringify(supportedCurrencies || [defaultCurrency]),
      timezone,
      defaultLanguage,
      dateFormat,
      multiCompanyEnabled
    ]
  );
  return res.rows[0];
}

async function findOrganizationSettings(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM organization_settings WHERE organization_id = $1 LIMIT 1`,
    [organizationId]
  );
  return res.rows[0] || null;
}

async function updateOrganizationSettings(client, organizationId, expectedVersion, patch) {
  const res = await client.query(
    `UPDATE organization_settings
     SET default_currency = COALESCE($3, default_currency),
         supported_currencies = COALESCE($4::jsonb, supported_currencies),
         timezone = COALESCE($5, timezone),
         default_language = COALESCE($6, default_language),
         date_format = COALESCE($7, date_format),
         fiscal_year_start_month = COALESCE($8, fiscal_year_start_month),
         fiscal_year_start_day = COALESCE($9, fiscal_year_start_day),
         multi_company_enabled = COALESCE($10, multi_company_enabled),
         version = version + 1
     WHERE organization_id = $1
       AND version = $2
     RETURNING *`,
    [
      organizationId,
      expectedVersion,
      patch.defaultCurrency ?? null,
      patch.supportedCurrencies ? JSON.stringify(patch.supportedCurrencies) : null,
      patch.timezone ?? null,
      patch.defaultLanguage ?? null,
      patch.dateFormat ?? null,
      patch.fiscalYearStartMonth ?? null,
      patch.fiscalYearStartDay ?? null,
      patch.multiCompanyEnabled ?? null
    ]
  );
  return res.rows[0] || null;
}

async function insertFiscalYear(
  client,
  { organizationId, code, name, startDate, endDate, status = 'OPEN', isCurrent = false }
) {
  const res = await client.query(
    `INSERT INTO fiscal_years
       (organization_id, code, name, start_date, end_date, status, is_current)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [organizationId, code, name, startDate, endDate, status, isCurrent]
  );
  return res.rows[0];
}

async function listFiscalYears(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM fiscal_years WHERE organization_id = $1 ORDER BY start_date DESC`,
    [organizationId]
  );
  return res.rows;
}

async function insertCompany(
  client,
  {
    organizationId,
    code,
    name,
    legalName = null,
    taxRegistrationNumber = null,
    baseCurrency = 'USD',
    timezone = 'UTC',
    countryCode = null,
    isDefault = false
  }
) {
  const res = await client.query(
    `INSERT INTO companies
       (organization_id, code, name, legal_name, tax_registration_number,
        base_currency, timezone, country_code, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      organizationId,
      code,
      name,
      legalName,
      taxRegistrationNumber,
      baseCurrency,
      timezone,
      countryCode,
      isDefault
    ]
  );
  return res.rows[0];
}

async function listCompanies(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM companies WHERE organization_id = $1 ORDER BY is_default DESC, created_at ASC`,
    [organizationId]
  );
  return res.rows;
}

async function findCompanyById(client, organizationId, companyId) {
  const res = await client.query(
    `SELECT * FROM companies WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, companyId]
  );
  return res.rows[0] || null;
}

async function insertBranch(
  client,
  {
    organizationId,
    companyId,
    code,
    name,
    branchType = 'OPERATIONAL',
    timezone = null,
    phone = null,
    email = null,
    isDefault = false
  }
) {
  const res = await client.query(
    `INSERT INTO branches
       (organization_id, company_id, code, name, branch_type, timezone, phone, email, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [organizationId, companyId, code, name, branchType, timezone, phone, email, isDefault]
  );
  return res.rows[0];
}

async function listBranches(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM branches WHERE organization_id = $1 ORDER BY is_default DESC, created_at ASC`,
    [organizationId]
  );
  return res.rows;
}

async function findBranchById(client, organizationId, branchId) {
  const res = await client.query(
    `SELECT * FROM branches WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, branchId]
  );
  return res.rows[0] || null;
}

async function insertDepartment(
  client,
  { organizationId, companyId = null, branchId = null, parentDepartmentId = null, code, name }
) {
  const res = await client.query(
    `INSERT INTO departments
       (organization_id, company_id, branch_id, parent_department_id, code, name)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [organizationId, companyId, branchId, parentDepartmentId, code, name]
  );
  return res.rows[0];
}

async function listDepartments(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM departments WHERE organization_id = $1 ORDER BY created_at ASC`,
    [organizationId]
  );
  return res.rows;
}

async function findDepartmentById(client, organizationId, departmentId) {
  const res = await client.query(
    `SELECT * FROM departments WHERE organization_id = $1 AND id = $2 LIMIT 1`,
    [organizationId, departmentId]
  );
  return res.rows[0] || null;
}

async function insertLocation(
  client,
  { organizationId, companyId = null, branchId = null, code, name, locationType = 'OFFICE' }
) {
  const res = await client.query(
    `INSERT INTO locations
       (organization_id, company_id, branch_id, code, name, location_type)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [organizationId, companyId, branchId, code, name, locationType]
  );
  return res.rows[0];
}

async function listLocations(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM locations WHERE organization_id = $1 ORDER BY created_at ASC`,
    [organizationId]
  );
  return res.rows;
}

async function upsertMembership(
  client,
  {
    organizationId,
    userId,
    status = 'ACTIVE',
    isOwner = false,
    isDefault = false,
    defaultCompanyId = null,
    defaultBranchId = null,
    invitedBy = null
  }
) {
  const res = await client.query(
    `INSERT INTO organization_memberships
       (organization_id, user_id, status, is_owner, is_default,
        default_company_id, default_branch_id, invited_by, joined_at)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $3::varchar(32) = 'ACTIVE' THEN NOW() ELSE NULL END)
     ON CONFLICT (organization_id, user_id)
     DO UPDATE SET
       status = EXCLUDED.status,
       is_owner = EXCLUDED.is_owner,
       default_company_id = COALESCE(EXCLUDED.default_company_id, organization_memberships.default_company_id),
       default_branch_id = COALESCE(EXCLUDED.default_branch_id, organization_memberships.default_branch_id),
       joined_at = COALESCE(organization_memberships.joined_at, EXCLUDED.joined_at),
       version = organization_memberships.version + 1
     RETURNING *`,
    [
      organizationId,
      userId,
      status,
      isOwner,
      isDefault,
      defaultCompanyId,
      defaultBranchId,
      invitedBy
    ]
  );
  return res.rows[0];
}

async function listMemberships(client, organizationId) {
  const res = await client.query(
    `SELECT
       m.id,
       m.organization_id,
       m.user_id,
       m.status,
       m.is_owner,
       m.is_default,
       m.default_company_id,
       m.default_branch_id,
       m.joined_at,
       m.created_at,
       u.email,
       u.full_name
     FROM organization_memberships m
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.organization_id = $1
     ORDER BY m.created_at ASC`,
    [organizationId]
  );
  return res.rows;
}

async function recordAuditLog(
  client,
  tenantContext,
  { action, entityType, entityId = null, previousState = null, newState = null, ipAddress = null }
) {
  await client.query(
    `INSERT INTO audit_logs
       (organization_id, actor_user_id, actor_type, action, entity_type, entity_id,
        previous_state, new_state, request_id, correlation_id, ip_address)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)`,
    [
      tenantContext.organizationId,
      tenantContext.userId,
      tenantContext.actorType || 'USER',
      action,
      entityType,
      entityId,
      previousState ? JSON.stringify(previousState) : null,
      newState ? JSON.stringify(newState) : null,
      tenantContext.requestId,
      tenantContext.correlationId,
      ipAddress
    ]
  );
}

async function searchHierarchy(client, organizationId, queryTerm) {
  const pattern = `%${queryTerm}%`;
  const res = await client.query(
    `SELECT 'COMPANY' AS entity_type, id, code, name, status
     FROM companies
     WHERE organization_id = $1 AND (code ILIKE $2 OR name ILIKE $2)
     UNION ALL
     SELECT 'BRANCH' AS entity_type, id, code, name, status
     FROM branches
     WHERE organization_id = $1 AND (code ILIKE $2 OR name ILIKE $2)
     UNION ALL
     SELECT 'DEPARTMENT' AS entity_type, id, code, name, status
     FROM departments
     WHERE organization_id = $1 AND (code ILIKE $2 OR name ILIKE $2)
     UNION ALL
     SELECT 'LOCATION' AS entity_type, id, code, name, status
     FROM locations
     WHERE organization_id = $1 AND (code ILIKE $2 OR name ILIKE $2)
     ORDER BY entity_type ASC, code ASC
     LIMIT 50`,
    [organizationId, pattern]
  );
  return res.rows;
}

module.exports = {
  listOrganizationsForUser,
  insertOrganization,
  findCurrentOrganization,
  insertOrganizationSettings,
  findOrganizationSettings,
  updateOrganizationSettings,
  insertFiscalYear,
  listFiscalYears,
  insertCompany,
  listCompanies,
  findCompanyById,
  insertBranch,
  listBranches,
  findBranchById,
  insertDepartment,
  listDepartments,
  findDepartmentById,
  insertLocation,
  listLocations,
  upsertMembership,
  listMemberships,
  recordAuditLog,
  searchHierarchy
};
