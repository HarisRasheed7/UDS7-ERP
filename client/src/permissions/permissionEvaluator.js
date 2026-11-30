import shared from '@platform/shared';

const { PERMISSION_CODE_RE } = shared;

/**
 * Validates canonical `<module>.<resource>.<action>` permission syntax.
 * @param {string} permissionCode
 * @returns {boolean}
 */
export function isValidPermissionCode(permissionCode) {
  return typeof permissionCode === 'string' && PERMISSION_CODE_RE.test(permissionCode.trim());
}

/**
 * Normalizes server `/api/v1/authorization/me` response into an immutable lookup snapshot.
 * Explicitly respects server-computed effective `permissions` (with DENY already stripped)
 * and keeps `deniedPermissions` intact so UX guards fail closed.
 *
 * @param {object | null | undefined} payload
 * @returns {{
 *   userId: string | null,
 *   organizationId: string | null,
 *   permissionVersion: number,
 *   effectiveSet: Set<string>,
 *   deniedSet: Set<string>,
 *   grantsByPermission: Record<string, Array<object>>,
 *   roles: Array<object>,
 *   sodConflicts: Array<object>
 * }}
 */
export function normalizeAuthorizationSnapshot(payload) {
  const safe = payload && typeof payload === 'object' ? payload : {};
  const deniedList = Array.isArray(safe.deniedPermissions) ? safe.deniedPermissions : [];
  const deniedSet = new Set(deniedList);

  const allowList = Array.isArray(safe.permissions) ? safe.permissions : [];
  const effectiveSet = new Set(allowList.filter((code) => !deniedSet.has(code)));

  return Object.freeze({
    userId: safe.userId || null,
    organizationId: safe.organizationId || null,
    permissionVersion: Number(safe.permissionVersion || 1),
    effectiveSet,
    deniedSet,
    grantsByPermission:
      safe.grantsByPermission && typeof safe.grantsByPermission === 'object'
        ? safe.grantsByPermission
        : {},
    roles: Array.isArray(safe.roles) ? safe.roles : [],
    sodConflicts: Array.isArray(safe.sodConflicts) ? safe.sodConflicts : []
  });
}

/**
 * Evaluates whether the snapshot grants a single permission within optional ABAC scope context.
 * Defaults to fail-closed (false) when uninitialized or denied.
 * Note: Client-side evaluation is strictly for UI responsiveness; backend enforces authority.
 *
 * @param {ReturnType<typeof normalizeAuthorizationSnapshot> | null | undefined} snapshot
 * @param {string} permissionCode
 * @param {{ companyId?: string, branchId?: string, departmentId?: string, warehouseId?: string, locationId?: string }} [requestedScope]
 * @returns {boolean}
 */
export function hasClientPermission(snapshot, permissionCode, requestedScope) {
  if (!snapshot || !permissionCode || !isValidPermissionCode(permissionCode)) {
    return false;
  }
  if (snapshot.deniedSet && snapshot.deniedSet.has(permissionCode)) {
    return false;
  }
  if (!snapshot.effectiveSet || !snapshot.effectiveSet.has(permissionCode)) {
    return false;
  }

  if (!requestedScope || typeof requestedScope !== 'object') {
    return true;
  }

  const scopeKeys = ['companyId', 'branchId', 'departmentId', 'warehouseId', 'locationId'];
  const hasExplicitScope = scopeKeys.some((key) => Boolean(requestedScope[key]));
  if (!hasExplicitScope) {
    return true;
  }

  const grants = snapshot.grantsByPermission && snapshot.grantsByPermission[permissionCode];
  if (!Array.isArray(grants) || grants.length === 0) {
    return false;
  }

  return grants.some((grant) => {
    if (grant.scopeType === 'ORGANIZATION') {
      return true;
    }
    if (grant.scopeType === 'COMPANY') {
      return Boolean(requestedScope.companyId && grant.scopeId === requestedScope.companyId);
    }
    if (grant.scopeType === 'BRANCH') {
      return Boolean(requestedScope.branchId && grant.scopeId === requestedScope.branchId);
    }
    if (grant.scopeType === 'DEPARTMENT') {
      return Boolean(requestedScope.departmentId && grant.scopeId === requestedScope.departmentId);
    }
    if (grant.scopeType === 'WAREHOUSE') {
      return Boolean(requestedScope.warehouseId && grant.scopeId === requestedScope.warehouseId);
    }
    if (grant.scopeType === 'LOCATION') {
      return Boolean(requestedScope.locationId && grant.scopeId === requestedScope.locationId);
    }
    return false;
  });
}

/**
 * Evaluates permission arrays cleanly with `mode: 'any' | 'all'`.
 * An empty permissions array means no specific permission barrier beyond authentication.
 */
export function hasClientPermissions(
  snapshot,
  permissions = [],
  { mode = 'any', scope = undefined } = {}
) {
  if (!Array.isArray(permissions) || permissions.length === 0) {
    return true;
  }
  if (mode === 'all') {
    return permissions.every((code) => hasClientPermission(snapshot, code, scope));
  }
  return permissions.some((code) => hasClientPermission(snapshot, code, scope));
}
