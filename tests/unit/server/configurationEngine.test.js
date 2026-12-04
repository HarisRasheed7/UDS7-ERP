'use strict';

describe('Phase 15 Configuration Precedence, Security Invariants, Module DAG, Flags & Numbering', () => {
  let engine;

  beforeAll(async () => {
    engine = await import('../../../server/src/modules/configuration/domain/engine.js');
  });

  it('resolves scoped precedence strictly (USER -> ROLE -> BRANCH -> COMPANY -> ORGANIZATION -> PLATFORM)', () => {
    const def = {
      config_key: 'ui.default_table_page_size',
      category: 'GENERAL',
      label: 'Default Table Page Size',
      value_type: 'INTEGER',
      default_value: 25,
      allowed_scopes: ['ORGANIZATION', 'COMPANY', 'BRANCH', 'ROLE', 'USER'],
      validation_rules: { min: 10, max: 100 },
      is_security_critical: false,
      is_lockable: false
    };

    const companyA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const branch1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const role1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const user1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    const entries = [
      {
        id: 'e1',
        config_key: def.config_key,
        scope_type: 'ORGANIZATION',
        scope_id: null,
        value_json: 30,
        version: 1
      },
      {
        id: 'e2',
        config_key: def.config_key,
        scope_type: 'COMPANY',
        scope_id: companyA,
        value_json: 40,
        version: 1
      },
      {
        id: 'e3',
        config_key: def.config_key,
        scope_type: 'BRANCH',
        scope_id: branch1,
        value_json: 50,
        version: 1
      },
      {
        id: 'e4',
        config_key: def.config_key,
        scope_type: 'ROLE',
        scope_id: role1,
        value_json: 60,
        version: 1
      },
      {
        id: 'e5',
        config_key: def.config_key,
        scope_type: 'USER',
        scope_id: user1,
        value_json: 75,
        version: 2
      }
    ];

    expect(
      engine.resolveScopedConfiguration({ definition: def, entries: [], context: {} })
        .effectiveValue
    ).toBe(25);
    expect(
      engine.resolveScopedConfiguration({ definition: def, entries, context: {} }).effectiveValue
    ).toBe(30);
    expect(
      engine.resolveScopedConfiguration({
        definition: def,
        entries,
        context: { companyId: companyA }
      }).effectiveValue
    ).toBe(40);
    expect(
      engine.resolveScopedConfiguration({
        definition: def,
        entries,
        context: { companyId: companyA, branchId: branch1 }
      }).effectiveValue
    ).toBe(50);
    expect(
      engine.resolveScopedConfiguration({
        definition: def,
        entries,
        context: { companyId: companyA, branchId: branch1, roleIds: [role1] }
      }).effectiveValue
    ).toBe(60);

    const userResolved = engine.resolveScopedConfiguration({
      definition: def,
      entries,
      context: { companyId: companyA, branchId: branch1, roleIds: [role1], userId: user1 }
    });
    expect(userResolved.effectiveValue).toBe(75);
    expect(userResolved.resolvedFromScope).toBe('USER');
    expect(userResolved.inheritanceChain).toHaveLength(6);
  });

  it('rejects weakening security invariants, disallowed scopes, and out-of-range configuration values', () => {
    const secDef = {
      config_key: 'security.rbac.fail_closed',
      value_type: 'BOOLEAN',
      default_value: true,
      allowed_scopes: ['ORGANIZATION'],
      validation_rules: { immutableTrue: true },
      is_security_critical: true
    };

    expect(() =>
      engine.validateConfigAssignment({
        definition: secDef,
        scopeType: 'ORGANIZATION',
        value: false
      })
    ).toThrow(/Security-critical invariant/i);

    expect(() =>
      engine.validateConfigAssignment({ definition: secDef, scopeType: 'USER', value: true })
    ).toThrow(/does not support scope/i);

    const intDef = {
      config_key: 'ui.default_table_page_size',
      value_type: 'INTEGER',
      allowed_scopes: ['ORGANIZATION'],
      validation_rules: { min: 10, max: 100 },
      is_security_critical: false
    };
    expect(() =>
      engine.validateConfigAssignment({ definition: intDef, scopeType: 'ORGANIZATION', value: 5 })
    ).toThrow(/>= 10/);
    expect(
      engine.validateConfigAssignment({ definition: intDef, scopeType: 'ORGANIZATION', value: 50 })
    ).toBe(50);
  });

  it('enforces module dependency DAG on activation/deactivation and rejects disabling core modules', () => {
    const definitions = [
      { module_key: 'CORE_PLATFORM', dependencies: [], is_core: true, default_enabled: true },
      {
        module_key: 'MASTER_DATA',
        dependencies: ['CORE_PLATFORM'],
        is_core: false,
        default_enabled: false
      },
      {
        module_key: 'INVENTORY',
        dependencies: ['MASTER_DATA'],
        is_core: false,
        default_enabled: false
      },
      {
        module_key: 'SALES',
        dependencies: ['MASTER_DATA'],
        is_core: false,
        default_enabled: false
      },
      {
        module_key: 'POS',
        dependencies: ['SALES', 'INVENTORY', 'MASTER_DATA'],
        is_core: false,
        default_enabled: false
      }
    ];

    expect(() =>
      engine.validateModuleStateTransition({
        moduleKey: 'CORE_PLATFORM',
        targetEnabled: false,
        definitions
      })
    ).toThrow(/cannot be disabled/i);

    expect(() =>
      engine.validateModuleStateTransition({
        moduleKey: 'POS',
        targetEnabled: true,
        definitions,
        cascadePrerequisites: false
      })
    ).toThrow(/required dependencies/i);

    const cascadePlan = engine.validateModuleStateTransition({
      moduleKey: 'POS',
      targetEnabled: true,
      definitions,
      cascadePrerequisites: true
    });
    expect(cascadePlan.modulesToActivate).toEqual(['MASTER_DATA', 'SALES', 'INVENTORY', 'POS']);

    expect(() =>
      engine.validateModuleStateTransition({
        moduleKey: 'INVENTORY',
        targetEnabled: false,
        definitions,
        orgModuleRows: [
          { module_key: 'MASTER_DATA', status: 'ENABLED' },
          { module_key: 'SALES', status: 'ENABLED' },
          { module_key: 'INVENTORY', status: 'ENABLED' },
          { module_key: 'POS', status: 'ENABLED' }
        ]
      })
    ).toThrow(/POS/);
  });

  it('evaluates scoped feature flag overrides and formats numbering sequences cleanly', () => {
    const company1 = '11111111-1111-4111-8111-111111111111';
    const flag = {
      id: 'f1',
      organization_id: 'org1',
      flag_key: 'pos.offline_cart',
      is_enabled: false,
      rollout_percent: 100
    };
    const overrides = [
      { scope_type: 'COMPANY', scope_id: company1, is_enabled: true, rollout_percent: 100 }
    ];

    expect(engine.evaluateFeatureFlagState({ flagRow: flag, overrides, context: {} }).enabled).toBe(
      false
    );
    const compEval = engine.evaluateFeatureFlagState({
      flagRow: flag,
      overrides,
      context: { companyId: company1 }
    });
    expect(compEval.enabled).toBe(true);
    expect(compEval.resolvedFromScope).toBe('COMPANY');

    expect(
      engine.formatSequenceNumber({
        prefix: 'INV-',
        suffix: '/HQ',
        includeFiscalYear: true,
        fiscalYear: 2026,
        paddingLength: 6,
        sequenceNumber: 42
      })
    ).toBe('INV-2026-000042/HQ');
    expect(engine.computePeriodKey('NONE', new Date('2026-12-04T00:00:00Z'))).toBe('ALL');
    expect(engine.computePeriodKey('MONTHLY', new Date('2026-12-04T00:00:00Z'))).toBe('2026-12');
  });
});
