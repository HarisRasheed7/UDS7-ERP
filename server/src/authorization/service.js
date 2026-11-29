'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  PERMISSION_EFFECTS,
  PERMISSION_SCOPES,
  PERMISSIONS
} = require('@platform/shared');
const { withTenantTransaction } = require('../database');
const { TenantOutboxRunner } = require('../tenancy');
const {
  AppError,
  ConflictError,
  NotFoundError,
  BusinessRuleError,
  ValidationError
} = require('../utils/errors');
const {
  computeEffectiveAuthorization,
  evaluatePermissionDecision,
  evaluateMakerChecker
} = require('./evaluator');
const repo = require('./repository');

const SCOPE_TABLE_MAP = Object.freeze({
  [PERMISSION_SCOPES.COMPANY]: 'companies',
  [PERMISSION_SCOPES.BRANCH]: 'branches',
  [PERMISSION_SCOPES.DEPARTMENT]: 'departments',
  [PERMISSION_SCOPES.LOCATION]: 'locations'
});

/**
 * Loads user's current authorization bundle inside an RLS transaction, keyed cleanly by
 * `org:<orgId>:perm:user:<userId>:v<permission_version>` so revocations apply instantaneously.
 */
async function loadCachedAuthorizationBundle({ pool, tenantContext, targetUserId, tenantCache }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const member = await repo.getMemberPermissionVersion(
      client,
      tenantContext.organizationId,
      targetUserId
    );
    if (!member || member.status !== 'ACTIVE') {
      return null;
    }

    const version = member.permission_version || 1;
    const cacheSegments = ['perm', 'user', targetUserId, `v${version}`];

    if (tenantCache) {
      const cached = tenantCache.get(tenantContext, cacheSegments);
      if (cached) return cached;
    }

    const bundle = await repo.loadUserAuthorizationBundle(
      client,
      tenantContext.organizationId,
      targetUserId
    );
    const result = { ...bundle, permissionVersion: version, isOwner: member.is_owner };

    if (tenantCache) {
      tenantCache.set(tenantContext, cacheSegments, result, 120000);
    }

    return result;
  });
}

async function listPermissionsCatalog({ pool }) {
  return repo.listAllPlatformPermissions(pool);
}

/**
 * Computes effective permissions, active roles, ABAC scopes, and SoD warnings for a member.
 */
async function getEffectivePermissions({ pool, tenantContext, targetUserId, tenantCache = null }) {
  const userId = targetUserId || tenantContext.userId;

  if (userId !== tenantContext.userId) {
    await assertAuthorized({
      pool,
      tenantContext,
      permissionCode: PERMISSIONS.USERS_PERMISSIONS_PREVIEW,
      tenantCache
    });
  }

  const bundle = await loadCachedAuthorizationBundle({
    pool,
    tenantContext,
    targetUserId: userId,
    tenantCache
  });
  if (!bundle) {
    throw new NotFoundError('Active organization membership not found for user.');
  }

  const computed = computeEffectiveAuthorization(bundle);
  return {
    userId,
    organizationId: tenantContext.organizationId,
    permissionVersion: bundle.permissionVersion,
    permissions: computed.effectiveCodes,
    deniedPermissions: computed.deniedCodes,
    grantsByPermission: computed.grantsByPermission,
    roles: computed.activeAssignments,
    sodConflicts: computed.sodConflicts
  };
}

/**
 * Evaluates a single permission decision for the authenticated tenantContext without throwing.
 */
async function evaluateAuthorization({
  pool,
  tenantContext,
  permissionCode,
  scope = {},
  recordContext = {},
  tenantCache = null
}) {
  const bundle = await loadCachedAuthorizationBundle({
    pool,
    tenantContext,
    targetUserId: tenantContext.userId,
    tenantCache
  });
  if (!bundle) {
    return {
      allowed: false,
      permissionCode,
      reason: 'INACTIVE_MEMBERSHIP',
      code: ERROR_CODES.FORBIDDEN
    };
  }

  return evaluatePermissionDecision({
    permissionCode,
    roles: bundle.roles,
    rolePermissions: bundle.rolePermissions,
    assignments: bundle.assignments,
    sodPolicies: bundle.sodPolicies,
    actorUserId: tenantContext.userId,
    requestedScope: scope,
    recordContext
  });
}

/**
 * Enforces server-side default-deny authorization; throws 403 FORBIDDEN or 403 SOD_VIOLATION.
 */
async function assertAuthorized({
  pool,
  tenantContext,
  permissionCode,
  scope = {},
  recordContext = {},
  tenantCache = null
}) {
  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode,
    scope,
    recordContext,
    tenantCache
  });

  if (!decision.allowed) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: decision.code || ERROR_CODES.FORBIDDEN,
      message:
        decision.code === ERROR_CODES.SOD_VIOLATION
          ? 'Operation blocked by Segregation-of-Duties / maker-checker policy.'
          : `You do not have permission "${permissionCode}" in this scope.`,
      details: [{ permissionCode, reason: decision.reason }]
    });
  }

  return decision;
}

/**
 * Standalone Maker-Checker SoD guard for domain/application actions.
 */
function assertMakerChecker({ actorUserId, createdByUserId }) {
  const mc = evaluateMakerChecker({ actorUserId, createdByUserId });
  if (!mc.allowed) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message: 'Maker cannot approve or finalize their own record (Segregation of Duties).'
    });
  }
}

async function listRoles({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const roles = await repo.listOrganizationRoles(client, tenantContext.organizationId);
    const grants = await repo.listRolePermissionsForRoles(client, tenantContext.organizationId);
    const grantMap = new Map();
    for (const g of grants) {
      if (!grantMap.has(g.role_id)) grantMap.set(g.role_id, []);
      grantMap.get(g.role_id).push({
        code: g.code,
        effect: g.effect,
        isSensitive: g.is_sensitive
      });
    }
    return roles.map((r) => ({ ...r, permissions: grantMap.get(r.id) || [] }));
  });
}

/**
 * Ensures non-OWNER administrators cannot escalate privileges by granting permissions
 * they do not personally possess (`PRIVILEGE_ESCALATION_DENIED`).
 */
function assertNoPrivilegeEscalation(callerEffective, requestedCodes) {
  if (callerEffective.isOwner) {
    return;
  }
  const missing = requestedCodes.filter((code) => !callerEffective.effectiveSet.has(code));
  if (missing.length > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.PRIVILEGE_ESCALATION_DENIED,
      message: 'Cannot grant or assign permissions you do not hold.',
      details: missing.map((code) => ({
        field: 'permissions',
        code,
        message: 'Privilege escalation blocked.'
      }))
    });
  }
}

async function createCustomRole({ pool, tenantContext, input, context = {}, tenantCache = null }) {
  const callerAuth = await loadCachedAuthorizationBundle({
    pool,
    tenantContext,
    targetUserId: tenantContext.userId,
    tenantCache
  });
  const callerComputed = computeEffectiveAuthorization(callerAuth);
  const allowCodes = input.grants
    .filter((g) => g.effect === PERMISSION_EFFECTS.ALLOW)
    .map((g) => g.code);
  assertNoPrivilegeEscalation({ ...callerComputed, isOwner: callerAuth.isOwner }, allowCodes);

  const created = await withTenantTransaction(pool, tenantContext, async (client) => {
    const dup = await repo.findRoleByCode(client, tenantContext.organizationId, input.code);
    if (dup) {
      throw new ConflictError(
        'A role with this code already exists in the organization.',
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    }

    if (input.parentRoleId) {
      const parent = await repo.findRoleById(
        client,
        tenantContext.organizationId,
        input.parentRoleId
      );
      if (!parent) {
        throw new BusinessRuleError('Parent role does not exist in active organization.');
      }
    }

    const role = await repo.insertCustomRole(client, {
      organizationId: tenantContext.organizationId,
      ...input
    });

    let grants = [];
    try {
      grants = await repo.replaceRolePermissions(
        client,
        tenantContext.organizationId,
        role.id,
        input.grants
      );
    } catch (err) {
      if (err.unknownPermissionCode) {
        throw new ValidationError(`Unknown permission "${err.unknownPermissionCode}".`);
      }
      throw err;
    }

    await repo.recordAuthorizationAudit(client, tenantContext, {
      action: 'ROLE_CREATED',
      entityType: 'role',
      entityId: role.id,
      newState: { code: role.code, name: role.name, grants },
      ipAddress: context.ip
    });

    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'role.created',
      aggregateType: 'role',
      aggregateId: role.id,
      payload: { roleCode: role.code }
    });

    return { ...role, permissions: grants };
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return created;
}

async function updateRolePermissions({
  pool,
  tenantContext,
  roleId,
  grants,
  context = {},
  tenantCache = null
}) {
  const callerAuth = await loadCachedAuthorizationBundle({
    pool,
    tenantContext,
    targetUserId: tenantContext.userId,
    tenantCache
  });
  const callerComputed = computeEffectiveAuthorization(callerAuth);
  const allowCodes = grants.filter((g) => g.effect === PERMISSION_EFFECTS.ALLOW).map((g) => g.code);
  assertNoPrivilegeEscalation({ ...callerComputed, isOwner: callerAuth.isOwner }, allowCodes);

  const updated = await withTenantTransaction(pool, tenantContext, async (client) => {
    const role = await repo.findRoleById(client, tenantContext.organizationId, roleId);
    if (!role) {
      throw new NotFoundError('Role not found in active organization.');
    }

    if (role.code === 'OWNER') {
      const hasRoleAssign = grants.some(
        (g) => g.code === PERMISSIONS.USERS_ROLES_ASSIGN && g.effect === PERMISSION_EFFECTS.ALLOW
      );
      if (!hasRoleAssign) {
        throw new BusinessRuleError('OWNER system role must retain users.roles.assign permission.');
      }
    }

    const previousGrants = (
      await repo.listRolePermissionsForRoles(client, tenantContext.organizationId)
    )
      .filter((g) => g.role_id === roleId)
      .map((g) => ({ code: g.code, effect: g.effect }));

    let savedGrants = [];
    try {
      savedGrants = await repo.replaceRolePermissions(
        client,
        tenantContext.organizationId,
        roleId,
        grants
      );
    } catch (err) {
      if (err.unknownPermissionCode) {
        throw new ValidationError(`Unknown permission "${err.unknownPermissionCode}".`);
      }
      throw err;
    }

    await repo.bumpOrgPermissionVersions(client, tenantContext.organizationId);
    await repo.recordAuthorizationAudit(client, tenantContext, {
      action: 'ROLE_PERMISSIONS_UPDATED',
      entityType: 'role',
      entityId: roleId,
      previousState: { grants: previousGrants },
      newState: { grants: savedGrants },
      ipAddress: context.ip
    });
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'role.updated',
      aggregateType: 'role',
      aggregateId: roleId,
      payload: { roleCode: role.code }
    });

    return { role, permissions: savedGrants };
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return updated;
}

async function disableRole({ pool, tenantContext, roleId, context = {}, tenantCache = null }) {
  const result = await withTenantTransaction(pool, tenantContext, async (client) => {
    const role = await repo.findRoleById(client, tenantContext.organizationId, roleId);
    if (!role) {
      throw new NotFoundError('Role not found in active organization.');
    }
    if (role.code === 'OWNER') {
      throw new BusinessRuleError('System OWNER role cannot be disabled.');
    }

    const disabled = await repo.disableRole(client, tenantContext.organizationId, roleId);
    await repo.revokeAllAssignmentsForRole(
      client,
      tenantContext.organizationId,
      roleId,
      tenantContext.userId
    );
    await repo.bumpOrgPermissionVersions(client, tenantContext.organizationId);
    await repo.recordAuthorizationAudit(client, tenantContext, {
      action: 'ROLE_DISABLED',
      entityType: 'role',
      entityId: roleId,
      previousState: { status: role.status },
      newState: { status: disabled.status },
      ipAddress: context.ip
    });
    return disabled;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return result;
}

async function listUserRoles({ pool, tenantContext, targetUserId }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listUserRoleAssignments(client, tenantContext.organizationId, targetUserId)
  );
}

async function assignRoleToUser({
  pool,
  tenantContext,
  targetUserId,
  input,
  context = {},
  tenantCache = null
}) {
  const callerAuth = await loadCachedAuthorizationBundle({
    pool,
    tenantContext,
    targetUserId: tenantContext.userId,
    tenantCache
  });
  const callerComputed = computeEffectiveAuthorization(callerAuth);

  const assignment = await withTenantTransaction(pool, tenantContext, async (client) => {
    const member = await repo.getMemberPermissionVersion(
      client,
      tenantContext.organizationId,
      targetUserId
    );
    if (!member) {
      throw new NotFoundError('Target user is not a member of active organization.');
    }

    const role = await repo.findRoleById(client, tenantContext.organizationId, input.roleId);
    if (!role || role.status !== 'ACTIVE') {
      throw new NotFoundError('Target role not found or disabled in active organization.');
    }

    // Privilege escalation prevention: caller cannot assign a role containing permissions they lack
    const roleGrants = (
      await repo.listRolePermissionsForRoles(client, tenantContext.organizationId)
    )
      .filter((g) => g.role_id === role.id && g.effect === PERMISSION_EFFECTS.ALLOW)
      .map((g) => g.code);
    assertNoPrivilegeEscalation({ ...callerComputed, isOwner: callerAuth.isOwner }, roleGrants);

    // Validate entity scope containment within active organization
    if (SCOPE_TABLE_MAP[input.scopeType] && input.scopeId) {
      const tbl = SCOPE_TABLE_MAP[input.scopeType];
      const scopeRes = await client.query(
        `SELECT id FROM ${tbl} WHERE organization_id = $1 AND id = $2 LIMIT 1`,
        [tenantContext.organizationId, input.scopeId]
      );
      if (scopeRes.rowCount === 0) {
        throw new BusinessRuleError(
          `Target ${input.scopeType} does not belong to active organization.`
        );
      }
    }

    const created = await repo.insertUserRoleAssignment(client, {
      organizationId: tenantContext.organizationId,
      userId: targetUserId,
      roleId: role.id,
      scopeType: input.scopeType,
      scopeId: input.scopeId,
      effectiveFrom: input.effectiveFrom,
      effectiveUntil: input.effectiveUntil,
      assignedBy: tenantContext.userId
    });

    await repo.bumpMemberPermissionVersion(client, tenantContext.organizationId, targetUserId);
    await repo.recordAuthorizationAudit(client, tenantContext, {
      action: 'USER_ROLE_ASSIGNED',
      entityType: 'user_role_assignment',
      entityId: created.id,
      newState: {
        targetUserId,
        roleCode: role.code,
        scopeType: created.scope_type,
        scopeId: created.scope_id
      },
      ipAddress: context.ip
    });
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'user.role.assigned',
      aggregateType: 'user_role_assignment',
      aggregateId: created.id,
      payload: { targetUserId, roleCode: role.code }
    });

    return { ...created, roleCode: role.code, roleName: role.name };
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return assignment;
}

async function revokeRoleFromUser({
  pool,
  tenantContext,
  targetUserId,
  assignmentId,
  context = {},
  tenantCache = null
}) {
  const revoked = await withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.revokeUserRoleAssignment(
      client,
      tenantContext.organizationId,
      targetUserId,
      assignmentId,
      tenantContext.userId
    );
    if (!row) {
      throw new NotFoundError('Active role assignment not found.');
    }

    await repo.bumpMemberPermissionVersion(client, tenantContext.organizationId, targetUserId);
    await repo.recordAuthorizationAudit(client, tenantContext, {
      action: 'USER_ROLE_REVOKED',
      entityType: 'user_role_assignment',
      entityId: assignmentId,
      previousState: { status: 'ACTIVE', roleId: row.role_id },
      newState: { status: 'REVOKED' },
      ipAddress: context.ip
    });
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: 'user.role.revoked',
      aggregateType: 'user_role_assignment',
      aggregateId: assignmentId,
      payload: { targetUserId, roleId: row.role_id }
    });

    return row;
  });

  if (tenantCache) tenantCache.invalidateOrganization(tenantContext.organizationId);
  return revoked;
}

async function listSodPolicies({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listSodPolicies(client, tenantContext.organizationId)
  );
}

module.exports = {
  seedOrganizationAuthorization: repo.seedOrganizationAuthorization,
  listPermissionsCatalog,
  getEffectivePermissions,
  evaluateAuthorization,
  assertAuthorized,
  assertMakerChecker,
  listRoles,
  createCustomRole,
  updateRolePermissions,
  disableRole,
  listUserRoles,
  assignRoleToUser,
  revokeRoleFromUser,
  listSodPolicies
};
