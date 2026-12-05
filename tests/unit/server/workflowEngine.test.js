'use strict';

describe('Phase 17 Workflow Condition Sandbox, Quorum, Maker-Checker, Multi-Currency & Action Gate', () => {
  let conditionEngine;
  let engine;

  beforeAll(async () => {
    conditionEngine =
      await import('../../../server/src/modules/workflow/domain/conditionEngine.js');
    engine = await import('../../../server/src/modules/workflow/domain/engine.js');
  });

  it('evaluates declarative compound conditions safely and rejects prototype or script injection', () => {
    const cond = {
      combinator: 'AND',
      rules: [
        { field: 'normalizedAmount', operator: '>', value: 50000 },
        { field: 'customFields.risk_tier', operator: 'IN', value: ['HIGH', 'CRITICAL'] },
        {
          combinator: 'NOT',
          rules: [{ field: 'departmentCode', operator: 'STARTS_WITH', value: 'EXEMPT' }]
        }
      ]
    };

    expect(
      conditionEngine.evaluateConditionTree(cond, {
        normalizedAmount: 75000,
        customFields: { risk_tier: 'HIGH' },
        departmentCode: 'FIN_OPS'
      })
    ).toBe(true);

    expect(
      conditionEngine.evaluateConditionTree(cond, {
        normalizedAmount: 75000,
        customFields: { risk_tier: 'HIGH' },
        departmentCode: 'EXEMPT_RND'
      })
    ).toBe(false);

    expect(
      conditionEngine.evaluateConditionTree(
        { field: 'amount', operator: 'BETWEEN', value: 100, valueTo: 500 },
        { amount: 250 }
      )
    ).toBe(true);

    for (const unsafe of [
      { field: '__proto__.polluted', operator: '=', value: 'x' },
      { field: 'constructor.name', operator: '=', value: 'Object' },
      { field: 'title', operator: '=', value: '<script>alert(1)</script>' },
      { field: 'note', operator: '=', value: 'eval("process.exit(1)")' }
    ]) {
      expect(() => conditionEngine.validateConditionTree(unsafe)).toThrow();
    }
  });

  it('validates graph integrity, normalizes multi-currency amounts, and evaluates quorum/majority/sequential rules', () => {
    const norm = engine.normalizeWorkflowAmount({
      amount: 10000,
      currency: 'EUR',
      exchangeRateToBase: 1.15,
      baseCurrency: 'USD'
    });
    expect(norm.normalizedAmount).toBe(11500);
    expect(norm.sourceCurrency).toBe('EUR');
    expect(norm.exchangeRateUsed).toBe(1.15);

    const spec = {
      initialState: 'DRAFT',
      states: [
        { key: 'DRAFT', label: 'Draft', category: 'INITIAL' },
        { key: 'PENDING', label: 'Pending', category: 'APPROVAL' },
        { key: 'APPROVED', label: 'Approved', category: 'TERMINAL_SUCCESS', isTerminal: true },
        { key: 'REJECTED', label: 'Rejected', category: 'TERMINAL_NEGATIVE', isTerminal: true },
        { key: 'RETURNED', label: 'Returned', category: 'RETURNED' }
      ],
      transitions: [
        {
          key: 'submit',
          label: 'Submit',
          fromState: 'DRAFT',
          toState: 'PENDING',
          requiresApproval: true,
          approvalRuleKey: 'committee_quorum'
        }
      ],
      approvalRules: [
        {
          ruleKey: 'committee_quorum',
          name: 'Committee Quorum 2-of-3',
          approvalMode: 'QUORUM',
          quorumRequired: 2,
          minAmount: 10000,
          approvedNextState: 'APPROVED',
          rejectedNextState: 'REJECTED',
          returnedNextState: 'RETURNED',
          steps: [
            { stepKey: 's1', levelNumber: 1, assignmentType: 'ROLE', roleCode: 'FINANCE_MANAGER' },
            { stepKey: 's2', levelNumber: 1, assignmentType: 'ROLE', roleCode: 'ORG_ADMIN' },
            { stepKey: 's3', levelNumber: 1, assignmentType: 'ROLE', roleCode: 'OWNER' }
          ]
        }
      ]
    };
    expect(conditionEngine.validateWorkflowVersionSpec(spec)).toBe(true);

    const matched = engine.selectMatchingApprovalRules({
      rules: spec.approvalRules,
      preferredRuleKey: 'committee_quorum',
      normalizedAmount: norm.normalizedAmount,
      context: {}
    });
    expect(matched).toHaveLength(1);

    const blueprints = engine.buildApprovalStepBlueprints({
      rule: matched[0],
      recordContext: {},
      initiatorUserId: 'maker-1'
    });
    expect(blueprints).toHaveLength(3);
    expect(blueprints.every((b) => b.status === 'PENDING' && b.quorumRequired === 2)).toBe(true);

    const fakeRequests = [
      { id: 'r1', status: 'PENDING', level_number: 1, approval_mode: 'QUORUM', quorum_required: 2 },
      { id: 'r2', status: 'PENDING', level_number: 1, approval_mode: 'QUORUM', quorum_required: 2 },
      { id: 'r3', status: 'PENDING', level_number: 1, approval_mode: 'QUORUM', quorum_required: 2 }
    ];
    const afterOne = engine.evaluateApprovalCycleDecision({
      requests: fakeRequests,
      decidedRequest: fakeRequests[0],
      decision: 'APPROVE',
      rule: matched[0]
    });
    expect(afterOne.cycleOutcome).toBe('IN_PROGRESS');

    const afterTwo = engine.evaluateApprovalCycleDecision({
      requests: [{ ...fakeRequests[0], status: 'APPROVED' }, fakeRequests[1], fakeRequests[2]],
      decidedRequest: fakeRequests[1],
      decision: 'APPROVE',
      rule: matched[0]
    });
    expect(afterTwo.cycleOutcome).toBe('APPROVED');
    expect(afterTwo.nextState).toBe('APPROVED');
    expect(afterTwo.skipRequestIds).toEqual(['r3']);
  });

  it('enforces maker-checker, duplicate-level blocks, authority limits, delegation windows, and fail-closed action gates', () => {
    expect(() =>
      engine.assertMakerCheckerAndNoDuplicate({
        instance: { initiator_user_id: 'user-1', context_data: {} },
        version: { enforce_maker_checker: true, allow_duplicate_approver: false },
        actorUserId: 'user-1',
        currentRequest: { id: 'req-1', level_number: 1 },
        cycleRequests: []
      })
    ).toThrow(/Self-approval denied/i);

    expect(() =>
      engine.assertMakerCheckerAndNoDuplicate({
        instance: { initiator_user_id: 'user-1', context_data: {} },
        version: { enforce_maker_checker: true, allow_duplicate_approver: false },
        actorUserId: 'user-2',
        currentRequest: { id: 'req-2', level_number: 2, approval_mode: 'SEQUENTIAL' },
        cycleRequests: [
          { id: 'req-1', level_number: 1, decision_by_user_id: 'user-2', decision: 'APPROVED' }
        ]
      })
    ).toThrow(/Duplicate approval prevented/i);

    expect(() =>
      engine.assertApprovalAuthorityLimit({
        limits: [
          {
            status: 'ACTIVE',
            subject_type: 'ROLE',
            role_code: 'FINANCE_MANAGER',
            entity_type: 'PURCHASE_ORDER',
            max_amount: '50000.0000'
          }
        ],
        actorUserId: 'user-2',
        actorRoleCodes: ['FINANCE_MANAGER'],
        entityType: 'PURCHASE_ORDER',
        amount: 75000
      })
    ).toThrow(/exceeds configured authority limit/i);

    const activeDel = {
      status: 'ACTIVE',
      starts_at: '2026-01-01T00:00:00Z',
      ends_at: '2026-01-10T00:00:00Z',
      entity_types: ['PURCHASE_ORDER'],
      scope_type: 'ORGANIZATION',
      max_amount: '40000.0000'
    };
    expect(
      engine.isDelegationEligible({
        delegation: activeDel,
        entityType: 'PURCHASE_ORDER',
        amount: 35000,
        nowDate: new Date('2026-01-05T00:00:00Z')
      })
    ).toBe(true);
    expect(
      engine.isDelegationEligible({
        delegation: activeDel,
        entityType: 'PURCHASE_ORDER',
        amount: 35000,
        nowDate: new Date('2026-01-11T00:00:00Z')
      })
    ).toBe(false);

    expect(() =>
      engine.assertRecordWorkflowGate({ instance: null, actionName: 'POST_PO' })
    ).toThrow(/blocked/i);
    expect(() =>
      engine.assertRecordWorkflowGate({
        instance: {
          current_state: 'PENDING_APPROVAL',
          status: 'PENDING_APPROVAL',
          cycle_number: 1
        },
        requests: [{ cycle_number: 1, status: 'PENDING' }],
        actionName: 'POST_PO'
      })
    ).toThrow(/blocked/i);
    expect(
      engine.assertRecordWorkflowGate({
        instance: { current_state: 'APPROVED', status: 'COMPLETED', cycle_number: 1 },
        requests: [{ cycle_number: 1, status: 'APPROVED' }],
        actionName: 'POST_PO'
      })
    ).toBe(true);
  });
});
