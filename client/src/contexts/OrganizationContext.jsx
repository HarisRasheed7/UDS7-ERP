'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  normalizeAuthorizationSnapshot,
  hasClientPermission,
  hasClientPermissions
} from '../permissions/permissionEvaluator';
import { ApiClientError, authorizationService, organizationService } from '../services';
import { AuthContext } from './AuthContext';
import { OfflineContext } from './OfflineContext';

export const OrganizationContext = createContext(null);

export function OrganizationProvider({ children }) {
  const auth = useContext(AuthContext);
  const offline = useContext(OfflineContext);
  const reportNetworkFailure = offline?.reportNetworkFailure;
  const reportNetworkRecovered = offline?.reportNetworkRecovered;

  const [state, setState] = useState({
    status: 'idle',
    organizations: [],
    activeOrganization: null,
    settings: null,
    settingsEtag: null,
    activeScope: { companyId: null, branchId: null },
    companies: [],
    branches: [],
    departments: [],
    locations: [],
    fiscalYears: [],
    permissionSnapshot: null,
    error: null
  });

  const loadWorkspaceForOrg = useCallback(
    async ({ organizationId, companyId = null, branchId = null, orgsList = null }) => {
      const tenantHeader = { organizationId, companyId, branchId };
      const [overview, effective] = await Promise.all([
        organizationService.getCurrentOrganizationOverview(tenantHeader),
        authorizationService.getMyEffectivePermissions({ organizationId })
      ]);

      reportNetworkRecovered?.();

      const snapshot = normalizeAuthorizationSnapshot(effective);
      setState((prev) => ({
        status: 'ready',
        organizations: orgsList || prev.organizations,
        activeOrganization: overview.organization || null,
        settings: overview.settings || null,
        settingsEtag: overview.etag || null,
        activeScope: overview.activeScope || { companyId, branchId },
        companies: overview.companies || [],
        branches: overview.branches || [],
        departments: overview.departments || [],
        locations: overview.locations || [],
        fiscalYears: overview.fiscalYears || [],
        permissionSnapshot: snapshot,
        error: null
      }));
    },
    [reportNetworkRecovered]
  );

  const bootstrapOrganizationContext = useCallback(async () => {
    if (!auth) return;

    if (auth.status === 'loading') {
      setState((prev) => ({ ...prev, status: 'loading', error: null }));
      return;
    }

    if (auth.status !== 'authenticated') {
      setState({
        status: 'idle',
        organizations: [],
        activeOrganization: null,
        settings: null,
        settingsEtag: null,
        activeScope: { companyId: null, branchId: null },
        companies: [],
        branches: [],
        departments: [],
        locations: [],
        fiscalYears: [],
        permissionSnapshot: null,
        error: null
      });
      return;
    }

    setState((prev) => ({ ...prev, status: 'loading', error: null }));
    try {
      const organizations = await organizationService.listUserOrganizations();
      let activeOrgId = auth.session?.activeOrganizationId || null;

      if (!activeOrgId && organizations.length > 0) {
        const preferred = organizations.find((o) => o.membership?.isDefault) || organizations[0];
        const switched = await organizationService.switchActiveOrganization({
          organizationId: preferred.id
        });
        activeOrgId = switched.activeOrganization?.id || preferred.id;
      }

      if (!activeOrgId) {
        setState({
          status: 'no-organization',
          organizations,
          activeOrganization: null,
          settings: null,
          settingsEtag: null,
          activeScope: { companyId: null, branchId: null },
          companies: [],
          branches: [],
          departments: [],
          locations: [],
          fiscalYears: [],
          permissionSnapshot: null,
          error: null
        });
        return;
      }

      await loadWorkspaceForOrg({ organizationId: activeOrgId, orgsList: organizations });
    } catch (err) {
      if (err instanceof ApiClientError && err.isNetworkError) {
        reportNetworkFailure?.(err.message);
      }

      setState((prev) => ({
        ...prev,
        status: err instanceof ApiClientError && err.isForbidden ? 'forbidden' : 'error',
        error: err
      }));
    }
  }, [auth, loadWorkspaceForOrg, reportNetworkFailure]);

  useEffect(() => {
    bootstrapOrganizationContext();
  }, [bootstrapOrganizationContext]);

  const switchOrganization = useCallback(
    async ({ organizationId, companyId = null, branchId = null }) => {
      setState((prev) => ({ ...prev, status: 'loading', error: null }));
      try {
        const switched = await organizationService.switchActiveOrganization({
          organizationId,
          companyId,
          branchId
        });
        const orgs = await organizationService.listUserOrganizations();
        const targetOrgId = switched.activeOrganization?.id || organizationId;
        await loadWorkspaceForOrg({
          organizationId: targetOrgId,
          companyId: switched.activeScope?.companyId || companyId,
          branchId: switched.activeScope?.branchId || branchId,
          orgsList: orgs
        });
        await auth?.refreshAuth?.();
        return switched;
      } catch (err) {
        if (err instanceof ApiClientError && err.isNetworkError) {
          reportNetworkFailure?.(err.message);
        }
        setState((prev) => ({
          ...prev,
          status: err instanceof ApiClientError && err.isForbidden ? 'forbidden' : 'error',
          error: err
        }));
        throw err;
      }
    },
    [auth, loadWorkspaceForOrg, reportNetworkFailure]
  );

  const selectHierarchyScope = useCallback(
    async ({ companyId = null, branchId = null }) => {
      if (!state.activeOrganization?.id) return;
      await loadWorkspaceForOrg({
        organizationId: state.activeOrganization.id,
        companyId,
        branchId
      });
    },
    [state.activeOrganization?.id, loadWorkspaceForOrg]
  );

  const provisionAndSelectOrganization = useCallback(
    async (payload) => {
      const created = await organizationService.provisionOrganization(payload);
      await switchOrganization({ organizationId: created.organization.id });
      return created;
    },
    [switchOrganization]
  );

  const refreshOrganization = useCallback(async () => {
    await bootstrapOrganizationContext();
  }, [bootstrapOrganizationContext]);

  const can = useCallback(
    (permissionCode, scope) => hasClientPermission(state.permissionSnapshot, permissionCode, scope),
    [state.permissionSnapshot]
  );

  const canAny = useCallback(
    (permissionCodes, scope) =>
      hasClientPermissions(state.permissionSnapshot, permissionCodes, { mode: 'any', scope }),
    [state.permissionSnapshot]
  );

  const canAll = useCallback(
    (permissionCodes, scope) =>
      hasClientPermissions(state.permissionSnapshot, permissionCodes, { mode: 'all', scope }),
    [state.permissionSnapshot]
  );

  const value = useMemo(
    () => ({
      ...state,
      hasActiveOrganization: Boolean(state.activeOrganization?.id),
      switchOrganization,
      selectHierarchyScope,
      provisionAndSelectOrganization,
      refreshOrganization,
      can,
      canAny,
      canAll
    }),
    [
      state,
      switchOrganization,
      selectHierarchyScope,
      provisionAndSelectOrganization,
      refreshOrganization,
      can,
      canAny,
      canAll
    ]
  );

  return <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>;
}
