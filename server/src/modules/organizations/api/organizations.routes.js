'use strict';

const {
  PERMISSIONS,
  createOrganizationSchema,
  updateOrganizationSettingsSchema,
  switchOrganizationSchema,
  createCompanySchema,
  createBranchSchema,
  createDepartmentSchema,
  createLocationSchema,
  createFiscalYearSchema,
  upsertMembershipSchema,
  orgSearchQuerySchema,
  orgExportQuerySchema,
  uuidParamSchema
} = require('@platform/shared');
const orgService = require('../application/organization.service');
const { ServiceUnavailableError } = require('../../../utils/errors');
const { sendSuccess, sendCreated } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  createAuthorizationGuard,
  validateRequest,
  setAuthCookies
} = require('../../../middleware');

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool) {
  if (!pool) {
    throw new ServiceUnavailableError('Database pool is not configured for organizations.');
  }
  return pool;
}

/**
 * Registers Module 01 Organization & Tenant Context API endpoints under /api/v1.
 */
async function registerOrganizationRoutes(fastify, options) {
  const { config, pool, tenantCache } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // Switch active organization on authenticated session
  fastify.post(
    '/auth/switch-organization',
    { preHandler: [requireAuth, validateRequest({ body: switchOrganizationSchema })] },
    async (request, reply) => {
      const switched = await orgService.switchActiveOrganization({
        pool: ensurePool(pool),
        config,
        userId: request.user.id,
        sessionId: request.session.id,
        previousOrganizationId: request.session.activeOrganizationId,
        targetOrganizationId: request.body.organizationId,
        companyId: request.body.companyId || null,
        branchId: request.body.branchId || null,
        context: requestMeta(request),
        tenantCache
      });

      const cookieRefresh = request.cookies && request.cookies.erp_refresh_token;
      const cookieCsrf = request.cookies && request.cookies.erp_csrf_token;
      if (cookieRefresh && cookieCsrf) {
        setAuthCookies(reply, config, {
          accessToken: switched.accessToken,
          refreshToken: cookieRefresh,
          csrfToken: cookieCsrf
        });
      }

      return sendSuccess(reply, request, switched);
    }
  );

  // Pre-tenant authenticated endpoints (create org / list accessible orgs)
  fastify.get('/organizations', { preHandler: [requireAuth] }, async (request, reply) => {
    const organizations = await orgService.listUserOrganizations({
      pool: ensurePool(pool),
      userId: request.user.id
    });
    return sendSuccess(reply, request, { organizations });
  });

  fastify.post(
    '/organizations',
    { preHandler: [requireAuth, validateRequest({ body: createOrganizationSchema })] },
    async (request, reply) => {
      const result = await orgService.provisionOrganization({
        pool: ensurePool(pool),
        config,
        userId: request.user.id,
        sessionId: request.session.id,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });

      return sendCreated(reply, request, result);
    }
  );

  // Tenant-scoped active organization endpoints
  fastify.get(
    '/organizations/current',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const overview = await orgService.getCurrentOrganizationOverview({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, overview);
    }
  );

  fastify.patch(
    '/organizations/current/settings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_SETTINGS_MANAGE),
        validateRequest({ body: updateOrganizationSettingsSchema })
      ]
    },
    async (request, reply) => {
      const updated = await orgService.updateSettings({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        ifMatchHeader: request.headers['if-match'],
        patch: request.body,
        context: requestMeta(request),
        tenantCache
      });
      reply.header('ETag', updated.etag);
      return sendSuccess(reply, request, updated.settings);
    }
  );

  fastify.get(
    '/organizations/current/members',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_MEMBERS_VIEW)
      ]
    },
    async (request, reply) => {
      const members = await orgService.listMembers({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { members });
    }
  );

  fastify.post(
    '/organizations/current/members',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_MEMBERS_MANAGE),
        validateRequest({ body: upsertMembershipSchema })
      ]
    },
    async (request, reply) => {
      const membership = await orgService.upsertMember({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { membership });
    }
  );

  fastify.get(
    '/organizations/current/companies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_COMPANIES_VIEW)
      ]
    },
    async (request, reply) => {
      const companies = await orgService.listCompanies({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { companies });
    }
  );

  fastify.get(
    '/organizations/current/companies/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema }),
        requirePermission(PERMISSIONS.ORGANIZATION_COMPANIES_VIEW, {
          scopeResolver: (req) => ({ companyId: req.params.id })
        })
      ]
    },
    async (request, reply) => {
      const company = await orgService.getCompanyById({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        companyId: request.params.id
      });
      return sendSuccess(reply, request, { company });
    }
  );

  fastify.post(
    '/organizations/current/companies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_COMPANIES_MANAGE),
        validateRequest({ body: createCompanySchema })
      ]
    },
    async (request, reply) => {
      const company = await orgService.createCompany({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { company });
    }
  );

  fastify.get(
    '/organizations/current/branches',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_BRANCHES_VIEW)
      ]
    },
    async (request, reply) => {
      const branches = await orgService.listBranches({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { branches });
    }
  );

  fastify.get(
    '/organizations/current/branches/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema }),
        requirePermission(PERMISSIONS.ORGANIZATION_BRANCHES_VIEW, {
          scopeResolver: (req) => ({ branchId: req.params.id })
        })
      ]
    },
    async (request, reply) => {
      const branch = await orgService.getBranchById({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        branchId: request.params.id
      });
      return sendSuccess(reply, request, { branch });
    }
  );

  fastify.post(
    '/organizations/current/branches',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ body: createBranchSchema }),
        requirePermission(PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE, {
          scopeResolver: (req) => ({ companyId: req.body.companyId })
        })
      ]
    },
    async (request, reply) => {
      const branch = await orgService.createBranch({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { branch });
    }
  );

  fastify.get(
    '/organizations/current/departments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_DEPARTMENTS_VIEW)
      ]
    },
    async (request, reply) => {
      const departments = await orgService.listDepartments({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { departments });
    }
  );

  fastify.post(
    '/organizations/current/departments',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_DEPARTMENTS_MANAGE),
        validateRequest({ body: createDepartmentSchema })
      ]
    },
    async (request, reply) => {
      const department = await orgService.createDepartment({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { department });
    }
  );

  fastify.get(
    '/organizations/current/locations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW)
      ]
    },
    async (request, reply) => {
      const locations = await orgService.listLocations({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { locations });
    }
  );

  fastify.post(
    '/organizations/current/locations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_LOCATIONS_MANAGE),
        validateRequest({ body: createLocationSchema })
      ]
    },
    async (request, reply) => {
      const location = await orgService.createLocation({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { location });
    }
  );

  fastify.get(
    '/organizations/current/fiscal-years',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_FISCAL_VIEW)
      ]
    },
    async (request, reply) => {
      const fiscalYears = await orgService.listFiscalYears({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { fiscalYears });
    }
  );

  fastify.post(
    '/organizations/current/fiscal-years',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_FISCAL_MANAGE),
        validateRequest({ body: createFiscalYearSchema })
      ]
    },
    async (request, reply) => {
      const fiscalYear = await orgService.createFiscalYear({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { fiscalYear });
    }
  );

  fastify.get(
    '/organizations/current/search',
    { preHandler: [requireAuth, requireTenant, validateRequest({ query: orgSearchQuerySchema })] },
    async (request, reply) => {
      const results = await orgService.searchHierarchy({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        queryTerm: request.query.q
      });
      return sendSuccess(reply, request, { results });
    }
  );

  fastify.get(
    '/organizations/current/export',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.ORGANIZATION_HIERARCHY_EXPORT),
        validateRequest({ query: orgExportQuerySchema })
      ]
    },
    async (request, reply) => {
      const exported = await orgService.exportHierarchy({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        format: request.query.format,
        context: requestMeta(request)
      });

      if (exported.format === 'csv') {
        reply.header('Content-Type', exported.contentType);
        reply.header('Content-Disposition', `attachment; filename="${exported.filename}"`);
        return reply.code(200).send(exported.body);
      }

      return sendSuccess(reply, request, exported.snapshot);
    }
  );
}

module.exports = { registerOrganizationRoutes };
