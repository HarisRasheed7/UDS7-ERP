'use strict';

const { ERROR_CODES, PERMISSION_SCOPES, PERMISSION_EFFECTS } = require('@platform/shared');

/**
 * Checks whether a user_role_assignment is active and within its optional temporal window.
 * @param {object} assignment
 * @param {number} [nowMs]
 * @returns {boolean}
 */
function isAssignmentTemporallyActive(assignment, nowMs = Date.now()) {
  if (!assignment || assignment.status !== 'ACTIVE') {
    return false;
  }
  if (assignment.effective_from && new Date(assignment.effective_from).getTime() > nowMs) {
    return false;
  }
  if (assignment.effective_until && new Date(assignment.effective_until).getTime() <= nowMs) {
    return false;
  }
  return true;
}

/**
 * Resolves effective ALLOW / DENY permission maps per role including deterministic
 * parent-role inheritance while breaking potential cycles safely.
 *
 * Explicit DENY on either child or parent role always overrides inherited ALLOW.
 *
 * @param {Array<object>} roles
 * @param {Array<{ role_id: string, permission_code: string, effect: string }>} rolePermissions
 * @returns {Map<string, { allows: Set<string>, denies: Set<string> }>}
 */
function buildRolePermissionIndex(roles, rolePermissions) {
  const roleMap = new Map((roles || []).map((r) => [r.id, r]));
  const directByRole = new Map();

  for (const rp of rolePermissions || []) {
    if (!directByRole.has(rp.role_id)) {
      directByRole.set(rp.role_id, { allows: new Set(), denies: new Set() });
    }
    const bucket = directByRole.get(rp.role_id);
    if (rp.effect === PERMISSION_EFFECTS.DENY) {
      bucket.denies.add(rp.permission_code);
    } else {
      bucket.allows.add(rp.permission_code);
    }
  }

  const resolved = new Map();

  function resolveSingle(roleId, visited = new Set()) {
    if (resolved.has(roleId)) {
      return resolved.get(roleId);
    }
    if (visited.has(roleId)) {
      return { allows: new Set(), denies: new Set() };
    }
    visited.add(roleId);

    const role = roleMap.get(roleId);
    if (!role || role.status !== 'ACTIVE') {
      return { allows: new Set(), denies: new Set() };
    }

    const allows = new Set();
    const denies = new Set();

    if (role.parent_role_id && roleMap.has(role.parent_role_id)) {
      const parent = resolveSingle(role.parent_role_id, visited);
      for (const code of parent.allows) allows.add(code);
      for (const code of parent.denies) denies.add(code);
    }

    const direct = directByRole.get(roleId);
    if (direct) {
      for (const code of direct.allows) allows.add(code);
      for (const code of direct.denies) denies.add(code);
    }

    for (const deniedCode of denies) {
      allows.delete(deniedCode);
    }

    const result = { allows, denies };
    resolved.set(roleId, result);
    return result;
  }

  for (const role of roles || []) {
    resolveSingle(role.id);
  }

  return resolved;
}

/**
 * Checks whether a single scoped role assignment covers the requested resource scope.
 * Empty requestedScope evaluates assignment eligibility for scoped collection queries.
 *
 * @param {object} assignment
 * @param {object | undefined} requestedScope
 * @param {string | null | undefined} actorUserId
 * @returns {boolean}
 */
function doesScopeMatch(assignment, requestedScope, actorUserId) {
  const scopeType = assignment.scope_type;
  const scopeId = assignment.scope_id;
  const req = requestedScope || {};

  const hasExplicitConstraint = Boolean(
    req.companyId ||
    req.branchId ||
    req.departmentId ||
    req.warehouseId ||
    req.locationId ||
    req.ownerUserId
  );

  if (scopeType === PERMISSION_SCOPES.ORGANIZATION) {
    return true;
  }

  if (!hasExplicitConstraint) {
    return !req.requireOrganizationScope;
  }

  switch (scopeType) {
    case PERMISSION_SCOPES.COMPANY:
      return Boolean(req.companyId && scopeId && req.companyId === scopeId);
    case PERMISSION_SCOPES.BRANCH:
      return Boolean(req.branchId && scopeId && req.branchId === scopeId);
    case PERMISSION_SCOPES.DEPARTMENT:
      return Boolean(req.departmentId && scopeId && req.departmentId === scopeId);
    case PERMISSION_SCOPES.WAREHOUSE:
      return Boolean(req.warehouseId && scopeId && req.warehouseId === scopeId);
    case PERMISSION_SCOPES.LOCATION:
      return Boolean(req.locationId && scopeId && req.locationId === scopeId);
    case PERMISSION_SCOPES.OWNED:
      return Boolean(actorUserId && req.ownerUserId && req.ownerUserId === actorUserId);
    default:
      return false;
  }
}

/**
 * Evaluates Segregation-of-Duties (SoD) role/permission conflicts against effective permissions.
 *
 * @param {Set<string>} effectiveAllowCodes
 * @param {Array<object>} sodPolicies
 * @returns {Array<{ policyCode: string, name: string, permissionA: string, permissionB: string, enforcementMode: string }>}
 */
function detectSodConflicts(effectiveAllowCodes, sodPolicies = []) {
  const conflicts = [];
  for (const policy of sodPolicies) {
    if (policy.status !== 'ACTIVE') continue;
    if (
      effectiveAllowCodes.has(policy.permission_a) &&
      effectiveAllowCodes.has(policy.permission_b)
    ) {
      conflicts.push({
        policyCode: policy.code,
        name: policy.name,
        permissionA: policy.permission_a,
        permissionB: policy.permission_b,
        enforcementMode: policy.enforcement_mode
      });
    }
  }
  return conflicts;
}

/**
 * Enforces Maker-Checker SoD rule (`actor !== maker/creator`).
 * @param {{ actorUserId?: string | null, createdByUserId?: string | null }} input
 * @returns {{ allowed: boolean, reason: string, code?: string }}
 */
function evaluateMakerChecker({ actorUserId, createdByUserId }) {
  if (createdByUserId && actorUserId && String(createdByUserId) === String(actorUserId)) {
    return {
      allowed: false,
      reason: 'SOD_MAKER_CHECKER_VIOLATION',
      code: ERROR_CODES.SOD_VIOLATION
    };
  }
  return { allowed: true, reason: 'MAKER_CHECKER_PASSED' };
}

/**
 * Computes full effective permission map, scope index, explicit denies, and SoD warnings
 * for a user within an organization.
 */
function computeEffectiveAuthorization({
  roles = [],
  rolePermissions = [],
  assignments = [],
  sodPolicies = [],
  nowMs = Date.now()
}) {
  const roleIndex = buildRolePermissionIndex(roles, rolePermissions);
  const activeAssignments = assignments.filter((a) => isAssignmentTemporallyActive(a, nowMs));
  const roleMetaMap = new Map(roles.map((r) => [r.id, r]));

  const allowedByPermission = new Map();
  const deniedPermissions = new Set();

  for (const assignment of activeAssignments) {
    const role = roleMetaMap.get(assignment.role_id);
    const grants = roleIndex.get(assignment.role_id);
    if (!role || role.status !== 'ACTIVE' || !grants) continue;

    for (const deniedCode of grants.denies) {
      deniedPermissions.add(deniedCode);
    }

    for (const allowedCode of grants.allows) {
      if (!allowedByPermission.has(allowedCode)) {
        allowedByPermission.set(allowedCode, []);
      }
      allowedByPermission.get(allowedCode).push({
        assignmentId: assignment.id,
        roleId: role.id,
        roleCode: role.code,
        roleName: role.name,
        scopeType: assignment.scope_type,
        scopeId: assignment.scope_id || null
      });
    }
  }

  // Explicit DENY strictly removes permission from effective allows
  for (const deniedCode of deniedPermissions) {
    allowedByPermission.delete(deniedCode);
  }

  const effectiveCodes = Array.from(allowedByPermission.keys()).sort();
  const effectiveSet = new Set(effectiveCodes);
  const sodConflicts = detectSodConflicts(effectiveSet, sodPolicies);

  return {
    effectiveCodes,
    effectiveSet,
    deniedCodes: Array.from(deniedPermissions).sort(),
    grantsByPermission: Object.fromEntries(allowedByPermission.entries()),
    activeAssignments: activeAssignments.map((a) => {
      const r = roleMetaMap.get(a.role_id);
      return {
        id: a.id,
        roleId: a.role_id,
        roleCode: r ? r.code : null,
        roleName: r ? r.name : null,
        scopeType: a.scope_type,
        scopeId: a.scope_id || null,
        effectiveFrom: a.effective_from || null,
        effectiveUntil: a.effective_until || null
      };
    }),
    sodConflicts
  };
}

/**
 * Evaluates a specific authorization decision against computed user roles, ABAC scope,
 * explicit DENY precedence, maker-checker rules, and SoD policies.
 * Fails closed (default-deny) on missing/unknown permissions or mismatched scopes.
 */
function evaluatePermissionDecision({
  permissionCode,
  roles = [],
  rolePermissions = [],
  assignments = [],
  sodPolicies = [],
  actorUserId = null,
  requestedScope = {},
  recordContext = {},
  nowMs = Date.now()
}) {
  if (!permissionCode || typeof permissionCode !== 'string') {
    return { allowed: false, permissionCode: null, reason: 'DEFAULT_DENY_MISSING_PERMISSION' };
  }

  const roleIndex = buildRolePermissionIndex(roles, rolePermissions);
  const activeAssignments = assignments.filter((a) => isAssignmentTemporallyActive(a, nowMs));
  const roleMetaMap = new Map(roles.map((r) => [r.id, r]));

  let matchingAllowGrant = null;
  const effectiveSet = new Set();

  for (const assignment of activeAssignments) {
    const role = roleMetaMap.get(assignment.role_id);
    const grants = roleIndex.get(assignment.role_id);
    if (!role || role.status !== 'ACTIVE' || !grants) continue;

    for (const c of grants.allows) effectiveSet.add(c);

    const scopeMatches = doesScopeMatch(assignment, requestedScope, actorUserId);

    // 1. Explicit DENY within matching or org-wide scope blocks immediately
    if (
      grants.denies.has(permissionCode) &&
      (assignment.scope_type === 'ORGANIZATION' || scopeMatches)
    ) {
      return {
        allowed: false,
        permissionCode,
        reason: 'EXPLICIT_DENY',
        code: ERROR_CODES.FORBIDDEN
      };
    }

    // 2. Collect first matching ALLOW grant
    if (!matchingAllowGrant && grants.allows.has(permissionCode) && scopeMatches) {
      matchingAllowGrant = {
        roleId: role.id,
        roleCode: role.code,
        scopeType: assignment.scope_type,
        scopeId: assignment.scope_id || null
      };
    }
  }

  if (!matchingAllowGrant) {
    const hadPermissionElsewhere = activeAssignments.some((a) => {
      const g = roleIndex.get(a.role_id);
      return g && g.allows.has(permissionCode);
    });

    return {
      allowed: false,
      permissionCode,
      reason: hadPermissionElsewhere ? 'SCOPE_MISMATCH' : 'DEFAULT_DENY_INSUFFICIENT_PERMISSION',
      code: ERROR_CODES.FORBIDDEN
    };
  }

  // 3. Enforce Maker-Checker Segregation of Duties when creator context is supplied
  if (recordContext && recordContext.createdByUserId) {
    const mc = evaluateMakerChecker({
      actorUserId,
      createdByUserId: recordContext.createdByUserId
    });
    if (!mc.allowed) {
      return {
        allowed: false,
        permissionCode,
        reason: mc.reason,
        code: ERROR_CODES.SOD_VIOLATION
      };
    }
  }

  // 4. Optional SoD conflict enforcement if caller holds conflicting toxic permission combination
  if (recordContext && recordContext.enforceSodConflictCheck) {
    const activeConflicts = detectSodConflicts(effectiveSet, sodPolicies).filter(
      (c) =>
        c.enforcementMode === 'BLOCK' &&
        (c.permissionA === permissionCode || c.permissionB === permissionCode)
    );
    if (activeConflicts.length > 0) {
      return {
        allowed: false,
        permissionCode,
        reason: 'SOD_POLICY_CONFLICT',
        code: ERROR_CODES.SOD_VIOLATION,
        conflicts: activeConflicts
      };
    }
  }

  return {
    allowed: true,
    permissionCode,
    reason: 'ROLE_PERMISSION',
    grant: matchingAllowGrant
  };
}

module.exports = {
  isAssignmentTemporallyActive,
  buildRolePermissionIndex,
  doesScopeMatch,
  detectSodConflicts,
  evaluateMakerChecker,
  computeEffectiveAuthorization,
  evaluatePermissionDecision
};
