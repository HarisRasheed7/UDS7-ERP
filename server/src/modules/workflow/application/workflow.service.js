'use strict';

const { AUDIT_OUTCOMES, ERROR_CODES, HTTP_STATUS, PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { getEffectivePermissions } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { executeIdempotent } = require('../../../middleware');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const {
  AppError,
  BusinessRuleError,
  ForbiddenError,
  NotFoundError
} = require('../../../utils/errors');
const { evaluateConditionTree, validateWorkflowVersionSpec } = require('../domain/conditionEngine');
const engine = require('../domain/engine');
const repo = require('../infrastructure/repositories/workflow.repository');

const registeredActionHandlers = new Map();

/**
 * Registers a deterministic action handler invoked when a workflow transition or approval
 * triggers an external business/notification action hook.
 *
 * @param {string} actionType
 * @param {(input: { client: import('pg').PoolClient, tenantContext: object, instance: object, config: object }) => Promise<object>} handler
 */
function registerActionHandler(actionType, handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('Action handler must be a function.');
  }
  registeredActionHandlers.set(String(actionType).trim(), handler);
}

function listRegisteredActionHandlers() {
  return Array.from(registeredActionHandlers.keys());
}

async function emitWorkflowAuditAndOutbox(
  client,
  tenantContext,
  {
    action,
    entityType,
    entityId,
    summary,
    previousState = null,
    newState = null,
    metadata = {},
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'workflow',
    summary,
    previousState,
    newState,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: {
        ...outboxPayload,
        correlationId: context.correlationId || null
      }
    });
  }
}

async function resolveCallerPermissionSet({ pool, tenantContext, tenantCache = null }) {
  const effective = await getEffectivePermissions({ pool, tenantContext, tenantCache });
  const denied = new Set(effective.deniedPermissions || []);
  return new Set((effective.permissions || []).filter((c) => !denied.has(c)));
}

async function runTransitionActions(client, tenantContext, instance, transition, context = {}) {
  const actions = Array.isArray(transition?.emitActions) ? transition.emitActions : [];
  for (let i = 0; i < actions.length; i += 1) {
    const act = actions[i];
    const idempotencyKey = `${instance.id}:${instance.cycle_number}:${transition.key}:${act.actionType}:${i}`;
    let resultPayload = { queued: true };
    const handler = registeredActionHandlers.get(act.actionType);
    if (handler) {
      resultPayload = (await handler({
        client,
        tenantContext,
        instance,
        config: act.config || {}
      })) || { executed: true };
    }

    await repo.recordActionExecution(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      eventKey: transition.key,
      actionType: act.actionType,
      targetModule: act.targetModule || 'workflow',
      idempotencyKey,
      status: 'COMPLETED',
      payload: act.config || {},
      resultPayload,
      attempts: 1
    });

    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: `workflow.action.${act.actionType.toLowerCase()}`,
      aggregateType: 'WORKFLOW_INSTANCE',
      aggregateId: instance.id,
      payload: {
        entityType: instance.entity_type,
        entityId: instance.entity_id,
        targetModule: act.targetModule || 'workflow',
        config: act.config || {},
        correlationId: context.correlationId || null
      }
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Workflow Definitions & Versions
// ---------------------------------------------------------------------------

async function listDefinitions({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listDefinitions(client, tenantContext.organizationId, {
      entityType: query.entityType || undefined,
      status: query.status || undefined
    })
  );
}

async function getDefinitionDetail({ pool, tenantContext, definitionId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definition = await repo.findDefinitionById(
      client,
      tenantContext.organizationId,
      definitionId
    );
    if (!definition) {
      throw new NotFoundError('Workflow definition was not found in active organization.');
    }
    const versions = await repo.listVersionsForDefinition(
      client,
      tenantContext.organizationId,
      definitionId
    );
    return { definition, versions };
  });
}

async function createDefinition({ pool, tenantContext, payload, context = {} }) {
  validateWorkflowVersionSpec(payload);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const def = await repo.insertDefinition(client, {
      organizationId: tenantContext.organizationId,
      workflowKey: payload.workflowKey,
      name: payload.name,
      description: payload.description,
      entityType: payload.entityType,
      createdBy: tenantContext.userId,
      updatedBy: tenantContext.userId
    });

    let ver = await repo.insertVersion(client, {
      organizationId: tenantContext.organizationId,
      workflowDefinitionId: def.id,
      versionNumber: 1,
      lifecycleStatus: 'DRAFT',
      initialState: payload.initialState,
      states: payload.states,
      transitions: payload.transitions,
      approvalRules: payload.approvalRules,
      triggerConfig: payload.triggerConfig,
      slaPolicy: payload.slaPolicy,
      enforceMakerChecker: payload.enforceMakerChecker,
      allowDuplicateApprover: payload.allowDuplicateApprover,
      changeNote: 'Initial workflow version v1',
      createdBy: tenantContext.userId
    });

    let activeDefinition = def;
    if (payload.publishImmediately) {
      const activated = await repo.activatePublishedVersion(client, tenantContext.organizationId, {
        definitionId: def.id,
        versionId: ver.id,
        versionNumber: ver.version_number,
        actorUserId: tenantContext.userId
      });
      activeDefinition = activated.definition;
      ver = activated.version;
    }

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_DEFINITION_CREATED',
      entityType: 'WORKFLOW_DEFINITION',
      entityId: def.id,
      summary: `Created workflow definition ${def.workflow_key} (v1${payload.publishImmediately ? ', published' : ''})`,
      newState: { definition: activeDefinition, version: ver },
      outboxEventType: 'workflow.definition.created',
      outboxPayload: {
        workflowKey: def.workflow_key,
        entityType: def.entity_type,
        versionNumber: 1
      },
      context
    });

    return { definition: activeDefinition, version: ver };
  });
}

async function createVersion({ pool, tenantContext, definitionId, payload, context = {} }) {
  validateWorkflowVersionSpec(payload);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const def = await repo.findDefinitionById(client, tenantContext.organizationId, definitionId);
    if (!def) {
      throw new NotFoundError('Workflow definition not found.');
    }
    const existingVersions = await repo.listVersionsForDefinition(
      client,
      tenantContext.organizationId,
      definitionId
    );
    const nextNum = existingVersions.length > 0 ? existingVersions[0].version_number + 1 : 1;

    let ver = await repo.insertVersion(client, {
      organizationId: tenantContext.organizationId,
      workflowDefinitionId: def.id,
      versionNumber: nextNum,
      lifecycleStatus: 'DRAFT',
      initialState: payload.initialState,
      states: payload.states,
      transitions: payload.transitions,
      approvalRules: payload.approvalRules,
      triggerConfig: payload.triggerConfig,
      slaPolicy: payload.slaPolicy,
      enforceMakerChecker: payload.enforceMakerChecker,
      allowDuplicateApprover: payload.allowDuplicateApprover,
      changeNote: payload.changeNote || `Created version v${nextNum}`,
      createdBy: tenantContext.userId
    });

    let updatedDef = def;
    if (payload.publishImmediately) {
      const activated = await repo.activatePublishedVersion(client, tenantContext.organizationId, {
        definitionId: def.id,
        versionId: ver.id,
        versionNumber: ver.version_number,
        actorUserId: tenantContext.userId
      });
      updatedDef = activated.definition;
      ver = activated.version;
    }

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_VERSION_CREATED',
      entityType: 'WORKFLOW_VERSION',
      entityId: ver.id,
      summary: `Added workflow version v${nextNum} for ${def.workflow_key}`,
      newState: ver,
      outboxEventType: 'workflow.version.created',
      outboxPayload: {
        definitionId: def.id,
        versionNumber: nextNum,
        published: Boolean(payload.publishImmediately)
      },
      context
    });

    return { definition: updatedDef, version: ver };
  });
}

async function publishVersion({ pool, tenantContext, definitionId, versionId, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const def = await repo.findDefinitionById(client, tenantContext.organizationId, definitionId);
    if (!def) {
      throw new NotFoundError('Workflow definition not found.');
    }
    const ver = await repo.findVersionById(client, tenantContext.organizationId, versionId);
    if (!ver || ver.workflow_definition_id !== definitionId) {
      throw new NotFoundError('Workflow version not found for this definition.');
    }

    validateWorkflowVersionSpec({
      initialState: ver.initial_state,
      states: ver.states,
      transitions: ver.transitions,
      approvalRules: ver.approval_rules
    });

    const activated = await repo.activatePublishedVersion(client, tenantContext.organizationId, {
      definitionId,
      versionId,
      versionNumber: ver.version_number,
      actorUserId: tenantContext.userId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_VERSION_PUBLISHED',
      entityType: 'WORKFLOW_VERSION',
      entityId: versionId,
      summary: `Published workflow ${def.workflow_key} v${ver.version_number} (existing running instances remain pinned to their start version)`,
      previousState: { activeVersionId: def.active_version_id },
      newState: { activeVersionId: versionId, versionNumber: ver.version_number },
      outboxEventType: 'workflow.version.published',
      outboxPayload: { definitionId, versionId, versionNumber: ver.version_number },
      context
    });

    return activated;
  });
}

// ---------------------------------------------------------------------------
// 2. Approval Authority Limits & Time-Bounded Delegations
// ---------------------------------------------------------------------------

async function listAuthorityLimits({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listAuthorityLimits(client, tenantContext.organizationId, {
      status: query.status || undefined
    })
  );
}

async function upsertAuthorityLimit({ pool, tenantContext, payload, context = {} }) {
  if (payload.subjectType === 'USER' && !payload.userId) {
    throw new BusinessRuleError('userId is required for USER approval authority limit.');
  }
  if (payload.subjectType === 'ROLE' && !payload.roleCode) {
    throw new BusinessRuleError('roleCode is required for ROLE approval authority limit.');
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyOrgHierarchyTargets(client, tenantContext.organizationId, payload);
    if (payload.subjectType === 'USER') {
      await repo.verifyActiveMemberInOrg(
        client,
        tenantContext.organizationId,
        payload.userId,
        'Limit user'
      );
    }

    const created = await repo.insertAuthorityLimit(client, {
      ...payload,
      organizationId: tenantContext.organizationId,
      createdBy: tenantContext.userId,
      updatedBy: tenantContext.userId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'APPROVAL_LIMIT_CONFIGURED',
      entityType: 'APPROVAL_AUTHORITY_LIMIT',
      entityId: created.id,
      summary: `Configured ${created.subject_type} approval limit up to ${created.max_amount} ${created.currency}`,
      newState: created,
      context
    });

    return created;
  });
}

async function listDelegations({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listDelegations(client, tenantContext.organizationId, {
      status: query.status || undefined,
      userId: query.userId || undefined
    })
  );
}

async function createDelegation({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  const delegatorUserId = payload.delegatorUserId || tenantContext.userId;
  if (delegatorUserId === payload.delegateUserId) {
    throw new BusinessRuleError(
      'Delegator and delegate cannot be the same user.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  if (new Date(payload.endsAt).getTime() <= new Date(payload.startsAt).getTime()) {
    throw new BusinessRuleError('Delegation end timestamp must be strictly after start timestamp.');
  }

  if (delegatorUserId !== tenantContext.userId) {
    const perms = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });
    if (!perms.has(PERMISSIONS.WORKFLOW_DEFINITIONS_MANAGE)) {
      throw new ForbiddenError(
        'Delegating authority on behalf of another user requires workflow.definitions.manage permission.',
        ERROR_CODES.PRIVILEGE_ESCALATION_DENIED
      );
    }
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyActiveMemberInOrg(
      client,
      tenantContext.organizationId,
      delegatorUserId,
      'Delegator'
    );
    await repo.verifyActiveMemberInOrg(
      client,
      tenantContext.organizationId,
      payload.delegateUserId,
      'Delegate'
    );
    if (payload.scopeType === 'COMPANY') {
      await repo.verifyOrgHierarchyTargets(client, tenantContext.organizationId, {
        companyId: payload.scopeId
      });
    } else if (payload.scopeType === 'BRANCH') {
      await repo.verifyOrgHierarchyTargets(client, tenantContext.organizationId, {
        branchId: payload.scopeId
      });
    } else if (payload.scopeType === 'DEPARTMENT') {
      await repo.verifyOrgHierarchyTargets(client, tenantContext.organizationId, {
        departmentId: payload.scopeId
      });
    }

    const delegation = await repo.insertDelegation(client, {
      ...payload,
      organizationId: tenantContext.organizationId,
      delegatorUserId,
      createdBy: tenantContext.userId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'APPROVAL_DELEGATION_CREATED',
      entityType: 'APPROVAL_DELEGATION',
      entityId: delegation.id,
      summary: `Delegated approvals (${delegation.starts_at.toISOString()} -> ${delegation.ends_at.toISOString()})`,
      newState: delegation,
      outboxEventType: 'approval.delegation.created',
      outboxPayload: {
        delegationId: delegation.id,
        delegatorUserId,
        delegateUserId: payload.delegateUserId
      },
      context
    });

    return delegation;
  });
}

async function revokeDelegation({ pool, tenantContext, delegationId, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const updated = await repo.revokeDelegation(
      client,
      tenantContext.organizationId,
      delegationId,
      tenantContext.userId
    );
    if (!updated) {
      throw new NotFoundError('Active delegation not found.');
    }

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'APPROVAL_DELEGATION_REVOKED',
      entityType: 'APPROVAL_DELEGATION',
      entityId: updated.id,
      summary: `Revoked delegation ${updated.id}`,
      newState: updated,
      context
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// 3. Workflow Instances & State Transitions
// ---------------------------------------------------------------------------

async function listInstances({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) =>
    repo.listInstances(client, tenantContext.organizationId, {
      status: query.status || undefined,
      entityType: query.entityType || undefined,
      entityId: query.entityId || undefined
    })
  );
}

async function getInstanceDetail({ pool, tenantContext, instanceId }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const instance = await repo.findInstanceById(client, tenantContext.organizationId, instanceId);
    if (!instance) {
      throw new NotFoundError('Workflow instance not found.');
    }
    const pinnedVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      instance.workflow_version_id
    );
    const approvalRequests = await repo.listApprovalRequestsForInstance(
      client,
      tenantContext.organizationId,
      instance.id
    );
    const historyEvents = await repo.listHistoryEvents(
      client,
      tenantContext.organizationId,
      instance.id
    );
    const actionExecutions = await repo.listActionExecutions(
      client,
      tenantContext.organizationId,
      instance.id
    );

    return {
      instance,
      etag: formatEtag(instance.version),
      pinnedVersion,
      approvalRequests,
      historyEvents,
      actionExecutions
    };
  });
}

async function executeTransitionCore(
  client,
  { tenantContext, permissionSet, instance, pinnedVersion, payload, ifMatch = null, context = {} }
) {
  if (ifMatch) {
    assertOptimisticLock(ifMatch, instance.version);
  }
  if (!engine.OPEN_INSTANCE_STATUSES.has(instance.status)) {
    throw new BusinessRuleError(
      `Workflow instance is closed in status "${instance.status}" and cannot transition.`,
      ERROR_CODES.INVALID_STATE
    );
  }

  const transitions = Array.isArray(pinnedVersion.transitions) ? pinnedVersion.transitions : [];
  const transition = transitions.find(
    (t) =>
      String(t.fromState).toUpperCase() === String(instance.current_state).toUpperCase() &&
      String(t.key).toLowerCase() === String(payload.transitionKey).toLowerCase()
  );

  if (!transition) {
    throw new BusinessRuleError(
      `Transition "${payload.transitionKey}" is not allowed from state "${instance.current_state}".`,
      ERROR_CODES.INVALID_STATE
    );
  }

  if (transition.requiredPermission && !permissionSet.has(transition.requiredPermission)) {
    throw new ForbiddenError(
      `Missing required transition permission "${transition.requiredPermission}".`,
      ERROR_CODES.FORBIDDEN
    );
  }

  const nextContextData = {
    ...(instance.context_data || {}),
    ...(payload.contextPatch || {})
  };
  const moneyNorm = engine.normalizeWorkflowAmount({
    amount: payload.amount !== undefined ? payload.amount : instance.amount,
    currency: payload.currency || instance.currency,
    exchangeRateToBase: payload.exchangeRateToBase || instance.exchange_rate_used || 1,
    baseCurrency: instance.base_currency || 'USD'
  });

  const evalContext = {
    ...nextContextData,
    entityType: instance.entity_type,
    entityId: instance.entity_id,
    amount: moneyNorm.sourceAmount,
    normalizedAmount: moneyNorm.normalizedAmount,
    currency: moneyNorm.sourceCurrency,
    companyId: instance.company_id,
    branchId: instance.branch_id,
    departmentId: instance.department_id,
    initiatorUserId: instance.initiator_user_id
  };

  if (!evaluateConditionTree(transition.condition, evalContext)) {
    throw new BusinessRuleError(
      `Transition condition for "${transition.key}" evaluated to false.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  const stateMap = new Map(
    (pinnedVersion.states || []).map((s) => [String(s.key).toUpperCase(), s])
  );
  const targetStateSpec = stateMap.get(String(transition.toState).toUpperCase());

  // Increment approval cycle on resubmission from RETURNED
  const isResubmit = instance.status === 'RETURNED';
  const nextCycle = isResubmit ? instance.cycle_number + 1 : instance.cycle_number;

  // Handle Approval-Gated Transitions
  if (transition.requiresApproval) {
    const matchedRules = engine.selectMatchingApprovalRules({
      rules: pinnedVersion.approval_rules || [],
      preferredRuleKey: transition.approvalRuleKey,
      transitionKey: transition.key,
      amount: moneyNorm.sourceAmount,
      normalizedAmount: moneyNorm.normalizedAmount,
      context: evalContext
    });

    const selectedRule = matchedRules[0];
    if (!selectedRule) {
      throw new BusinessRuleError(
        `No matching approval rule satisfied amount (${moneyNorm.normalizedAmount ?? 'N/A'}) and rule criteria for transition "${transition.key}".`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }

    if (
      selectedRule.allowAutoApprove &&
      evaluateConditionTree(selectedRule.autoApproveCondition, evalContext)
    ) {
      const autoTargetKey = String(selectedRule.approvedNextState).toUpperCase();
      const autoStateSpec = stateMap.get(autoTargetKey);
      const completed = autoStateSpec?.category === 'TERMINAL_SUCCESS' || autoStateSpec?.isTerminal;

      const updated = await repo.updateInstanceState(
        client,
        tenantContext.organizationId,
        instance.id,
        {
          currentState: autoTargetKey,
          status: completed ? 'COMPLETED' : 'ACTIVE',
          contextData: nextContextData,
          cycleNumber: nextCycle,
          amount: moneyNorm.sourceAmount,
          normalizedAmount: moneyNorm.normalizedAmount,
          currency: moneyNorm.sourceCurrency,
          exchangeRateUsed: moneyNorm.exchangeRateUsed,
          completedAt: completed ? new Date().toISOString() : null,
          updatedBy: tenantContext.userId
        }
      );

      await repo.insertHistoryEvent(client, tenantContext.organizationId, {
        workflowInstanceId: instance.id,
        workflowVersionId: instance.workflow_version_id,
        eventType: 'AUTO_APPROVED',
        actorUserId: tenantContext.userId,
        fromState: instance.current_state,
        toState: autoTargetKey,
        decision: 'AUTO_APPROVED',
        reason: payload.reason || `Auto-approved under rule ${selectedRule.ruleKey}`,
        metadata: { ruleKey: selectedRule.ruleKey, cycleNumber: nextCycle },
        correlationId: context.correlationId
      });

      await runTransitionActions(client, tenantContext, updated, transition, context);

      await emitWorkflowAuditAndOutbox(client, tenantContext, {
        action: 'WORKFLOW_AUTO_APPROVED',
        entityType: 'WORKFLOW_INSTANCE',
        entityId: updated.id,
        summary: `Workflow ${updated.workflow_key} auto-approved (${instance.current_state} -> ${autoTargetKey})`,
        previousState: { state: instance.current_state, status: instance.status },
        newState: { state: updated.current_state, status: updated.status },
        outboxEventType: 'workflow.completed',
        outboxPayload: { instanceId: updated.id, state: updated.current_state, autoApproved: true },
        context
      });

      return { instance: updated, approvalRequests: [] };
    }

    const blueprints = engine.buildApprovalStepBlueprints({
      rule: selectedRule,
      recordContext: evalContext,
      initiatorUserId: instance.initiator_user_id,
      defaultSlaHours: pinnedVersion.sla_policy?.defaultSlaHours || 48
    });

    const updated = await repo.updateInstanceState(
      client,
      tenantContext.organizationId,
      instance.id,
      {
        currentState: transition.toState,
        status: 'PENDING_APPROVAL',
        contextData: nextContextData,
        cycleNumber: nextCycle,
        amount: moneyNorm.sourceAmount,
        normalizedAmount: moneyNorm.normalizedAmount,
        currency: moneyNorm.sourceCurrency,
        exchangeRateUsed: moneyNorm.exchangeRateUsed,
        updatedBy: tenantContext.userId
      }
    );

    const approvalRequests = await repo.insertApprovalRequests(
      client,
      tenantContext.organizationId,
      {
        instanceId: instance.id,
        versionId: instance.workflow_version_id,
        cycleNumber: nextCycle,
        blueprints
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: instance.workflow_version_id,
      eventType: isResubmit ? 'RESUBMITTED_FOR_APPROVAL' : 'APPROVAL_REQUESTED',
      actorUserId: tenantContext.userId,
      fromState: instance.current_state,
      toState: transition.toState,
      reason: payload.reason || null,
      comment: payload.comment || null,
      metadata: {
        ruleKey: selectedRule.ruleKey,
        cycleNumber: nextCycle,
        requestCount: approvalRequests.length,
        normalizedAmount: moneyNorm.normalizedAmount,
        exchangeRateUsed: moneyNorm.exchangeRateUsed
      },
      correlationId: context.correlationId
    });

    await runTransitionActions(client, tenantContext, updated, transition, context);

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_APPROVAL_REQUESTED',
      entityType: 'WORKFLOW_INSTANCE',
      entityId: updated.id,
      summary: `Workflow ${updated.workflow_key} entered approval (${instance.current_state} -> ${transition.toState}, ${approvalRequests.length} checkpoint(s))`,
      previousState: { state: instance.current_state, status: instance.status },
      newState: { state: updated.current_state, status: updated.status },
      outboxEventType: 'approval.requested',
      outboxPayload: {
        instanceId: updated.id,
        entityType: updated.entity_type,
        entityId: updated.entity_id,
        ruleKey: selectedRule.ruleKey,
        requestIds: approvalRequests.map((r) => r.id)
      },
      context
    });

    return { instance: updated, approvalRequests };
  }

  // Non-approval direct transition
  const isTerminalSuccess =
    targetStateSpec?.category === 'TERMINAL_SUCCESS' || targetStateSpec?.isTerminal;
  const nextStatus =
    targetStateSpec?.category === 'RETURNED'
      ? 'RETURNED'
      : isTerminalSuccess
        ? 'COMPLETED'
        : 'ACTIVE';

  const updated = await repo.updateInstanceState(
    client,
    tenantContext.organizationId,
    instance.id,
    {
      currentState: transition.toState,
      status: nextStatus,
      contextData: nextContextData,
      cycleNumber: nextCycle,
      amount: moneyNorm.sourceAmount,
      normalizedAmount: moneyNorm.normalizedAmount,
      currency: moneyNorm.sourceCurrency,
      exchangeRateUsed: moneyNorm.exchangeRateUsed,
      completedAt: isTerminalSuccess ? new Date().toISOString() : null,
      updatedBy: tenantContext.userId
    }
  );

  await repo.insertHistoryEvent(client, tenantContext.organizationId, {
    workflowInstanceId: instance.id,
    workflowVersionId: instance.workflow_version_id,
    eventType: 'STATE_CHANGED',
    actorUserId: tenantContext.userId,
    fromState: instance.current_state,
    toState: transition.toState,
    reason: payload.reason || null,
    comment: payload.comment || null,
    metadata: { transitionKey: transition.key, cycleNumber: nextCycle },
    correlationId: context.correlationId
  });

  await runTransitionActions(client, tenantContext, updated, transition, context);

  await emitWorkflowAuditAndOutbox(client, tenantContext, {
    action: 'WORKFLOW_STATE_CHANGED',
    entityType: 'WORKFLOW_INSTANCE',
    entityId: updated.id,
    summary: `Transitioned workflow ${updated.workflow_key}: ${instance.current_state} -> ${transition.toState}`,
    previousState: { state: instance.current_state, status: instance.status },
    newState: { state: updated.current_state, status: updated.status },
    outboxEventType: isTerminalSuccess ? 'workflow.completed' : 'workflow.state_changed',
    outboxPayload: {
      instanceId: updated.id,
      fromState: instance.current_state,
      toState: transition.toState
    },
    context
  });

  return { instance: updated, approvalRequests: [] };
}

async function startWorkflow({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyOrgHierarchyTargets(client, tenantContext.organizationId, payload);

    const def = await repo.findDefinitionByKeyOrEntity(client, tenantContext.organizationId, {
      workflowKey: payload.workflowKey,
      entityType: payload.entityType
    });
    if (!def || !def.active_version_id) {
      throw new NotFoundError(
        `No active published workflow definition found for "${payload.workflowKey || payload.entityType}".`
      );
    }

    const pinnedVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      def.active_version_id
    );
    if (!pinnedVersion) {
      throw new NotFoundError('Published workflow version snapshot not found.');
    }

    const moneyNorm = engine.normalizeWorkflowAmount({
      amount: payload.amount,
      currency: payload.currency,
      exchangeRateToBase: payload.exchangeRateToBase,
      baseCurrency: payload.baseCurrency
    });

    const instance = await repo.insertInstance(client, {
      organizationId: tenantContext.organizationId,
      workflowDefinitionId: def.id,
      workflowVersionId: pinnedVersion.id,
      workflowKey: def.workflow_key,
      versionNumber: pinnedVersion.version_number,
      entityType: payload.entityType,
      entityId: payload.entityId,
      referenceCode: payload.referenceCode,
      title: payload.title,
      companyId: payload.companyId,
      branchId: payload.branchId,
      departmentId: payload.departmentId,
      initiatorUserId: tenantContext.userId,
      amount: moneyNorm.sourceAmount,
      currency: moneyNorm.sourceCurrency,
      normalizedAmount: moneyNorm.normalizedAmount,
      baseCurrency: moneyNorm.baseCurrency,
      exchangeRateUsed: moneyNorm.exchangeRateUsed,
      currentState: pinnedVersion.initial_state,
      status: 'ACTIVE',
      contextData: payload.contextData || {},
      createdBy: tenantContext.userId,
      updatedBy: tenantContext.userId
    });

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: pinnedVersion.id,
      eventType: 'WORKFLOW_STARTED',
      actorUserId: tenantContext.userId,
      toState: instance.current_state,
      metadata: {
        workflowKey: def.workflow_key,
        versionNumber: pinnedVersion.version_number,
        entityType: payload.entityType,
        entityId: payload.entityId
      },
      correlationId: context.correlationId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_STARTED',
      entityType: 'WORKFLOW_INSTANCE',
      entityId: instance.id,
      summary: `Started workflow ${def.workflow_key} v${pinnedVersion.version_number} for ${payload.entityType}:${payload.entityId}`,
      newState: {
        state: instance.current_state,
        versionNumber: pinnedVersion.version_number
      },
      outboxEventType: 'workflow.started',
      outboxPayload: {
        instanceId: instance.id,
        workflowKey: def.workflow_key,
        versionNumber: pinnedVersion.version_number,
        entityType: payload.entityType,
        entityId: payload.entityId
      },
      context
    });

    if (payload.autoTransitionKey) {
      return executeTransitionCore(client, {
        tenantContext,
        permissionSet,
        instance,
        pinnedVersion,
        payload: { transitionKey: payload.autoTransitionKey, contextPatch: {} },
        context
      });
    }

    return { instance, approvalRequests: [] };
  });
}

async function transitionWorkflow({
  pool,
  tenantContext,
  tenantCache = null,
  instanceId,
  payload,
  ifMatch = null,
  idempotencyKey = null,
  requestHash = null,
  context = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  const execute = async (client) => {
    const instance = await repo.findInstanceById(client, tenantContext.organizationId, instanceId, {
      forUpdate: true
    });
    if (!instance) {
      throw new NotFoundError('Workflow instance not found.');
    }
    const pinnedVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      instance.workflow_version_id
    );
    return executeTransitionCore(client, {
      tenantContext,
      permissionSet,
      instance,
      pinnedVersion,
      payload,
      ifMatch,
      context
    });
  };

  if (idempotencyKey) {
    const idempResult = await executeIdempotent({
      pool,
      organizationId: tenantContext.organizationId,
      routeSignature: `POST:/workflows/instances/${instanceId}/transition`,
      idempotencyKey,
      requestHash,
      run: async (client) => ({ statusCode: 200, body: await execute(client) })
    });
    return { ...idempResult.body, idempotentReplay: idempResult.replayed };
  }

  return withTenantTransaction(pool, tenantContext, execute);
}

// ---------------------------------------------------------------------------
// 4. Approvals Inbox & Concurrent/Idempotent Decisions
// ---------------------------------------------------------------------------

async function listApprovalInbox({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listApprovalInbox(client, tenantContext.organizationId, {
      status: query.status || undefined
    });
    const actorRoles = await repo.getActorRoleCodesInOrg(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    const activeDelegations = await repo.listActiveDelegationsForDelegate(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );

    const roleSet = new Set(actorRoles);

    if (query.scope === 'ALL') {
      return rows;
    }

    const delegatorRoleCache = new Map();
    const visible = [];
    for (const row of rows) {
      if (row.assigned_user_id && row.assigned_user_id === tenantContext.userId) {
        visible.push(row);
        continue;
      }
      if (row.assigned_role_code && roleSet.has(row.assigned_role_code)) {
        visible.push(row);
        continue;
      }

      let matchedDelegation = false;
      for (const d of activeDelegations) {
        const eligible = engine.isDelegationEligible({
          delegation: d,
          entityType: row.entity_type,
          amount: row.normalized_amount ?? row.amount,
          companyId: row.company_id,
          branchId: row.branch_id,
          departmentId: row.department_id
        });
        if (!eligible) continue;

        if (row.assigned_user_id && d.delegator_user_id === row.assigned_user_id) {
          matchedDelegation = true;
          break;
        }
        if (row.assigned_role_code) {
          let delRoles = delegatorRoleCache.get(d.delegator_user_id);
          if (!delRoles) {
            delRoles = await repo.getActorRoleCodesInOrg(
              client,
              tenantContext.organizationId,
              d.delegator_user_id
            );
            delegatorRoleCache.set(d.delegator_user_id, delRoles);
          }
          if (delRoles.includes(row.assigned_role_code)) {
            matchedDelegation = true;
            break;
          }
        }
      }
      if (matchedDelegation) {
        visible.push(row);
      }
    }

    return visible;
  });
}

async function decideApproval({
  pool,
  tenantContext,
  tenantCache = null,
  requestId,
  payload,
  ifMatch = null,
  idempotencyKey = null,
  requestHash = null,
  context = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  const execute = async (client) => {
    const reqRow = await repo.findApprovalRequestById(
      client,
      tenantContext.organizationId,
      requestId,
      {
        forUpdate: true
      }
    );
    if (!reqRow) {
      throw new NotFoundError('Approval request not found in active organization.');
    }
    if (ifMatch) {
      assertOptimisticLock(ifMatch, reqRow.version);
    }
    if (reqRow.status !== 'PENDING') {
      throw new BusinessRuleError(
        `Approval request is in status "${reqRow.status}" and cannot accept decisions.`,
        ERROR_CODES.INVALID_STATE
      );
    }

    const instance = await repo.findInstanceById(
      client,
      tenantContext.organizationId,
      reqRow.workflow_instance_id,
      { forUpdate: true }
    );
    const pinnedVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      reqRow.workflow_version_id
    );
    const cycleRequests = await repo.listApprovalRequestsForInstance(
      client,
      tenantContext.organizationId,
      instance.id,
      { cycleNumber: reqRow.cycle_number, forUpdate: true }
    );

    if (reqRow.required_permission && !permissionSet.has(reqRow.required_permission)) {
      throw new ForbiddenError(
        `Missing required approval permission "${reqRow.required_permission}".`,
        ERROR_CODES.FORBIDDEN
      );
    }

    const actorRoles = await repo.getActorRoleCodesInOrg(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    const activeDelegations = await repo.listActiveDelegationsForDelegate(
      client,
      tenantContext.organizationId,
      tenantContext.userId
    );
    const limits = await repo.listAuthorityLimits(client, tenantContext.organizationId, {
      status: 'ACTIVE'
    });

    const roleSet = new Set(actorRoles);
    const directUserMatch = reqRow.assigned_user_id === tenantContext.userId;
    const directRoleMatch = reqRow.assigned_role_code && roleSet.has(reqRow.assigned_role_code);
    let usedDelegation = null;

    if (!directUserMatch && !directRoleMatch) {
      let eligibleDel = null;
      for (const d of activeDelegations) {
        const matchesUser =
          reqRow.assigned_user_id && d.delegator_user_id === reqRow.assigned_user_id;
        let matchesRole = false;
        if (!matchesUser && reqRow.assigned_role_code) {
          const delRoles = await repo.getActorRoleCodesInOrg(
            client,
            tenantContext.organizationId,
            d.delegator_user_id
          );
          matchesRole = delRoles.includes(reqRow.assigned_role_code);
        }
        if (!matchesUser && !matchesRole) continue;

        const ok = engine.isDelegationEligible({
          delegation: d,
          entityType: instance.entity_type,
          amount: instance.normalized_amount ?? instance.amount,
          companyId: instance.company_id,
          branchId: instance.branch_id,
          departmentId: instance.department_id
        });
        if (ok) {
          eligibleDel = d;
          break;
        }
      }

      if (!eligibleDel) {
        throw new ForbiddenError(
          'You are neither the assigned approver, holder of the assigned approval role, nor an active eligible delegate.',
          ERROR_CODES.FORBIDDEN
        );
      }
      if (
        pinnedVersion?.enforce_maker_checker !== false &&
        eligibleDel.delegator_user_id === instance.initiator_user_id
      ) {
        throw new AppError({
          statusCode: HTTP_STATUS.FORBIDDEN,
          code: ERROR_CODES.SOD_VIOLATION,
          message: 'Delegation cannot bypass maker-checker: delegator initiated this workflow.'
        });
      }
      usedDelegation = eligibleDel;
    }

    // Maker-Checker & Duplicate Approver Prevention
    engine.assertMakerCheckerAndNoDuplicate({
      instance,
      version: pinnedVersion,
      actorUserId: tenantContext.userId,
      currentRequest: reqRow,
      cycleRequests
    });

    // Monetary Authority Limit Check
    if (payload.decision === 'APPROVE') {
      engine.assertApprovalAuthorityLimit({
        limits,
        actorUserId: tenantContext.userId,
        actorRoleCodes: actorRoles,
        entityType: instance.entity_type,
        companyId: instance.company_id,
        branchId: instance.branch_id,
        departmentId: instance.department_id,
        amount: instance.normalized_amount ?? instance.amount
      });
    }

    const rule =
      (pinnedVersion.approval_rules || []).find((r) => r.ruleKey === reqRow.rule_key) || null;
    if (
      (payload.decision === 'REJECT' || payload.decision === 'RETURN') &&
      rule?.requireCommentOnReject !== false &&
      !payload.reason &&
      !payload.comment
    ) {
      throw new BusinessRuleError(
        'A rejection or return reason/comment is required for auditability.',
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }

    const statusValue =
      payload.decision === 'APPROVE'
        ? 'APPROVED'
        : payload.decision === 'REJECT'
          ? 'REJECTED'
          : 'RETURNED';

    const updatedRequest = await repo.updateApprovalRequest(
      client,
      tenantContext.organizationId,
      reqRow.id,
      {
        status: statusValue,
        decision: statusValue,
        decisionByUserId: tenantContext.userId,
        decisionReason: payload.reason || null,
        decisionComment: payload.comment || null,
        evidenceDocumentIds: payload.evidenceDocumentIds || [],
        delegatedFromUserId: usedDelegation ? usedDelegation.delegator_user_id : undefined,
        delegationId: usedDelegation ? usedDelegation.id : undefined,
        decidedAt: new Date().toISOString()
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: instance.workflow_version_id,
      approvalRequestId: reqRow.id,
      eventType: `APPROVAL_${statusValue}`,
      actorUserId: tenantContext.userId,
      fromState: instance.current_state,
      decision: statusValue,
      reason: payload.reason || null,
      comment: payload.comment || null,
      metadata: {
        stepKey: reqRow.step_key,
        levelNumber: reqRow.level_number,
        viaDelegationId: usedDelegation ? usedDelegation.id : null
      },
      correlationId: context.correlationId
    });

    const outcome = engine.evaluateApprovalCycleDecision({
      requests: cycleRequests,
      decidedRequest: updatedRequest,
      decision: payload.decision,
      rule
    });

    for (const actId of outcome.activateRequestIds) {
      const targetStep = cycleRequests.find((r) => r.id === actId);
      const dueAt = new Date(
        Date.now() + Number(pinnedVersion.sla_policy?.defaultSlaHours || 48) * 3600 * 1000
      ).toISOString();
      await repo.updateApprovalRequest(client, tenantContext.organizationId, actId, {
        status: 'PENDING',
        dueAt
      });
      await TenantOutboxRunner.enqueue(client, tenantContext, {
        eventType: 'approval.requested',
        aggregateType: 'APPROVAL_REQUEST',
        aggregateId: actId,
        payload: {
          instanceId: instance.id,
          stepKey: targetStep?.step_key,
          levelNumber: targetStep?.level_number,
          correlationId: context.correlationId || null
        }
      });
    }

    for (const skipId of outcome.skipRequestIds) {
      await repo.updateApprovalRequest(client, tenantContext.organizationId, skipId, {
        status: 'SKIPPED'
      });
    }
    for (const cancelId of outcome.cancelRequestIds) {
      await repo.updateApprovalRequest(client, tenantContext.organizationId, cancelId, {
        status: 'CANCELLED'
      });
    }

    let updatedInstance = instance;
    if (outcome.cycleOutcome !== 'IN_PROGRESS' && outcome.nextState) {
      const stateMap = new Map(
        (pinnedVersion.states || []).map((s) => [String(s.key).toUpperCase(), s])
      );
      const nextSpec = stateMap.get(String(outcome.nextState).toUpperCase());

      let nextInstanceStatus = 'ACTIVE';
      let completedAt = null;
      if (outcome.cycleOutcome === 'REJECTED') {
        nextInstanceStatus = 'REJECTED';
        completedAt = new Date().toISOString();
      } else if (outcome.cycleOutcome === 'RETURNED') {
        nextInstanceStatus = 'RETURNED';
      } else if (nextSpec?.category === 'TERMINAL_SUCCESS' || nextSpec?.isTerminal) {
        nextInstanceStatus = 'COMPLETED';
        completedAt = new Date().toISOString();
      }

      updatedInstance = await repo.updateInstanceState(
        client,
        tenantContext.organizationId,
        instance.id,
        {
          currentState: outcome.nextState,
          status: nextInstanceStatus,
          completedAt,
          updatedBy: tenantContext.userId
        }
      );

      await repo.insertHistoryEvent(client, tenantContext.organizationId, {
        workflowInstanceId: instance.id,
        workflowVersionId: instance.workflow_version_id,
        eventType: 'STATE_CHANGED',
        actorUserId: tenantContext.userId,
        fromState: instance.current_state,
        toState: outcome.nextState,
        decision: outcome.cycleOutcome,
        metadata: { cycleNumber: instance.cycle_number },
        correlationId: context.correlationId
      });

      if (nextInstanceStatus === 'COMPLETED') {
        await TenantOutboxRunner.enqueue(client, tenantContext, {
          eventType: 'workflow.completed',
          aggregateType: 'WORKFLOW_INSTANCE',
          aggregateId: updatedInstance.id,
          payload: {
            instanceId: updatedInstance.id,
            entityType: updatedInstance.entity_type,
            entityId: updatedInstance.entity_id,
            state: updatedInstance.current_state,
            correlationId: context.correlationId || null
          }
        });
      }
    }

    const outboxType =
      outcome.cycleOutcome === 'APPROVED'
        ? 'approval.approved'
        : outcome.cycleOutcome === 'REJECTED'
          ? 'approval.rejected'
          : outcome.cycleOutcome === 'RETURNED'
            ? 'approval.returned'
            : 'approval.step_decided';

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: `APPROVAL_${statusValue}`,
      entityType: 'WORKFLOW_APPROVAL_REQUEST',
      entityId: updatedRequest.id,
      summary: `Approval step ${reqRow.step_key} ${statusValue} by user ${tenantContext.userId} (cycle ${outcome.cycleOutcome})`,
      previousState: { status: reqRow.status, instanceState: instance.current_state },
      newState: { status: updatedRequest.status, instanceState: updatedInstance.current_state },
      outboxEventType: outboxType,
      outboxPayload: {
        instanceId: updatedInstance.id,
        requestId: updatedRequest.id,
        cycleOutcome: outcome.cycleOutcome,
        currentState: updatedInstance.current_state
      },
      context
    });

    return {
      approvalRequest: updatedRequest,
      instance: updatedInstance,
      cycleOutcome: outcome.cycleOutcome
    };
  };

  if (idempotencyKey) {
    const idempResult = await executeIdempotent({
      pool,
      organizationId: tenantContext.organizationId,
      routeSignature: `POST:/workflows/approvals/${requestId}/decide`,
      idempotencyKey,
      requestHash,
      run: async (client) => ({ statusCode: 200, body: await execute(client) })
    });
    return { ...idempResult.body, idempotentReplay: idempResult.replayed };
  }

  return withTenantTransaction(pool, tenantContext, execute);
}

async function delegateApprovalRequest({ pool, tenantContext, requestId, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const reqRow = await repo.findApprovalRequestById(
      client,
      tenantContext.organizationId,
      requestId,
      {
        forUpdate: true
      }
    );
    if (!reqRow || reqRow.status !== 'PENDING') {
      throw new BusinessRuleError(
        'Only pending approval requests can be delegated.',
        ERROR_CODES.INVALID_STATE
      );
    }

    const instance = await repo.findInstanceById(
      client,
      tenantContext.organizationId,
      reqRow.workflow_instance_id
    );
    await repo.verifyActiveMemberInOrg(
      client,
      tenantContext.organizationId,
      payload.delegateUserId,
      'Delegate'
    );

    if (payload.delegateUserId === instance.initiator_user_id) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.SOD_VIOLATION,
        message:
          'Cannot delegate an approval request back to the workflow initiator (maker-checker violation).'
      });
    }

    const updated = await repo.updateApprovalRequest(
      client,
      tenantContext.organizationId,
      reqRow.id,
      {
        assignedType: 'DELEGATE',
        assignedUserId: payload.delegateUserId,
        assignedRoleCode: null,
        delegatedFromUserId: tenantContext.userId
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: instance.workflow_version_id,
      approvalRequestId: reqRow.id,
      eventType: 'APPROVAL_DELEGATED',
      actorUserId: tenantContext.userId,
      reason: payload.reason,
      metadata: { delegatedToUserId: payload.delegateUserId },
      correlationId: context.correlationId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'APPROVAL_REQUEST_DELEGATED',
      entityType: 'WORKFLOW_APPROVAL_REQUEST',
      entityId: reqRow.id,
      summary: `Delegated approval ${reqRow.step_key} to user ${payload.delegateUserId}`,
      newState: { assignedUserId: payload.delegateUserId },
      outboxEventType: 'approval.delegated',
      outboxPayload: {
        requestId: reqRow.id,
        instanceId: instance.id,
        delegateUserId: payload.delegateUserId
      },
      context
    });

    return updated;
  });
}

// ---------------------------------------------------------------------------
// 5. Cancel/Withdraw, Escalation Sweep, Migration, Emergency Override & Gate
// ---------------------------------------------------------------------------

async function cancelOrWithdrawWorkflow({
  pool,
  tenantContext,
  tenantCache = null,
  instanceId,
  payload,
  context = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const instance = await repo.findInstanceById(client, tenantContext.organizationId, instanceId, {
      forUpdate: true
    });
    if (!instance) {
      throw new NotFoundError('Workflow instance not found.');
    }
    if (!engine.OPEN_INSTANCE_STATUSES.has(instance.status)) {
      throw new BusinessRuleError(
        `Workflow instance is already closed (${instance.status}).`,
        ERROR_CODES.INVALID_STATE
      );
    }

    if (payload.mode === 'WITHDRAW') {
      if (instance.initiator_user_id !== tenantContext.userId) {
        throw new ForbiddenError(
          'Only the workflow initiator may withdraw this request.',
          ERROR_CODES.FORBIDDEN
        );
      }
      const pinnedVersion = await repo.findVersionById(
        client,
        tenantContext.organizationId,
        instance.workflow_version_id
      );
      const allowedStates = pinnedVersion?.sla_policy?.allowWithdrawalStates || [
        'DRAFT',
        'SUBMITTED',
        'PENDING_APPROVAL',
        'RETURNED'
      ];
      if (!allowedStates.includes(instance.current_state)) {
        throw new BusinessRuleError(
          `Withdrawal is blocked once workflow reaches state "${instance.current_state}".`,
          ERROR_CODES.BUSINESS_RULE_VIOLATION
        );
      }
    } else if (!permissionSet.has(PERMISSIONS.WORKFLOW_INSTANCES_CANCEL)) {
      throw new ForbiddenError(
        'Missing workflow.instances.cancel permission.',
        ERROR_CODES.FORBIDDEN
      );
    }

    const openRequests = await repo.listApprovalRequestsForInstance(
      client,
      tenantContext.organizationId,
      instance.id,
      { cycleNumber: instance.cycle_number, forUpdate: true }
    );
    const reqStatus = payload.mode === 'WITHDRAW' ? 'WITHDRAWN' : 'CANCELLED';
    for (const r of openRequests) {
      if (engine.OPEN_APPROVAL_STATUSES.has(r.status)) {
        await repo.updateApprovalRequest(client, tenantContext.organizationId, r.id, {
          status: reqStatus
        });
      }
    }

    const nextInstanceStatus = payload.mode === 'WITHDRAW' ? 'WITHDRAWN' : 'CANCELLED';
    const updated = await repo.updateInstanceState(
      client,
      tenantContext.organizationId,
      instance.id,
      {
        currentState: nextInstanceStatus,
        status: nextInstanceStatus,
        cancelledAt: new Date().toISOString(),
        cancelReason: payload.reason,
        updatedBy: tenantContext.userId
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: instance.workflow_version_id,
      eventType: `WORKFLOW_${nextInstanceStatus}`,
      actorUserId: tenantContext.userId,
      fromState: instance.current_state,
      toState: nextInstanceStatus,
      reason: payload.reason,
      correlationId: context.correlationId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: `WORKFLOW_${nextInstanceStatus}`,
      entityType: 'WORKFLOW_INSTANCE',
      entityId: instance.id,
      summary: `${payload.mode} executed on workflow ${instance.workflow_key}: ${payload.reason}`,
      previousState: { state: instance.current_state, status: instance.status },
      newState: { state: updated.current_state, status: updated.status },
      outboxEventType: 'workflow.cancelled',
      outboxPayload: { instanceId: instance.id, mode: payload.mode, reason: payload.reason },
      context
    });

    return updated;
  });
}

async function processDueEscalations({ pool, tenantContext, asOfIso = null, context = {} }) {
  const effectiveNowIso = asOfIso || new Date().toISOString();

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const overdue = await repo.listOverduePendingApprovals(
      client,
      tenantContext.organizationId,
      effectiveNowIso
    );
    const results = [];

    for (const reqRow of overdue) {
      const instance = await repo.findInstanceById(
        client,
        tenantContext.organizationId,
        reqRow.workflow_instance_id,
        { forUpdate: true }
      );
      if (!instance || !engine.OPEN_INSTANCE_STATUSES.has(instance.status)) continue;

      if (reqRow.timeout_action === 'ESCALATE') {
        const nextLevel = (reqRow.escalation_level || 0) + 1;
        const nextDue = new Date(
          new Date(effectiveNowIso).getTime() + 24 * 3600 * 1000
        ).toISOString();
        const updatedReq = await repo.updateApprovalRequest(
          client,
          tenantContext.organizationId,
          reqRow.id,
          {
            assignedType: 'ESCALATION',
            assignedUserId: reqRow.escalate_to_user_id || reqRow.assigned_user_id,
            assignedRoleCode:
              reqRow.escalate_to_role_code || reqRow.assigned_role_code || 'ORG_ADMIN',
            escalatedAt: effectiveNowIso,
            escalationLevel: nextLevel,
            dueAt: nextDue
          }
        );

        await repo.insertHistoryEvent(client, tenantContext.organizationId, {
          workflowInstanceId: instance.id,
          workflowVersionId: instance.workflow_version_id,
          approvalRequestId: reqRow.id,
          eventType: 'APPROVAL_ESCALATED',
          actorUserId: tenantContext.userId,
          reason: `SLA overdue -> escalated to level ${nextLevel}`,
          metadata: { escalationLevel: nextLevel, escalateToRole: updatedReq.assigned_role_code },
          correlationId: context.correlationId
        });

        await emitWorkflowAuditAndOutbox(client, tenantContext, {
          action: 'APPROVAL_ESCALATED',
          entityType: 'WORKFLOW_APPROVAL_REQUEST',
          entityId: reqRow.id,
          summary: `Overdue approval ${reqRow.step_key} escalated (level ${nextLevel})`,
          newState: { escalationLevel: nextLevel, assignedRoleCode: updatedReq.assigned_role_code },
          outboxEventType: 'approval.escalated',
          outboxPayload: {
            requestId: reqRow.id,
            instanceId: instance.id,
            escalationLevel: nextLevel
          },
          context
        });

        results.push({ requestId: reqRow.id, action: 'ESCALATED', escalationLevel: nextLevel });
      } else if (reqRow.timeout_action === 'AUTO_RETURN') {
        await repo.updateApprovalRequest(client, tenantContext.organizationId, reqRow.id, {
          status: 'EXPIRED'
        });
        await repo.updateInstanceState(client, tenantContext.organizationId, instance.id, {
          currentState: 'RETURNED',
          status: 'RETURNED',
          updatedBy: tenantContext.userId
        });
        await repo.insertHistoryEvent(client, tenantContext.organizationId, {
          workflowInstanceId: instance.id,
          workflowVersionId: instance.workflow_version_id,
          approvalRequestId: reqRow.id,
          eventType: 'APPROVAL_TIMEOUT_AUTO_RETURN',
          actorUserId: tenantContext.userId,
          fromState: instance.current_state,
          toState: 'RETURNED',
          reason: 'SLA deadline exceeded (AUTO_RETURN)',
          correlationId: context.correlationId
        });
        results.push({ requestId: reqRow.id, action: 'AUTO_RETURNED' });
      } else {
        await repo.updateApprovalRequest(client, tenantContext.organizationId, reqRow.id, {
          status: 'EXPIRED'
        });
        await repo.updateInstanceState(client, tenantContext.organizationId, instance.id, {
          currentState: 'EXPIRED',
          status: 'EXPIRED',
          completedAt: effectiveNowIso,
          updatedBy: tenantContext.userId
        });
        await repo.insertHistoryEvent(client, tenantContext.organizationId, {
          workflowInstanceId: instance.id,
          workflowVersionId: instance.workflow_version_id,
          approvalRequestId: reqRow.id,
          eventType: 'APPROVAL_EXPIRED',
          actorUserId: tenantContext.userId,
          fromState: instance.current_state,
          toState: 'EXPIRED',
          reason: `SLA deadline exceeded (${reqRow.timeout_action})`,
          correlationId: context.correlationId
        });
        await TenantOutboxRunner.enqueue(client, tenantContext, {
          eventType: 'approval.expired',
          aggregateType: 'WORKFLOW_INSTANCE',
          aggregateId: instance.id,
          payload: {
            instanceId: instance.id,
            requestId: reqRow.id,
            timeoutAction: reqRow.timeout_action
          }
        });
        results.push({ requestId: reqRow.id, action: 'EXPIRED' });
      }
    }

    return { processedCount: results.length, results };
  });
}

async function migrateWorkflowInstance({ pool, tenantContext, instanceId, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const instance = await repo.findInstanceById(client, tenantContext.organizationId, instanceId, {
      forUpdate: true
    });
    if (!instance) {
      throw new NotFoundError('Workflow instance not found.');
    }
    if (!engine.OPEN_INSTANCE_STATUSES.has(instance.status)) {
      throw new BusinessRuleError(
        'Cannot migrate closed workflow instance.',
        ERROR_CODES.INVALID_STATE
      );
    }

    const toVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      payload.targetVersionId
    );
    if (!toVersion || toVersion.workflow_definition_id !== instance.workflow_definition_id) {
      throw new NotFoundError(
        'Target workflow version does not belong to this workflow definition.'
      );
    }
    if (toVersion.lifecycle_status !== 'PUBLISHED') {
      throw new BusinessRuleError(
        'Can only migrate running workflow instances to a PUBLISHED workflow version.',
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }

    const targetSpec = engine.resolveMigrationTargetState({
      toVersion,
      instance,
      requestedTargetState: payload.targetState
    });

    const updated = await repo.updateInstanceState(
      client,
      tenantContext.organizationId,
      instance.id,
      {
        workflowVersionId: toVersion.id,
        versionNumber: toVersion.version_number,
        currentState: targetSpec.key,
        updatedBy: tenantContext.userId
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: toVersion.id,
      eventType: 'VERSION_MIGRATED',
      actorUserId: tenantContext.userId,
      fromState: instance.current_state,
      toState: targetSpec.key,
      reason: payload.reason,
      metadata: {
        fromVersionId: instance.workflow_version_id,
        fromVersionNumber: instance.version_number,
        toVersionId: toVersion.id,
        toVersionNumber: toVersion.version_number
      },
      correlationId: context.correlationId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_INSTANCE_MIGRATED',
      entityType: 'WORKFLOW_INSTANCE',
      entityId: instance.id,
      summary: `Migrated running workflow ${instance.workflow_key} from v${instance.version_number} -> v${toVersion.version_number}`,
      previousState: { versionNumber: instance.version_number, state: instance.current_state },
      newState: { versionNumber: toVersion.version_number, state: updated.current_state },
      outboxEventType: 'workflow.instance.migrated',
      outboxPayload: {
        instanceId: instance.id,
        fromVersionNumber: instance.version_number,
        toVersionNumber: toVersion.version_number
      },
      context
    });

    return updated;
  });
}

async function overrideWorkflowInstance({
  pool,
  tenantContext,
  instanceId,
  payload,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const instance = await repo.findInstanceById(client, tenantContext.organizationId, instanceId, {
      forUpdate: true
    });
    if (!instance) {
      throw new NotFoundError('Workflow instance not found.');
    }
    const pinnedVersion = await repo.findVersionById(
      client,
      tenantContext.organizationId,
      instance.workflow_version_id
    );
    const stateSpec = engine.resolveMigrationTargetState({
      toVersion: pinnedVersion,
      instance,
      requestedTargetState: payload.targetState
    });

    const openRequests = await repo.listApprovalRequestsForInstance(
      client,
      tenantContext.organizationId,
      instance.id,
      { cycleNumber: instance.cycle_number, forUpdate: true }
    );
    for (const r of openRequests) {
      if (engine.OPEN_APPROVAL_STATUSES.has(r.status)) {
        await repo.updateApprovalRequest(client, tenantContext.organizationId, r.id, {
          status: 'SKIPPED',
          decision: 'OVERRIDE_APPROVED',
          decisionByUserId: tenantContext.userId,
          decisionReason: payload.reason,
          decidedAt: new Date().toISOString()
        });
      }
    }

    const isTerminal = stateSpec.category === 'TERMINAL_SUCCESS' || stateSpec.isTerminal;
    const updated = await repo.updateInstanceState(
      client,
      tenantContext.organizationId,
      instance.id,
      {
        currentState: stateSpec.key,
        status: isTerminal ? 'COMPLETED' : 'ACTIVE',
        completedAt: isTerminal ? new Date().toISOString() : null,
        updatedBy: tenantContext.userId
      }
    );

    await repo.insertHistoryEvent(client, tenantContext.organizationId, {
      workflowInstanceId: instance.id,
      workflowVersionId: instance.workflow_version_id,
      eventType: 'ADMIN_OVERRIDE',
      actorUserId: tenantContext.userId,
      fromState: instance.current_state,
      toState: stateSpec.key,
      decision: 'OVERRIDE_APPROVED',
      reason: payload.reason,
      comment: payload.comment || null,
      correlationId: context.correlationId
    });

    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_ADMIN_OVERRIDE',
      entityType: 'WORKFLOW_INSTANCE',
      entityId: instance.id,
      summary: `Emergency override applied to workflow ${instance.workflow_key} (${instance.current_state} -> ${stateSpec.key}): ${payload.reason}`,
      previousState: { state: instance.current_state, status: instance.status },
      newState: { state: updated.current_state, status: updated.status },
      outboxEventType: 'workflow.override',
      outboxPayload: {
        instanceId: instance.id,
        targetState: stateSpec.key,
        reason: payload.reason
      },
      context
    });

    return updated;
  });
}

/**
 * Verifies inside PostgreSQL RLS whether a record has passed mandatory workflow approvals
 * before executing a protected business action (fail-closed against direct API bypass).
 */
async function assertRecordTransitionAuthorized(
  client,
  organizationId,
  { entityType, entityId, actionName = 'FINALIZE', requiredStates = ['APPROVED', 'COMPLETED'] }
) {
  const instance = await repo.findLatestInstanceForEntity(
    client,
    organizationId,
    entityType,
    entityId
  );
  const requests = instance
    ? await repo.listApprovalRequestsForInstance(client, organizationId, instance.id, {
        cycleNumber: instance.cycle_number
      })
    : [];

  engine.assertRecordWorkflowGate({ instance, requests, requiredStates, actionName });
  return { authorized: true, instance };
}

async function verifyActionGate({ pool, tenantContext, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const result = await assertRecordTransitionAuthorized(
      client,
      tenantContext.organizationId,
      payload
    );
    await emitWorkflowAuditAndOutbox(client, tenantContext, {
      action: 'WORKFLOW_GATE_VERIFIED',
      entityType: 'WORKFLOW_INSTANCE',
      entityId: result.instance.id,
      summary: `Verified workflow gate for ${payload.entityType}:${payload.entityId} action "${payload.actionName}"`,
      newState: { currentState: result.instance.current_state, status: result.instance.status },
      context
    });
    return {
      authorized: true,
      instanceId: result.instance.id,
      currentState: result.instance.current_state,
      status: result.instance.status
    };
  });
}

module.exports = {
  registerActionHandler,
  listRegisteredActionHandlers,
  listDefinitions,
  getDefinitionDetail,
  createDefinition,
  createVersion,
  publishVersion,
  listAuthorityLimits,
  upsertAuthorityLimit,
  listDelegations,
  createDelegation,
  revokeDelegation,
  listInstances,
  getInstanceDetail,
  startWorkflow,
  transitionWorkflow,
  listApprovalInbox,
  decideApproval,
  delegateApprovalRequest,
  cancelOrWithdrawWorkflow,
  processDueEscalations,
  migrateWorkflowInstance,
  overrideWorkflowInstance,
  assertRecordTransitionAuthorized,
  verifyActionGate
};
