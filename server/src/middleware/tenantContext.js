'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES
} = require('@platform/shared');
const { UUID_RE, withTenantTransaction } = require('../database');
const { createTenantContext } = require('../tenancy');
const {
  AppError,
  ForbiddenError,
  ValidationError,
  ServiceUnavailableError
} = require('../utils/errors');

/**
 * Fastify preHandler enforcing trusted server-side multi-tenant resolution.
 * Never trusts client-supplied organization/company/branch IDs without verifying:
 * 1. Valid active organization_memberships record for authenticated request.user
 * 2. Active organization lifecycle status
 * 3. Optional X-Company-Id / X-Branch-Id hierarchy containment inside RLS transaction
 *
 * @param {{ pool: import('pg').Pool | null, tenantCache?: object }} options
 */
function resolveTenantContext({ pool, tenantCache = null }) {
  return async function tenantContextPreHandler(request) {
    if (!pool) {
      throw new ServiceUnavailableError('Database pool is not configured for tenant resolution.');
    }
    if (!request.user || !request.session) {
      throw new ForbiddenError('Authenticated session is required prior to tenant resolution.');
    }

    const headerOrg = request.headers['x-organization-id'];
    let targetOrgId = null;

    if (typeof headerOrg === 'string' && headerOrg.trim().length > 0) {
      const candidate = headerOrg.trim();
      if (!UUID_RE.test(candidate)) {
        throw new ValidationError('Invalid X-Organization-Id header UUID.', [
          {
            field: 'headers.x-organization-id',
            code: 'INVALID_UUID',
            message: 'Expected valid UUID.'
          }
        ]);
      }
      targetOrgId = candidate;
    } else if (request.session.activeOrganizationId) {
      targetOrgId = request.session.activeOrganizationId;
    }

    if (!targetOrgId) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.NO_ACTIVE_ORGANIZATION,
        message: 'No active organization context selected for this session.'
      });
    }

    const headerCompany = request.headers['x-company-id'];
    const headerBranch = request.headers['x-branch-id'];
    if (
      typeof headerCompany === 'string' &&
      headerCompany.trim() &&
      !UUID_RE.test(headerCompany.trim())
    ) {
      throw new ValidationError('Invalid X-Company-Id UUID.');
    }
    if (
      typeof headerBranch === 'string' &&
      headerBranch.trim() &&
      !UUID_RE.test(headerBranch.trim())
    ) {
      throw new ValidationError('Invalid X-Branch-Id UUID.');
    }

    const requestedCompanyId =
      typeof headerCompany === 'string' && headerCompany.trim() ? headerCompany.trim() : null;
    const requestedBranchId =
      typeof headerBranch === 'string' && headerBranch.trim() ? headerBranch.trim() : null;

    // Step 1: Validate membership & organization status strictly inside user-scoped lookup
    // Uniform denial avoids leaking existence of unowned organization UUIDs.
    const lookup = await pool.query(
      `SELECT
         m.id AS membership_id,
         m.status AS membership_status,
         m.is_owner AS membership_is_owner,
         m.default_company_id AS membership_default_company_id,
         m.default_branch_id AS membership_default_branch_id,
         o.id AS org_id,
         o.status AS org_status,
         o.deleted_at AS org_deleted_at,
         o.default_currency,
         o.timezone,
         o.locale
       FROM organization_memberships m
       INNER JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1
         AND m.organization_id = $2
       LIMIT 1`,
      [request.user.id, targetOrgId]
    );

    if (lookup.rowCount === 0 || lookup.rows[0].membership_status === MEMBERSHIP_STATUSES.REMOVED) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
        message: 'You do not have access to the requested organization.'
      });
    }

    const row = lookup.rows[0];
    if (row.membership_status !== MEMBERSHIP_STATUSES.ACTIVE) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
        message: 'Your membership in this organization is not active.'
      });
    }

    if (row.org_status !== ORGANIZATION_STATUSES.ACTIVE || row.org_deleted_at !== null) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_ACCESS_DENIED,
        message: 'The organization is suspended or archived.'
      });
    }

    // Step 2: Validate optional sub-organization scopes (Company -> Branch hierarchy) via RLS tx
    let resolvedCompanyId = requestedCompanyId || row.membership_default_company_id || null;
    let resolvedBranchId = requestedBranchId || row.membership_default_branch_id || null;

    if (requestedCompanyId || requestedBranchId) {
      await withTenantTransaction(pool, { organizationId: row.org_id }, async (client) => {
        if (requestedCompanyId) {
          const compRes = await client.query(
            `SELECT id FROM companies WHERE id = $1 AND status = 'ACTIVE' LIMIT 1`,
            [requestedCompanyId]
          );
          if (compRes.rowCount === 0) {
            throw new AppError({
              statusCode: HTTP_STATUS.FORBIDDEN,
              code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
              message: 'Requested company does not belong to the active organization.'
            });
          }
          resolvedCompanyId = compRes.rows[0].id;
        }

        if (requestedBranchId) {
          const branchRes = await client.query(
            `SELECT id, company_id FROM branches WHERE id = $1 AND status = 'ACTIVE' LIMIT 1`,
            [requestedBranchId]
          );
          if (branchRes.rowCount === 0) {
            throw new AppError({
              statusCode: HTTP_STATUS.FORBIDDEN,
              code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
              message: 'Requested branch does not belong to the active organization.'
            });
          }
          if (resolvedCompanyId && branchRes.rows[0].company_id !== resolvedCompanyId) {
            throw new AppError({
              statusCode: HTTP_STATUS.FORBIDDEN,
              code: ERROR_CODES.INVALID_HIERARCHY_SCOPE,
              message: 'Requested branch does not belong to the selected company.'
            });
          }
          resolvedCompanyId = resolvedCompanyId || branchRes.rows[0].company_id;
          resolvedBranchId = branchRes.rows[0].id;
        }
      });
    }

    request.tenantContext = createTenantContext({
      organizationId: row.org_id,
      userId: request.user.id,
      sessionId: request.session.id,
      membershipId: row.membership_id,
      isOwner: row.membership_is_owner,
      actorType: 'USER',
      requestId: request.id,
      correlationId: request.correlationId,
      companyId: resolvedCompanyId,
      branchId: resolvedBranchId,
      defaultCurrency: row.default_currency,
      timezone: row.timezone,
      locale: row.locale
    });

    request.tenantCache = tenantCache;
  };
}

/**
 * Guard preHandler restricting organization administration mutations to organization owners
 * until granular RBAC/ABAC policy evaluation expands in Phase 09.
 */
function requireOrganizationOwner() {
  return async function orgOwnerPreHandler(request) {
    if (!request.tenantContext || !request.tenantContext.isOwner) {
      throw new ForbiddenError('Organization owner privileges are required for this operation.');
    }
  };
}

module.exports = {
  resolveTenantContext,
  requireOrganizationOwner
};
