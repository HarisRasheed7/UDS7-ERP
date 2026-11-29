'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES
} = require('@platform/shared');
const { withTransaction, withTenantTransaction } = require('../../../database');
const { signAccessToken, authRepository } = require('../../../auth');
const { createTenantContext, TenantOutboxRunner } = require('../../../tenancy');
const { seedOrganizationAuthorization } = require('../../../authorization');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const {
  AppError,
  ConflictError,
  NotFoundError,
  BusinessRuleError
} = require('../../../utils/errors');
const orgRepo = require('../infrastructure/repositories/organization.repository');

function serializeOrganization(org) {
  return {
    id: org.id,
    code: org.code,
    name: org.name,
    legalName: org.legal_name || null,
    status: org.status,
    defaultCurrency: org.default_currency,
    timezone: org.timezone,
    locale: org.locale,
    version: org.version,
    createdAt: org.created_at
  };
}

function serializeSettings(settings) {
  return {
    organizationId: settings.organization_id,
    fiscalYearStartMonth: settings.fiscal_year_start_month,
    fiscalYearStartDay: settings.fiscal_year_start_day,
    defaultCurrency: settings.default_currency,
    supportedCurrencies: settings.supported_currencies,
    timezone: settings.timezone,
    defaultLanguage: settings.default_language,
    dateFormat: settings.date_format,
    multiCompanyEnabled: settings.multi_company_enabled,
    version: settings.version,
    updatedAt: settings.updated_at
  };
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[,"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Provisions a new organization with default legal company, HQ branch, fiscal year,
 * settings, owner membership, immutable audit event, outbox event, and active session switch.
 */
async function provisionOrganization({
  pool,
  config,
  userId,
  sessionId,
  input,
  context = {},
  tenantCache = null
}) {
  const normalizedCode = input.code.trim().toLowerCase();

  const provisioned = await withTransaction(pool, async (client) => {
    const existingOrg = await client.query('SELECT id FROM organizations WHERE code = $1 LIMIT 1', [
      normalizedCode
    ]);
    if (existingOrg.rowCount > 0) {
      throw new ConflictError(
        'An organization with this code already exists.',
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    }

    const org = await orgRepo.insertOrganization(client, {
      code: normalizedCode,
      name: input.name.trim(),
      legalName: input.legalName ? input.legalName.trim() : null,
      defaultCurrency: input.defaultCurrency,
      timezone: input.timezone,
      locale: input.locale
    });

    if (sessionId) {
      await client.query('UPDATE user_sessions SET active_organization_id = $1 WHERE id = $2', [
        org.id,
        sessionId
      ]);
    }

    // Drop to non-superuser runtime role with strict RLS for all tenant-owned child inserts
    await client.query('SET LOCAL ROLE erp_app_runtime');
    await client.query("SELECT set_config('app.current_organization_id', $1, true)", [org.id]);

    const settings = await orgRepo.insertOrganizationSettings(client, {
      organizationId: org.id,
      fiscalYearStartMonth: input.fiscalYearStartMonth || 1,
      fiscalYearStartDay: input.fiscalYearStartDay || 1,
      defaultCurrency: org.default_currency,
      supportedCurrencies: [org.default_currency],
      timezone: org.timezone,
      defaultLanguage: org.locale
    });

    const defaultCompany = await orgRepo.insertCompany(client, {
      organizationId: org.id,
      code: 'MAIN',
      name: org.name,
      legalName: org.legal_name,
      baseCurrency: org.default_currency,
      timezone: org.timezone,
      isDefault: true
    });

    const defaultBranch = await orgRepo.insertBranch(client, {
      organizationId: org.id,
      companyId: defaultCompany.id,
      code: 'HQ',
      name: 'Headquarters',
      branchType: 'HEADQUARTERS',
      timezone: org.timezone,
      isDefault: true
    });

    const currentYear = new Date().getUTCFullYear();
    const initialFiscalYear = await orgRepo.insertFiscalYear(client, {
      organizationId: org.id,
      code: `FY${currentYear}`,
      name: `Fiscal Year ${currentYear}`,
      startDate: `${currentYear}-01-01`,
      endDate: `${currentYear}-12-31`,
      status: 'OPEN',
      isCurrent: true
    });

    const membership = await orgRepo.upsertMembership(client, {
      organizationId: org.id,
      userId,
      status: MEMBERSHIP_STATUSES.ACTIVE,
      isOwner: true,
      isDefault: true,
      defaultCompanyId: defaultCompany.id,
      defaultBranchId: defaultBranch.id,
      invitedBy: userId
    });

    const seededRoles = await seedOrganizationAuthorization(client, org.id, userId);

    const tenantContext = createTenantContext({
      organizationId: org.id,
      userId,
      sessionId,
      membershipId: membership.id,
      isOwner: true,
      requestId: context.requestId,
      correlationId: context.correlationId,
      companyId: defaultCompany.id,
      branchId: defaultBranch.id,
      defaultCurrency: org.default_currency,
      timezone: org.timezone,
      locale: org.locale
    });

    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'ORGANIZATION_PROVISIONED',
      entityType: 'organization',
      entityId: org.id,
      newState: { code: org.code, name: org.name, defaultCurrency: org.default_currency },
      ipAddress: context.ip
    });

    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'OrganizationProvisioned',
      aggregateType: 'organization',
      aggregateId: org.id,
      payload: { code: org.code, name: org.name }
    });

    return {
      organization: serializeOrganization(org),
      settings: serializeSettings(settings),
      defaultCompany,
      defaultBranch,
      initialFiscalYear,
      membership,
      seededRoles: Object.keys(seededRoles)
    };
  });

  if (tenantCache) {
    tenantCache.invalidateOrganization(provisioned.organization.id);
  }

  let accessToken = null;
  if (sessionId && config) {
    const userRow = await authRepository.findUserById(pool, userId);
    if (userRow) {
      accessToken = signAccessToken(
        {
          userId,
          sessionId,
          tokenVersion: userRow.token_version,
          organizationId: provisioned.organization.id
        },
        config
      );
    }
  }

  return {
    ...provisioned,
    accessToken
  };
}

/**
 * Lists all active organizations where the authenticated user holds an active membership.
 */
async function listUserOrganizations({ pool, userId }) {
  const rows = await orgRepo.listOrganizationsForUser(pool, userId);
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    legalName: r.legal_name,
    status: r.status,
    defaultCurrency: r.default_currency,
    timezone: r.timezone,
    locale: r.locale,
    membership: {
      id: r.membership_id,
      status: r.membership_status,
      isOwner: r.is_owner,
      isDefault: r.is_default,
      defaultCompanyId: r.default_company_id,
      defaultBranchId: r.default_branch_id
    }
  }));
}

/**
 * Performs security-validated active organization switching for an authenticated session,
 * verifies optional company/branch scopes, clears user's prior cached org context,
 * updates session active_organization_id, and reissues JWT bound to the new org.
 */
async function switchActiveOrganization({
  pool,
  config,
  userId,
  sessionId,
  previousOrganizationId = null,
  targetOrganizationId,
  companyId = null,
  branchId = null,
  context = {},
  tenantCache = null
}) {
  const lookup = await pool.query(
    `SELECT
       m.id AS membership_id,
       m.status AS membership_status,
       m.is_owner,
       m.default_company_id,
       m.default_branch_id,
       o.*,
       u.token_version
     FROM organization_memberships m
     INNER JOIN organizations o ON o.id = m.organization_id
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.user_id = $1
       AND m.organization_id = $2
     LIMIT 1`,
    [userId, targetOrganizationId]
  );

  if (lookup.rowCount === 0 || lookup.rows[0].membership_status !== MEMBERSHIP_STATUSES.ACTIVE) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.TENANT_ACCESS_DENIED,
      message: 'You do not have active membership in the target organization.'
    });
  }

  const orgRow = lookup.rows[0];
  if (orgRow.status !== ORGANIZATION_STATUSES.ACTIVE || orgRow.deleted_at !== null) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.TENANT_ACCESS_DENIED,
      message: 'Target organization is suspended or archived.'
    });
  }

  const switched = await withTenantTransaction(
    pool,
    { organizationId: orgRow.id },
    async (client) => {
      let activeCompanyId = companyId || orgRow.default_company_id || null;
      let activeBranchId = branchId || orgRow.default_branch_id || null;

      if (companyId) {
        const comp = await orgRepo.findCompanyById(client, orgRow.id, companyId);
        if (!comp) {
          throw new AppError({
            statusCode: HTTP_STATUS.FORBIDDEN,
            code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
            message: 'Company does not belong to target organization.'
          });
        }
        activeCompanyId = comp.id;
      }

      if (branchId) {
        const branch = await orgRepo.findBranchById(client, orgRow.id, branchId);
        if (!branch) {
          throw new AppError({
            statusCode: HTTP_STATUS.FORBIDDEN,
            code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
            message: 'Branch does not belong to target organization.'
          });
        }
        if (activeCompanyId && branch.company_id !== activeCompanyId) {
          throw new AppError({
            statusCode: HTTP_STATUS.FORBIDDEN,
            code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
            message: 'Branch does not belong to target company.'
          });
        }
        activeCompanyId = activeCompanyId || branch.company_id;
        activeBranchId = branch.id;
      }

      const settings = await orgRepo.findOrganizationSettings(client, orgRow.id);
      const companies = await orgRepo.listCompanies(client, orgRow.id);
      const branches = await orgRepo.listBranches(client, orgRow.id);

      const newTenantContext = createTenantContext({
        organizationId: orgRow.id,
        userId,
        sessionId,
        membershipId: orgRow.membership_id,
        isOwner: orgRow.is_owner,
        requestId: context.requestId,
        correlationId: context.correlationId,
        companyId: activeCompanyId,
        branchId: activeBranchId,
        defaultCurrency: orgRow.default_currency,
        timezone: orgRow.timezone,
        locale: orgRow.locale
      });

      await orgRepo.recordAuditLog(client, newTenantContext, {
        action: 'ORGANIZATION_SWITCHED',
        entityType: 'user_session',
        entityId: sessionId,
        previousState: { activeOrganizationId: previousOrganizationId },
        newState: {
          activeOrganizationId: orgRow.id,
          companyId: activeCompanyId,
          branchId: activeBranchId
        },
        ipAddress: context.ip
      });

      return { settings, companies, branches, activeCompanyId, activeBranchId };
    }
  );

  await pool.query(
    'UPDATE user_sessions SET active_organization_id = $1 WHERE id = $2 AND user_id = $3',
    [orgRow.id, sessionId, userId]
  );

  if (tenantCache && previousOrganizationId && previousOrganizationId !== orgRow.id) {
    tenantCache.del({ organizationId: previousOrganizationId }, ['overview']);
    tenantCache.del({ organizationId: previousOrganizationId }, ['user', userId, 'context']);
  }

  const accessToken = signAccessToken(
    {
      userId,
      sessionId,
      tokenVersion: orgRow.token_version,
      organizationId: orgRow.id
    },
    config
  );

  return {
    activeOrganization: serializeOrganization(orgRow),
    settings: switched.settings ? serializeSettings(switched.settings) : null,
    activeScope: {
      companyId: switched.activeCompanyId,
      branchId: switched.activeBranchId
    },
    availableCompanies: switched.companies,
    availableBranches: switched.branches,
    accessToken
  };
}

/**
 * Returns full active organization hierarchy overview (cached strictly under org:<orgId>:overview).
 */
async function getCurrentOrganizationOverview({ pool, tenantContext, tenantCache = null }) {
  if (tenantCache) {
    const cached = tenantCache.get(tenantContext, ['overview']);
    if (cached) return cached;
  }

  const overview = await withTenantTransaction(pool, tenantContext, async (client) => {
    const org = await orgRepo.findCurrentOrganization(client, tenantContext.organizationId);
    if (!org) {
      throw new NotFoundError('Active organization was not found.');
    }
    const settings = await orgRepo.findOrganizationSettings(client, tenantContext.organizationId);
    const companies = await orgRepo.listCompanies(client, tenantContext.organizationId);
    const branches = await orgRepo.listBranches(client, tenantContext.organizationId);
    const departments = await orgRepo.listDepartments(client, tenantContext.organizationId);
    const locations = await orgRepo.listLocations(client, tenantContext.organizationId);
    const fiscalYears = await orgRepo.listFiscalYears(client, tenantContext.organizationId);

    return {
      organization: serializeOrganization(org),
      settings: settings ? serializeSettings(settings) : null,
      activeScope: {
        companyId: tenantContext.companyId,
        branchId: tenantContext.branchId
      },
      companies,
      branches,
      departments,
      locations,
      fiscalYears
    };
  });

  if (tenantCache) {
    tenantCache.set(tenantContext, ['overview'], overview, 60000);
  }

  return overview;
}

async function updateSettings({
  pool,
  tenantContext,
  ifMatchHeader,
  patch,
  context = {},
  tenantCache = null
}) {
  const updated = await withTenantTransaction(pool, tenantContext, async (client) => {
    const current = await orgRepo.findOrganizationSettings(client, tenantContext.organizationId);
    if (!current) {
      throw new NotFoundError('Organization settings record not found.');
    }

    const expectedVersion = assertOptimisticLock(ifMatchHeader, current.version);
    const saved = await orgRepo.updateOrganizationSettings(
      client,
      tenantContext.organizationId,
      expectedVersion,
      patch
    );

    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'ORGANIZATION_SETTINGS_UPDATED',
      entityType: 'organization_settings',
      entityId: tenantContext.organizationId,
      previousState: serializeSettings(current),
      newState: serializeSettings(saved),
      ipAddress: context.ip
    });

    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'OrganizationSettingsUpdated',
      aggregateType: 'organization',
      aggregateId: tenantContext.organizationId,
      payload: patch
    });

    return saved;
  });

  if (tenantCache) {
    tenantCache.invalidateOrganization(tenantContext.organizationId);
  }

  return {
    settings: serializeSettings(updated),
    etag: formatEtag(updated.version)
  };
}

async function listCompanies({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listCompanies(client, tenantContext.organizationId)
  );
}

async function getCompanyById({ pool, tenantContext, companyId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await orgRepo.findCompanyById(client, tenantContext.organizationId, companyId);
    if (!row) {
      throw new NotFoundError('Company not found.');
    }
    return row;
  });
}

async function createCompany({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const company = await withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await orgRepo.insertCompany(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });
    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'COMPANY_CREATED',
      entityType: 'company',
      entityId: created.id,
      newState: { code: created.code, name: created.name },
      ipAddress: context.ip
    });
    return created;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return company;
}

async function listBranches({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listBranches(client, tenantContext.organizationId)
  );
}

async function getBranchById({ pool, tenantContext, branchId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await orgRepo.findBranchById(client, tenantContext.organizationId, branchId);
    if (!row) {
      throw new NotFoundError('Branch not found.');
    }
    return row;
  });
}

async function createBranch({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const branch = await withTenantTransaction(pool, tenantContext, async (client) => {
    const parentCompany = await orgRepo.findCompanyById(
      client,
      tenantContext.organizationId,
      input.companyId
    );
    if (!parentCompany) {
      throw new BusinessRuleError('Target company does not exist within the active organization.');
    }

    const created = await orgRepo.insertBranch(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });
    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'BRANCH_CREATED',
      entityType: 'branch',
      entityId: created.id,
      newState: { code: created.code, name: created.name, companyId: created.company_id },
      ipAddress: context.ip
    });
    return created;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return branch;
}

async function listDepartments({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listDepartments(client, tenantContext.organizationId)
  );
}

async function createDepartment({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const dept = await withTenantTransaction(pool, tenantContext, async (client) => {
    if (input.companyId) {
      const comp = await orgRepo.findCompanyById(
        client,
        tenantContext.organizationId,
        input.companyId
      );
      if (!comp) throw new BusinessRuleError('Company does not belong to active organization.');
    }
    if (input.branchId) {
      const br = await orgRepo.findBranchById(client, tenantContext.organizationId, input.branchId);
      if (!br) throw new BusinessRuleError('Branch does not belong to active organization.');
    }
    if (input.parentDepartmentId) {
      const parent = await orgRepo.findDepartmentById(
        client,
        tenantContext.organizationId,
        input.parentDepartmentId
      );
      if (!parent) {
        throw new BusinessRuleError('Parent department does not belong to active organization.');
      }
    }

    const created = await orgRepo.insertDepartment(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });
    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'DEPARTMENT_CREATED',
      entityType: 'department',
      entityId: created.id,
      newState: { code: created.code, name: created.name },
      ipAddress: context.ip
    });
    return created;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return dept;
}

async function listLocations({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listLocations(client, tenantContext.organizationId)
  );
}

async function createLocation({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const loc = await withTenantTransaction(pool, tenantContext, async (client) => {
    if (input.companyId) {
      const comp = await orgRepo.findCompanyById(
        client,
        tenantContext.organizationId,
        input.companyId
      );
      if (!comp) throw new BusinessRuleError('Company does not belong to active organization.');
    }
    if (input.branchId) {
      const br = await orgRepo.findBranchById(client, tenantContext.organizationId, input.branchId);
      if (!br) throw new BusinessRuleError('Branch does not belong to active organization.');
    }

    const created = await orgRepo.insertLocation(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });
    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'LOCATION_CREATED',
      entityType: 'location',
      entityId: created.id,
      newState: { code: created.code, name: created.name, locationType: created.location_type },
      ipAddress: context.ip
    });
    return created;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return loc;
}

async function listFiscalYears({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listFiscalYears(client, tenantContext.organizationId)
  );
}

async function createFiscalYear({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const fy = await withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await orgRepo.insertFiscalYear(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });
    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'FISCAL_YEAR_CREATED',
      entityType: 'fiscal_year',
      entityId: created.id,
      newState: { code: created.code, startDate: created.start_date, endDate: created.end_date },
      ipAddress: context.ip
    });
    return created;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return fy;
}

async function listMembers({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.listMemberships(client, tenantContext.organizationId)
  );
}

async function upsertMember({ pool, tenantContext, input, context = {} }) {
  const targetUser = await authRepository.findUserById(pool, input.userId);
  if (!targetUser) {
    throw new NotFoundError('Target user identity not found.');
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const membership = await orgRepo.upsertMembership(client, {
      organizationId: tenantContext.organizationId,
      userId: input.userId,
      status: input.status,
      isOwner: input.isOwner,
      defaultCompanyId: input.defaultCompanyId || null,
      defaultBranchId: input.defaultBranchId || null,
      invitedBy: tenantContext.userId
    });

    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'ORGANIZATION_MEMBERSHIP_UPDATED',
      entityType: 'organization_membership',
      entityId: membership.id,
      newState: {
        userId: membership.user_id,
        status: membership.status,
        isOwner: membership.is_owner
      },
      ipAddress: context.ip
    });

    return membership;
  });
}

async function searchHierarchy({ pool, tenantContext, queryTerm }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    orgRepo.searchHierarchy(client, tenantContext.organizationId, queryTerm)
  );
}

async function exportHierarchy({ pool, tenantContext, format = 'json', context = {} }) {
  const snapshot = await withTenantTransaction(pool, tenantContext, async (client) => {
    const org = await orgRepo.findCurrentOrganization(client, tenantContext.organizationId);
    const settings = await orgRepo.findOrganizationSettings(client, tenantContext.organizationId);
    const companies = await orgRepo.listCompanies(client, tenantContext.organizationId);
    const branches = await orgRepo.listBranches(client, tenantContext.organizationId);
    const departments = await orgRepo.listDepartments(client, tenantContext.organizationId);
    const locations = await orgRepo.listLocations(client, tenantContext.organizationId);

    await orgRepo.recordAuditLog(client, tenantContext, {
      action: 'ORGANIZATION_DATA_EXPORTED',
      entityType: 'organization',
      entityId: tenantContext.organizationId,
      newState: { format, companyCount: companies.length, branchCount: branches.length },
      ipAddress: context.ip
    });

    return {
      organization: serializeOrganization(org),
      settings: settings ? serializeSettings(settings) : null,
      companies,
      branches,
      departments,
      locations
    };
  });

  if (format === 'csv') {
    const header = 'organization_id,entity_type,id,code,name,status';
    const rows = [
      ...snapshot.companies.map((c) => ['COMPANY', c.id, c.code, c.name, c.status]),
      ...snapshot.branches.map((b) => ['BRANCH', b.id, b.code, b.name, b.status]),
      ...snapshot.departments.map((d) => ['DEPARTMENT', d.id, d.code, d.name, d.status]),
      ...snapshot.locations.map((l) => ['LOCATION', l.id, l.code, l.name, l.status])
    ].map(([entityType, id, code, name, status]) =>
      [tenantContext.organizationId, entityType, id, code, name, status]
        .map(escapeCsvCell)
        .join(',')
    );

    return {
      format: 'csv',
      filename: `org-${tenantContext.organizationId}-hierarchy.csv`,
      contentType: 'text/csv; charset=utf-8',
      body: [header, ...rows].join('\n')
    };
  }

  return {
    format: 'json',
    snapshot
  };
}

module.exports = {
  provisionOrganization,
  listUserOrganizations,
  switchActiveOrganization,
  getCurrentOrganizationOverview,
  updateSettings,
  listCompanies,
  getCompanyById,
  createCompany,
  listBranches,
  getBranchById,
  createBranch,
  listDepartments,
  createDepartment,
  listLocations,
  createLocation,
  listFiscalYears,
  createFiscalYear,
  listMembers,
  upsertMember,
  searchHierarchy,
  exportHierarchy
};
