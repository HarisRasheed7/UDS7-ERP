'use strict';

const crypto = require('crypto');
const {
  ERROR_CODES,
  PERMISSION_SCOPES,
  PERMISSION_EFFECTS,
  PERMISSIONS,
  createRoleSchema,
  assignUserRoleSchema
} = require('../../../shared');
const {
  isAssignmentTemporallyActive,
  buildRolePermissionIndex,
  doesScopeMatch,
  evaluateMakerChecker,
  computeEffectiveAuthorization,
  evaluatePermissionDecision
} = require('../../../server/src/authorization');

describe('Phase 09 RBAC, ABAC Scope, Inheritance & SoD Pure Evaluator', () => {
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();
  const companyA = crypto.randomUUID();
  const companyB = crypto.randomUUID();
  const branchA = crypto.randomUUID();
  const branchB = crypto.randomUUID();

  const roles = [
    { id: 'r-viewer', code: 'VIEWER', name: 'Viewer', status: 'ACTIVE', parent_role_id: null },
    {
      id: 'r-child',
      code: 'BRANCH_LEAD',
      name: 'Branch Lead',
      status: 'ACTIVE',
      parent_role_id: 'r-viewer'
    },
    { id: 'r-deny', code: 'NO_STOCK', name: 'No Stock', status: 'ACTIVE', parent_role_id: null },
    {
      id: 'r-disabled',
      code: 'DISABLED_ROLE',
      name: 'Disabled',
      status: 'DISABLED',
      parent_role_id: null
    }
  ];

  const rolePermissions = [
    {
      role_id: 'r-viewer',
      permission_code: PERMISSIONS.INVENTORY_STOCK_VIEW,
      effect: PERMISSION_EFFECTS.ALLOW
    },
    {
      role_id: 'r-child',
      permission_code: PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE,
      effect: PERMISSION_EFFECTS.ALLOW
    },
    {
      role_id: 'r-deny',
      permission_code: PERMISSIONS.INVENTORY_STOCK_VIEW,
      effect: PERMISSION_EFFECTS.DENY
    },
    {
      role_id: 'r-disabled',
      permission_code: PERMISSIONS.FINANCE_JOURNAL_POST,
      effect: PERMISSION_EFFECTS.ALLOW
    }
  ];

  it('enforces default-deny on missing permissions and disabled roles', () => {
    const decision = evaluatePermissionDecision({
      permissionCode: PERMISSIONS.FINANCE_JOURNAL_POST,
      roles,
      rolePermissions,
      assignments: [
        {
          id: 'a-1',
          role_id: 'r-disabled',
          scope_type: PERMISSION_SCOPES.ORGANIZATION,
          status: 'ACTIVE'
        }
      ],
      actorUserId: userA
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('DEFAULT_DENY_INSUFFICIENT_PERMISSION');

    const empty = evaluatePermissionDecision({
      permissionCode: '',
      roles,
      rolePermissions,
      assignments: []
    });
    expect(empty.allowed).toBe(false);
  });

  it('resolves inheritance deterministically and safely breaks circular role hierarchies', () => {
    const idx = buildRolePermissionIndex(roles, rolePermissions);
    expect(idx.get('r-child').allows.has(PERMISSIONS.INVENTORY_STOCK_VIEW)).toBe(true);
    expect(idx.get('r-child').allows.has(PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE)).toBe(true);

    const cyclicRoles = [
      { id: 'c-1', status: 'ACTIVE', parent_role_id: 'c-2' },
      { id: 'c-2', status: 'ACTIVE', parent_role_id: 'c-1' }
    ];
    const cyclicPerms = [
      {
        role_id: 'c-1',
        permission_code: PERMISSIONS.AUDIT_LOGS_VIEW,
        effect: PERMISSION_EFFECTS.ALLOW
      }
    ];
    const cyclicIdx = buildRolePermissionIndex(cyclicRoles, cyclicPerms);
    expect(cyclicIdx.get('c-1').allows.has(PERMISSIONS.AUDIT_LOGS_VIEW)).toBe(true);
  });

  it('ensures explicit DENY always overrides inherited or parallel-role ALLOW', () => {
    const assignments = [
      {
        id: 'a-1',
        role_id: 'r-child',
        scope_type: PERMISSION_SCOPES.ORGANIZATION,
        status: 'ACTIVE'
      },
      { id: 'a-2', role_id: 'r-deny', scope_type: PERMISSION_SCOPES.ORGANIZATION, status: 'ACTIVE' }
    ];

    const effective = computeEffectiveAuthorization({ roles, rolePermissions, assignments });
    expect(effective.effectiveCodes).toContain(PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE);
    expect(effective.effectiveCodes).not.toContain(PERMISSIONS.INVENTORY_STOCK_VIEW);
    expect(effective.deniedCodes).toContain(PERMISSIONS.INVENTORY_STOCK_VIEW);

    const decision = evaluatePermissionDecision({
      permissionCode: PERMISSIONS.INVENTORY_STOCK_VIEW,
      roles,
      rolePermissions,
      assignments,
      actorUserId: userA
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('EXPLICIT_DENY');
  });

  it('enforces ABAC scopes (COMPANY, BRANCH, OWNED) and temporal expiration windows', () => {
    const companyScoped = {
      scope_type: PERMISSION_SCOPES.COMPANY,
      scope_id: companyA,
      status: 'ACTIVE'
    };
    expect(doesScopeMatch(companyScoped, { companyId: companyA }, userA)).toBe(true);
    expect(doesScopeMatch(companyScoped, { companyId: companyB }, userA)).toBe(false);

    const branchScoped = {
      scope_type: PERMISSION_SCOPES.BRANCH,
      scope_id: branchA,
      status: 'ACTIVE'
    };
    expect(doesScopeMatch(branchScoped, { branchId: branchA }, userA)).toBe(true);
    expect(doesScopeMatch(branchScoped, { branchId: branchB }, userA)).toBe(false);

    const ownedScoped = { scope_type: PERMISSION_SCOPES.OWNED, scope_id: null, status: 'ACTIVE' };
    expect(doesScopeMatch(ownedScoped, { ownerUserId: userA }, userA)).toBe(true);
    expect(doesScopeMatch(ownedScoped, { ownerUserId: userB }, userA)).toBe(false);

    const nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
    expect(
      isAssignmentTemporallyActive(
        { status: 'ACTIVE', effective_from: '2026-11-30T00:00:00Z' },
        nowMs
      )
    ).toBe(false);
    expect(
      isAssignmentTemporallyActive(
        { status: 'ACTIVE', effective_until: '2026-11-28T00:00:00Z' },
        nowMs
      )
    ).toBe(false);
    expect(
      isAssignmentTemporallyActive(
        {
          status: 'ACTIVE',
          effective_from: '2026-11-28T00:00:00Z',
          effective_until: '2026-12-05T00:00:00Z'
        },
        nowMs
      )
    ).toBe(true);
  });

  it('enforces maker-checker SoD self-approval prevention and validates RBAC schemas', () => {
    expect(evaluateMakerChecker({ actorUserId: userA, createdByUserId: userA })).toEqual({
      allowed: false,
      reason: 'SOD_MAKER_CHECKER_VIOLATION',
      code: ERROR_CODES.SOD_VIOLATION
    });
    expect(evaluateMakerChecker({ actorUserId: userB, createdByUserId: userA }).allowed).toBe(true);

    const mcDecision = evaluatePermissionDecision({
      permissionCode: PERMISSIONS.FINANCE_JOURNAL_APPROVE,
      roles: [{ id: 'r-fin', status: 'ACTIVE' }],
      rolePermissions: [
        { role_id: 'r-fin', permission_code: PERMISSIONS.FINANCE_JOURNAL_APPROVE, effect: 'ALLOW' }
      ],
      assignments: [{ id: 'a-f', role_id: 'r-fin', scope_type: 'ORGANIZATION', status: 'ACTIVE' }],
      actorUserId: userA,
      recordContext: { createdByUserId: userA }
    });
    expect(mcDecision.allowed).toBe(false);
    expect(mcDecision.code).toBe(ERROR_CODES.SOD_VIOLATION);

    expect(() =>
      createRoleSchema.parse({
        code: 'INVALID-CODE',
        name: 'Bad',
        grants: [{ code: 'not_dot_notation' }]
      })
    ).toThrow();

    expect(() =>
      assignUserRoleSchema.parse({ roleId: crypto.randomUUID(), scopeType: 'BRANCH' })
    ).toThrow();
    expect(() =>
      assignUserRoleSchema.parse({
        roleId: crypto.randomUUID(),
        scopeType: 'ORGANIZATION',
        scopeId: companyA
      })
    ).toThrow();
  });
});
