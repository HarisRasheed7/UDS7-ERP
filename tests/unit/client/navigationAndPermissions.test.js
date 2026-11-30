'use strict';

describe('Phase 10 Client Permissions, Navigation Filtering & Breadcrumbs', () => {
  let evaluator;
  let navFilter;
  let breadcrumbs;
  let routesConfig;

  beforeAll(async () => {
    evaluator = await import('../../../client/src/permissions/permissionEvaluator.js');
    navFilter = await import('../../../client/src/navigation/navigationFilter.js');
    breadcrumbs = await import('../../../client/src/navigation/breadcrumbs.js');
    routesConfig = await import('../../../client/src/config/routes.config.js');
  });

  it('normalizes effective permissions and enforces explicit DENY over ALLOW fail-closed', () => {
    const snapshot = evaluator.normalizeAuthorizationSnapshot({
      userId: '11111111-1111-4111-8111-111111111111',
      organizationId: '22222222-2222-4222-8222-222222222222',
      permissionVersion: 3,
      permissions: ['organization.settings.view', 'finance.journal.approve'],
      deniedPermissions: ['finance.journal.approve'],
      grantsByPermission: {
        'organization.settings.view': [{ scopeType: 'ORGANIZATION', scopeId: null }],
        'finance.journal.approve': [
          { scopeType: 'COMPANY', scopeId: '33333333-3333-4333-8333-333333333333' }
        ]
      }
    });

    expect(evaluator.hasClientPermission(snapshot, 'organization.settings.view')).toBe(true);
    expect(evaluator.hasClientPermission(snapshot, 'finance.journal.approve')).toBe(false);
    expect(evaluator.hasClientPermission(snapshot, 'invalid-format')).toBe(false);
    expect(evaluator.hasClientPermission(null, 'organization.settings.view')).toBe(false);
  });

  it('evaluates ABAC scope grants and any/all combinations accurately', () => {
    const compA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const compB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const snapshot = evaluator.normalizeAuthorizationSnapshot({
      permissions: ['organization.companies.view', 'organization.branches.view'],
      grantsByPermission: {
        'organization.companies.view': [{ scopeType: 'COMPANY', scopeId: compA }],
        'organization.branches.view': [{ scopeType: 'ORGANIZATION', scopeId: null }]
      }
    });

    expect(
      evaluator.hasClientPermission(snapshot, 'organization.companies.view', { companyId: compA })
    ).toBe(true);
    expect(
      evaluator.hasClientPermission(snapshot, 'organization.companies.view', { companyId: compB })
    ).toBe(false);
    expect(
      evaluator.hasClientPermission(snapshot, 'organization.branches.view', { companyId: compB })
    ).toBe(true);

    expect(
      evaluator.hasClientPermissions(
        snapshot,
        ['finance.journal.post', 'organization.branches.view'],
        { mode: 'any' }
      )
    ).toBe(true);
    expect(
      evaluator.hasClientPermissions(
        snapshot,
        ['finance.journal.post', 'organization.branches.view'],
        { mode: 'all' }
      )
    ).toBe(false);
  });

  it('filters navigation sections cleanly by active organization and RBAC grants', () => {
    const viewerSnapshot = evaluator.normalizeAuthorizationSnapshot({
      permissions: ['organization.companies.view', 'inventory.stock.view']
    });

    const sectionsWithoutOrg = navFilter.filterNavigationSections({
      permissionSnapshot: viewerSnapshot,
      hasActiveOrganization: false
    });
    const hrefsWithoutOrg = sectionsWithoutOrg.flatMap((s) => s.items.map((i) => i.href));
    expect(hrefsWithoutOrg).toEqual(['/settings/security']);

    const sectionsWithOrg = navFilter.filterNavigationSections({
      permissionSnapshot: viewerSnapshot,
      hasActiveOrganization: true
    });
    const hrefsWithOrg = sectionsWithOrg.flatMap((s) => s.items.map((i) => i.href));
    expect(hrefsWithOrg).toContain('/');
    expect(hrefsWithOrg).toContain('/organization');
    expect(hrefsWithOrg).toContain('/modules/inventory');
    expect(hrefsWithOrg).not.toContain('/modules/finance');
    expect(hrefsWithOrg).not.toContain('/access-control');

    const commands = navFilter.flattenNavigationCommands(sectionsWithOrg);
    expect(commands.some((cmd) => cmd.href === '/organization/new')).toBe(true);
  });

  it('builds hierarchical breadcrumbs and classifies public auth routes', () => {
    expect(routesConfig.isPublicAuthRoute('/login')).toBe(true);
    expect(routesConfig.isPublicAuthRoute('/reset-password')).toBe(true);
    expect(routesConfig.isPublicAuthRoute('/organization')).toBe(false);
    expect(routesConfig.findRouteMeta('/organization/companies/123')?.title).toBe('Company Detail');

    const rootCrumbs = breadcrumbs.buildBreadcrumbs('/', { organizationName: 'Acme Corp' });
    expect(rootCrumbs).toEqual([{ label: 'Acme Corp', href: '/', isCurrent: true }]);

    const deepCrumbs = breadcrumbs.buildBreadcrumbs(
      '/organization/companies/11111111-1111-4111-8111-111111111111',
      { organizationName: 'Acme Corp', entityLabel: 'Acme North Ltd' }
    );
    expect(deepCrumbs).toHaveLength(4);
    expect(deepCrumbs[1]).toEqual({
      label: 'Organization Hierarchy',
      href: '/organization',
      isCurrent: false
    });
    expect(deepCrumbs[3]).toEqual({
      label: 'Acme North Ltd',
      href: '/organization/companies/11111111-1111-4111-8111-111111111111',
      isCurrent: true
    });
  });
});
