'use strict';

const { ERROR_CODES, HTTP_STATUS } = require('@platform/shared');
const { AppError, BusinessRuleError, ForbiddenError } = require('../../../utils/errors');
const { evaluateConditionTree, resolveSafeFieldPath } = require('./conditionEngine');

const OPEN_INSTANCE_STATUSES = new Set(['ACTIVE', 'PENDING_APPROVAL', 'RETURNED']);
const OPEN_APPROVAL_STATUSES = new Set(['PENDING', 'WAITING']);

function roundMoney4(num) {
  return Math.round(Number(num) * 10000) / 10000;
}

/**
 * Converts a monetary amount into a comparable currency using an explicit deterministic rate
 * so amount thresholds operate accurately across currencies while recording audit metadata.
 *
 * @param {{
 *   amount: number | null | undefined,
 *   currency?: string,
 *   exchangeRateToBase?: number,
 *   baseCurrency?: string,
 *   thresholdCurrency?: string
 * }} input
 * @returns {{
 *   sourceAmount: number | null,
 *   sourceCurrency: string,
 *   normalizedAmount: number | null,
 *   baseCurrency: string,
 *   exchangeRateUsed: number
 * }}
 */
function normalizeWorkflowAmount({
  amount,
  currency = 'USD',
  exchangeRateToBase = 1,
  baseCurrency = 'USD'
}) {
  const sourceCurrency = String(currency || 'USD').toUpperCase();
  const targetBaseCurrency = String(baseCurrency || sourceCurrency).toUpperCase();

  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return {
      sourceAmount: null,
      sourceCurrency,
      normalizedAmount: null,
      baseCurrency: targetBaseCurrency,
      exchangeRateUsed: 1
    };
  }

  const numericAmount = roundMoney4(Number(amount));
  const rate = sourceCurrency === targetBaseCurrency ? 1 : Number(exchangeRateToBase || 1);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new BusinessRuleError(
      'Exchange rate must be a positive finite number for multi-currency approval routing.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  return {
    sourceAmount: numericAmount,
    sourceCurrency,
    normalizedAmount: roundMoney4(numericAmount * rate),
    baseCurrency: targetBaseCurrency,
    exchangeRateUsed: rate
  };
}

/**
 * Matches applicable approval rules against normalized monetary bounds and declarative conditions.
 *
 * @param {{
 *   rules: Array<object>,
 *   preferredRuleKey?: string | null,
 *   transitionKey?: string | null,
 *   amount?: number | null,
 *   normalizedAmount?: number | null,
 *   context: object
 * }} input
 */
function selectMatchingApprovalRules({
  rules,
  preferredRuleKey = null,
  transitionKey = null,
  amount = null,
  normalizedAmount = null,
  context = {}
}) {
  const effectiveAmount = normalizedAmount ?? amount;

  const candidates = (rules || []).filter((rule) => {
    if (preferredRuleKey && rule.ruleKey !== preferredRuleKey) {
      if (transitionKey && rule.targetTransitionKey !== transitionKey) {
        return false;
      }
      if (!transitionKey) {
        return false;
      }
    }
    if (
      !preferredRuleKey &&
      transitionKey &&
      rule.targetTransitionKey &&
      rule.targetTransitionKey !== transitionKey
    ) {
      return false;
    }

    if (rule.minAmount !== null && rule.minAmount !== undefined) {
      if (
        effectiveAmount === null ||
        effectiveAmount === undefined ||
        effectiveAmount < Number(rule.minAmount)
      ) {
        return false;
      }
    }
    if (rule.maxAmount !== null && rule.maxAmount !== undefined) {
      if (
        effectiveAmount === null ||
        effectiveAmount === undefined ||
        effectiveAmount > Number(rule.maxAmount)
      ) {
        return false;
      }
    }

    return evaluateConditionTree(rule.condition, context);
  });

  return candidates;
}

/**
 * Resolves approval rule steps into ordered, concrete request blueprints ready to persist.
 *
 * @param {{
 *   rule: object,
 *   recordContext: object,
 *   initiatorUserId: string,
 *   defaultSlaHours?: number | null,
 *   nowDate?: Date
 * }} input
 */
function buildApprovalStepBlueprints({
  rule,
  recordContext = {},
  initiatorUserId,
  defaultSlaHours = 48,
  nowDate = new Date()
}) {
  const mode = String(rule.approvalMode || 'SEQUENTIAL').toUpperCase();
  const steps = (rule.steps || [])
    .slice()
    .sort((a, b) => (a.levelNumber || 1) - (b.levelNumber || 1));

  const distinctLevels = Array.from(new Set(steps.map((s) => s.levelNumber || 1))).sort(
    (a, b) => a - b
  );
  const firstLevel = distinctLevels[0] || 1;

  let effectiveQuorum = 1;
  if (mode === 'MAJORITY') {
    effectiveQuorum = Math.floor(steps.length / 2) + 1;
  } else if (mode === 'QUORUM') {
    effectiveQuorum = Math.max(1, Math.min(Number(rule.quorumRequired || 1), steps.length));
  } else if (mode === 'PARALLEL') {
    effectiveQuorum = steps.length;
  }

  return steps.map((step, index) => {
    const levelNumber = step.levelNumber || 1;
    const isInitialActive =
      mode === 'PARALLEL' || mode === 'QUORUM' || mode === 'MAJORITY' || levelNumber === firstLevel;

    let assignedType = step.assignmentType || 'ROLE';
    let assignedUserId = step.userId || null;
    let assignedRoleCode = step.roleCode || null;

    if (step.assignmentType === 'DYNAMIC_PATH' && step.dynamicPath) {
      const resolvedVal = resolveSafeFieldPath(recordContext, step.dynamicPath);
      if (typeof resolvedVal === 'string' && resolvedVal.length >= 32) {
        assignedType = 'USER';
        assignedUserId = resolvedVal;
      } else if (resolvedVal && typeof resolvedVal === 'string') {
        assignedType = 'ROLE';
        assignedRoleCode = resolvedVal;
      }
    } else if (step.assignmentType === 'MANAGER_CHAIN') {
      assignedType = 'ROLE';
      const resolvedManagerId = resolveSafeFieldPath(recordContext, 'managerUserId');
      if (
        levelNumber === firstLevel &&
        typeof resolvedManagerId === 'string' &&
        resolvedManagerId !== initiatorUserId
      ) {
        assignedType = 'USER';
        assignedUserId = resolvedManagerId;
      }
    }

    const slaHours = step.slaHours || defaultSlaHours || null;
    const dueAt =
      isInitialActive && slaHours
        ? new Date(nowDate.getTime() + Number(slaHours) * 3600 * 1000).toISOString()
        : null;

    return {
      ruleKey: rule.ruleKey,
      stepKey: step.stepKey,
      stepOrder: index + 1,
      levelNumber,
      approvalMode: mode,
      quorumRequired: effectiveQuorum,
      assignedType,
      assignedUserId,
      assignedRoleCode,
      requiredPermission: step.requiredPermission || 'workflow.approvals.decide',
      thresholdAmount: step.requiredAuthorityAmount ?? rule.minAmount ?? null,
      thresholdCurrency: rule.thresholdCurrency || 'USD',
      escalateToRoleCode: step.escalateToRoleCode || null,
      escalateToUserId: step.escalateToUserId || null,
      timeoutAction: step.timeoutAction || 'ESCALATE',
      status: isInitialActive ? 'PENDING' : 'WAITING',
      dueAt
    };
  });
}

/**
 * Enforces Maker-Checker (`maker != approver`) and duplicate-level approval rules.
 *
 * @param {{
 *   instance: object,
 *   version: object,
 *   actorUserId: string,
 *   currentRequest: object,
 *   cycleRequests: Array<object>
 * }} input
 */
function assertMakerCheckerAndNoDuplicate({
  instance,
  version,
  actorUserId,
  currentRequest,
  cycleRequests = []
}) {
  const enforceMakerChecker = version?.enforce_maker_checker !== false;
  const allowDuplicate = Boolean(version?.allow_duplicate_approver);

  if (enforceMakerChecker) {
    const contextData = instance?.context_data || {};
    const makerIds = new Set(
      [
        instance?.initiator_user_id,
        instance?.created_by,
        contextData.requesterUserId,
        contextData.creatorUserId,
        contextData.submitterUserId
      ].filter(Boolean)
    );

    if (makerIds.has(actorUserId)) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.SOD_VIOLATION,
        message:
          'Self-approval denied: maker-checker segregation forbids the creator or requester from approving their own workflow.'
      });
    }
  }

  if (!allowDuplicate) {
    const alreadyDecidedByActor = cycleRequests.find(
      (req) =>
        req.id !== currentRequest.id &&
        req.decision_by_user_id === actorUserId &&
        req.decision === 'APPROVED' &&
        (req.level_number !== currentRequest.level_number ||
          currentRequest.approval_mode === 'PARALLEL' ||
          currentRequest.approval_mode === 'QUORUM' ||
          currentRequest.approval_mode === 'MAJORITY')
    );

    if (alreadyDecidedByActor) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.SOD_VIOLATION,
        message:
          'Duplicate approval prevented: the same user cannot satisfy multiple independent approval steps in the same cycle.'
      });
    }
  }
}

/**
 * Evaluates configured monetary approval authority limits against the actor's roles/user ID.
 * If matching caps exist for the scope/entity, requires at least one limit covering `amount`.
 *
 * @param {{
 *   limits: Array<object>,
 *   actorUserId: string,
 *   actorRoleCodes: Array<string>,
 *   entityType: string,
 *   companyId?: string | null,
 *   branchId?: string | null,
 *   departmentId?: string | null,
 *   amount: number | null
 * }} input
 */
function assertApprovalAuthorityLimit({
  limits = [],
  actorUserId,
  actorRoleCodes = [],
  entityType,
  companyId = null,
  branchId = null,
  departmentId = null,
  amount = null
}) {
  if (amount === null || amount === undefined) {
    return true;
  }
  const numericAmount = Number(amount);
  const roleSet = new Set(actorRoleCodes || []);

  const relevantLimits = limits.filter((lim) => {
    if (lim.status !== 'ACTIVE') return false;
    if (lim.entity_type !== 'ALL' && lim.entity_type !== entityType) return false;
    if (lim.company_id && lim.company_id !== companyId) return false;
    if (lim.branch_id && lim.branch_id !== branchId) return false;
    if (lim.department_id && lim.department_id !== departmentId) return false;

    if (lim.subject_type === 'USER') return lim.user_id === actorUserId;
    if (lim.subject_type === 'ROLE') return roleSet.has(lim.role_code);
    return false;
  });

  if (relevantLimits.length === 0) {
    return true;
  }

  const userSpecific = relevantLimits.filter((l) => l.subject_type === 'USER');
  const effectivePool = userSpecific.length > 0 ? userSpecific : relevantLimits;
  const maxAllowed = Math.max(...effectivePool.map((l) => Number(l.max_amount)));

  if (numericAmount > maxAllowed) {
    throw new ForbiddenError(
      `Approval amount (${numericAmount}) exceeds configured authority limit (${maxAllowed}).`,
      ERROR_CODES.FORBIDDEN
    );
  }

  return true;
}

/**
 * Verifies time-bounded delegation validity without permitting escalation above delegator limits.
 *
 * @param {{
 *   delegation: object,
 *   entityType: string,
 *   amount?: number | null,
 *   companyId?: string | null,
 *   branchId?: string | null,
 *   departmentId?: string | null,
 *   nowDate?: Date
 * }} input
 */
function isDelegationEligible({
  delegation,
  entityType,
  amount = null,
  companyId = null,
  branchId = null,
  departmentId = null,
  nowDate = new Date()
}) {
  if (!delegation || delegation.status !== 'ACTIVE') return false;
  const nowMs = nowDate.getTime();
  const startMs = new Date(delegation.starts_at).getTime();
  const endMs = new Date(delegation.ends_at).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || nowMs < startMs || nowMs >= endMs) {
    return false;
  }

  const entityTypes = Array.isArray(delegation.entity_types) ? delegation.entity_types : [];
  if (entityTypes.length > 0 && !entityTypes.includes(entityType)) {
    return false;
  }

  if (
    delegation.scope_type === 'COMPANY' &&
    delegation.scope_id &&
    delegation.scope_id !== companyId
  ) {
    return false;
  }
  if (
    delegation.scope_type === 'BRANCH' &&
    delegation.scope_id &&
    delegation.scope_id !== branchId
  ) {
    return false;
  }
  if (
    delegation.scope_type === 'DEPARTMENT' &&
    delegation.scope_id &&
    delegation.scope_id !== departmentId
  ) {
    return false;
  }

  if (
    delegation.max_amount !== null &&
    delegation.max_amount !== undefined &&
    amount !== null &&
    amount !== undefined &&
    Number(amount) > Number(delegation.max_amount)
  ) {
    return false;
  }

  return true;
}

/**
 * Evaluates collective outcome of an approval rule cycle after applying a single decision.
 *
 * @param {{
 *   requests: Array<object>,
 *   decidedRequest: object,
 *   decision: 'APPROVE' | 'REJECT' | 'RETURN',
 *   rule: object | null
 * }} input
 * @returns {{
 *   cycleOutcome: 'IN_PROGRESS' | 'APPROVED' | 'REJECTED' | 'RETURNED',
 *   activateRequestIds: string[],
 *   cancelRequestIds: string[],
 *   skipRequestIds: string[],
 *   nextState: string | null
 * }}
 */
function evaluateApprovalCycleDecision({ requests, decidedRequest, decision, rule }) {
  const siblings = (requests || []).map((r) =>
    r.id === decidedRequest.id
      ? {
          ...r,
          status:
            decision === 'APPROVE' ? 'APPROVED' : decision === 'REJECT' ? 'REJECTED' : 'RETURNED'
        }
      : r
  );

  const cancelRequestIds = siblings
    .filter((r) => r.id !== decidedRequest.id && OPEN_APPROVAL_STATUSES.has(r.status))
    .map((r) => r.id);

  if (decision === 'REJECT') {
    return {
      cycleOutcome: 'REJECTED',
      activateRequestIds: [],
      cancelRequestIds,
      skipRequestIds: [],
      nextState: rule?.rejectedNextState || 'REJECTED'
    };
  }

  if (decision === 'RETURN') {
    return {
      cycleOutcome: 'RETURNED',
      activateRequestIds: [],
      cancelRequestIds,
      skipRequestIds: [],
      nextState: rule?.returnedNextState || 'RETURNED'
    };
  }

  const mode = String(decidedRequest.approval_mode || 'SEQUENTIAL').toUpperCase();
  if (mode === 'QUORUM' || mode === 'MAJORITY') {
    const approvedCount = siblings.filter((r) => r.status === 'APPROVED').length;
    const required = Math.max(1, Number(decidedRequest.quorum_required || 1));
    if (approvedCount >= required) {
      return {
        cycleOutcome: 'APPROVED',
        activateRequestIds: [],
        cancelRequestIds: [],
        skipRequestIds: siblings
          .filter((r) => r.id !== decidedRequest.id && OPEN_APPROVAL_STATUSES.has(r.status))
          .map((r) => r.id),
        nextState: rule?.approvedNextState || 'APPROVED'
      };
    }
    return {
      cycleOutcome: 'IN_PROGRESS',
      activateRequestIds: [],
      cancelRequestIds: [],
      skipRequestIds: [],
      nextState: null
    };
  }

  if (mode === 'PARALLEL') {
    const remainingOpen = siblings.filter((r) => OPEN_APPROVAL_STATUSES.has(r.status));
    if (remainingOpen.length === 0) {
      return {
        cycleOutcome: 'APPROVED',
        activateRequestIds: [],
        cancelRequestIds: [],
        skipRequestIds: [],
        nextState: rule?.approvedNextState || 'APPROVED'
      };
    }
    return {
      cycleOutcome: 'IN_PROGRESS',
      activateRequestIds: [],
      cancelRequestIds: [],
      skipRequestIds: [],
      nextState: null
    };
  }

  // SINGLE or SEQUENTIAL: check if current level is fully approved
  const currentLevel = decidedRequest.level_number || 1;
  const openInCurrentLevel = siblings.filter(
    (r) => (r.level_number || 1) === currentLevel && OPEN_APPROVAL_STATUSES.has(r.status)
  );
  if (openInCurrentLevel.length > 0) {
    return {
      cycleOutcome: 'IN_PROGRESS',
      activateRequestIds: [],
      cancelRequestIds: [],
      skipRequestIds: [],
      nextState: null
    };
  }

  const higherWaiting = siblings
    .filter((r) => (r.level_number || 1) > currentLevel && r.status === 'WAITING')
    .sort((a, b) => (a.level_number || 1) - (b.level_number || 1));

  if (higherWaiting.length > 0) {
    const nextLevel = higherWaiting[0].level_number;
    const activateRequestIds = higherWaiting
      .filter((r) => r.level_number === nextLevel)
      .map((r) => r.id);

    return {
      cycleOutcome: 'IN_PROGRESS',
      activateRequestIds,
      cancelRequestIds: [],
      skipRequestIds: [],
      nextState: null
    };
  }

  return {
    cycleOutcome: 'APPROVED',
    activateRequestIds: [],
    cancelRequestIds: [],
    skipRequestIds: [],
    nextState: rule?.approvedNextState || 'APPROVED'
  };
}

/**
 * Verifies whether a business action or API transition is allowed against the active workflow.
 * Fails closed (`422 WORKFLOW_REQUIRED`) when approval gates are unsatisfied or unapproved.
 *
 * @param {{
 *   instance: object | null,
 *   requests?: Array<object>,
 *   requiredStates?: string[],
 *   actionName?: string
 * }} input
 */
function assertRecordWorkflowGate({
  instance,
  requests = [],
  requiredStates = ['APPROVED', 'COMPLETED'],
  actionName = 'FINALIZE'
}) {
  if (!instance) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.WORKFLOW_REQUIRED,
      message: `Direct action "${actionName}" blocked: no workflow approval record exists for this entity.`
    });
  }

  const allowedStates = new Set((requiredStates || []).map((s) => String(s).toUpperCase()));
  const currentState = String(instance.current_state || '').toUpperCase();

  if (!allowedStates.has(currentState)) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.WORKFLOW_REQUIRED,
      message: `Direct action "${actionName}" blocked: record workflow is in state "${currentState}" (requires ${Array.from(allowedStates).join(', ')}).`
    });
  }

  const currentCycleOpen = (requests || []).filter(
    (r) =>
      r.cycle_number === instance.cycle_number &&
      (r.status === 'PENDING' || r.status === 'WAITING' || r.status === 'REJECTED')
  );

  if (
    currentCycleOpen.length > 0 ||
    instance.status === 'PENDING_APPROVAL' ||
    instance.status === 'REJECTED'
  ) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.WORKFLOW_REQUIRED,
      message: `Direct action "${actionName}" blocked: required workflow approvals are unsatisfied or rejected.`
    });
  }

  return true;
}

/**
 * Validates compatibility when migrating a running workflow instance to another version.
 */
function resolveMigrationTargetState({ toVersion, instance, requestedTargetState }) {
  const states = Array.isArray(toVersion?.states) ? toVersion.states : [];
  const stateMap = new Map(states.map((s) => [String(s.key).toUpperCase(), s]));
  const desiredState = String(requestedTargetState || instance.current_state).toUpperCase();

  if (!stateMap.has(desiredState)) {
    throw new BusinessRuleError(
      `Target state "${desiredState}" does not exist in workflow version v${toVersion.version_number}.`,
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  return stateMap.get(desiredState);
}

module.exports = {
  OPEN_INSTANCE_STATUSES,
  OPEN_APPROVAL_STATUSES,
  roundMoney4,
  normalizeWorkflowAmount,
  selectMatchingApprovalRules,
  buildApprovalStepBlueprints,
  assertMakerCheckerAndNoDuplicate,
  assertApprovalAuthorityLimit,
  isDelegationEligible,
  evaluateApprovalCycleDecision,
  assertRecordWorkflowGate,
  resolveMigrationTargetState
};
