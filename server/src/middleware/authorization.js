'use strict';

const { assertAuthorized, assertMakerChecker } = require('../authorization');
const { ForbiddenError, ServiceUnavailableError } = require('../utils/errors');

/**
 * Resolves and enforces server-side RBAC/ABAC/SoD authorization on Fastify routes.
 * Fails closed (default-deny) when authentication, tenantContext, or grants are absent.
 *
 * @param {{ pool?: import('pg').Pool | null, tenantCache?: object | null }} deps
 * @param {string} permissionCode
 * @param {{
 *   scopeResolver?: (request: import('fastify').FastifyRequest) => object | Promise<object>,
 *   recordResolver?: (request: import('fastify').FastifyRequest) => object | Promise<object>,
 *   enforceSodConflictCheck?: boolean
 * }} [options]
 */
function authorize(deps, permissionCode, options = {}) {
  const { pool, tenantCache = null } = deps || {};

  return async function authorizationPreHandler(request) {
    const activePool = pool ?? request.serverDbPool;
    if (!activePool) {
      throw new ServiceUnavailableError('Database pool is not configured for authorization.');
    }
    if (!request.user || !request.tenantContext) {
      throw new ForbiddenError('Verified authentication and organization context are required.');
    }

    const baseScope = {
      companyId: request.tenantContext.companyId || undefined,
      branchId: request.tenantContext.branchId || undefined
    };

    const dynamicScope =
      typeof options.scopeResolver === 'function' ? await options.scopeResolver(request) : {};
    const recordContext =
      typeof options.recordResolver === 'function' ? await options.recordResolver(request) : {};

    const decision = await assertAuthorized({
      pool: activePool,
      tenantContext: request.tenantContext,
      permissionCode,
      scope: { ...baseScope, ...(dynamicScope || {}) },
      recordContext: {
        ...(recordContext || {}),
        enforceSodConflictCheck: Boolean(
          options.enforceSodConflictCheck ||
          (recordContext && recordContext.enforceSodConflictCheck)
        )
      },
      tenantCache: tenantCache ?? request.tenantCache ?? null
    });

    request.authorizationDecision = decision;
  };
}

/**
 * Convenience factory binding `pool` and `tenantCache` for a route plugin.
 */
function createAuthorizationGuard({ pool, tenantCache = null }) {
  return function requirePermission(permissionCode, options = {}) {
    return authorize({ pool, tenantCache }, permissionCode, options);
  };
}

module.exports = {
  authorize,
  createAuthorizationGuard,
  assertMakerChecker
};
