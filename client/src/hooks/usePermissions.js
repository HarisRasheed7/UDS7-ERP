'use client';

import { useContext } from 'react';
import { OrganizationContext } from '../contexts/OrganizationContext';

export function usePermissions() {
  const ctx = useContext(OrganizationContext);
  if (!ctx) {
    throw new Error('usePermissions must be used within OrganizationProvider.');
  }

  return {
    snapshot: ctx.permissionSnapshot,
    roles: ctx.permissionSnapshot?.roles || [],
    sodConflicts: ctx.permissionSnapshot?.sodConflicts || [],
    effectivePermissions: ctx.permissionSnapshot
      ? Array.from(ctx.permissionSnapshot.effectiveSet)
      : [],
    deniedPermissions: ctx.permissionSnapshot ? Array.from(ctx.permissionSnapshot.deniedSet) : [],
    can: ctx.can,
    canAny: ctx.canAny,
    canAll: ctx.canAll
  };
}
