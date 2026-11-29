'use strict';

const {
  PERMISSIONS,
  createRoleSchema,
  updateRolePermissionsSchema,
  assignUserRoleSchema,
  permissionCheckSchema,
  userRoleParamsSchema,
  userRoleAssignmentParamsSchema,
  uuidParamSchema
} = require('@platform/shared');
const authz = require('../../authorization');
const { ServiceUnavailableError } = require('../../utils/errors');
const { sendSuccess, sendCreated } = require('../responses/envelope');
const {
  authenticateRequest,
  resolveTenantContext,
  createAuthorizationGuard,
  validateRequest
} = require('../../middleware');

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool) {
  if (!pool) {
    throw new ServiceUnavailableError('Database pool is not configured for authorization.');
  }
  return pool;
}

/**
 * Registers Phase 09 RBAC/ABAC/SoD administration and effective-permission preview APIs under /api/v1.
 */
async function registerAuthorizationRoutes(fastify, options) {
  const { config, pool, tenantCache } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // Catalog of all canonical dot-notation platform permissions
  fastify.get(
    '/authorization/permissions',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const permissions = await authz.listPermissionsCatalog({ pool: ensurePool(pool) });
      return sendSuccess(reply, request, { permissions });
    }
  );

  // Current user's computed effective permissions, roles, scopes & SoD warnings in active organization
  fastify.get(
    '/authorization/me',
    { preHandler: [requireAuth, requireTenant] },
    async (request, reply) => {
      const effective = await authz.getEffectivePermissions({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        targetUserId: request.user.id,
        tenantCache
      });
      return sendSuccess(reply, request, effective);
    }
  );

  // Server-authoritative permission + ABAC scope + SoD diagnostic check endpoint
  fastify.post(
    '/authorization/check',
    { preHandler: [requireAuth, requireTenant, validateRequest({ body: permissionCheckSchema })] },
    async (request, reply) => {
      const decision = await authz.evaluateAuthorization({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        permissionCode: request.body.permissionCode,
        scope: request.body.scope || {},
        recordContext: request.body.recordContext || {},
        tenantCache
      });
      return sendSuccess(reply, request, decision);
    }
  );

  fastify.get(
    '/authorization/sod-policies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_VIEW)
      ]
    },
    async (request, reply) => {
      const policies = await authz.listSodPolicies({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { policies });
    }
  );

  // Organization role administration endpoints
  fastify.get(
    '/roles',
    { preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.USERS_ROLES_VIEW)] },
    async (request, reply) => {
      const roles = await authz.listRoles({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, { roles });
    }
  );

  fastify.post(
    '/roles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_MANAGE),
        validateRequest({ body: createRoleSchema })
      ]
    },
    async (request, reply) => {
      const role = await authz.createCustomRole({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { role });
    }
  );

  fastify.put(
    '/roles/:id/permissions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateRolePermissionsSchema })
      ]
    },
    async (request, reply) => {
      const updated = await authz.updateRolePermissions({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        roleId: request.params.id,
        grants: request.body.grants,
        context: requestMeta(request),
        tenantCache
      });
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/roles/:id/disable',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const role = await authz.disableRole({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        roleId: request.params.id,
        context: requestMeta(request),
        tenantCache
      });
      return sendSuccess(reply, request, { role });
    }
  );

  // User role assignments & effective-permission preview
  fastify.get(
    '/users/:userId/roles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: userRoleParamsSchema }),
        async (request) => {
          if (request.params.userId !== request.user.id) {
            await requirePermission(PERMISSIONS.USERS_ROLES_VIEW)(request);
          }
        }
      ]
    },
    async (request, reply) => {
      const assignments = await authz.listUserRoles({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        targetUserId: request.params.userId
      });
      return sendSuccess(reply, request, { assignments });
    }
  );

  fastify.get(
    '/users/:userId/effective-permissions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: userRoleParamsSchema })
      ]
    },
    async (request, reply) => {
      const preview = await authz.getEffectivePermissions({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        targetUserId: request.params.userId,
        tenantCache
      });
      return sendSuccess(reply, request, preview);
    }
  );

  fastify.post(
    '/users/:userId/roles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_ASSIGN),
        validateRequest({ params: userRoleParamsSchema, body: assignUserRoleSchema })
      ]
    },
    async (request, reply) => {
      const assignment = await authz.assignRoleToUser({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        targetUserId: request.params.userId,
        input: request.body,
        context: requestMeta(request),
        tenantCache
      });
      return sendCreated(reply, request, { assignment });
    }
  );

  fastify.delete(
    '/users/:userId/roles/:assignmentId',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.USERS_ROLES_ASSIGN),
        validateRequest({ params: userRoleAssignmentParamsSchema })
      ]
    },
    async (request, reply) => {
      const revoked = await authz.revokeRoleFromUser({
        pool: ensurePool(pool),
        tenantContext: request.tenantContext,
        targetUserId: request.params.userId,
        assignmentId: request.params.assignmentId,
        context: requestMeta(request),
        tenantCache
      });
      return sendSuccess(reply, request, { revoked: true, assignment: revoked });
    }
  );
}

module.exports = { registerAuthorizationRoutes };
