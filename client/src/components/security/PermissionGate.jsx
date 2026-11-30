'use client';

import { usePermissions } from '../../hooks/usePermissions';

/**
 * UI-level permission helper rendering children strictly when the active user holds
 * the required canonical permission(s) within optional ABAC scope.
 * Never replaces backend authorization; backend enforces identical/stricter guards.
 */
export function PermissionGate({
  permission = null,
  anyPermissions = null,
  allPermissions = null,
  scope = undefined,
  fallback = null,
  children
}) {
  const { can, canAny, canAll } = usePermissions();

  let allowed = true;
  if (permission) {
    allowed = can(permission, scope);
  } else if (Array.isArray(anyPermissions) && anyPermissions.length > 0) {
    allowed = canAny(anyPermissions, scope);
  } else if (Array.isArray(allPermissions) && allPermissions.length > 0) {
    allowed = canAll(allPermissions, scope);
  }

  if (!allowed) {
    return fallback;
  }

  return children;
}
