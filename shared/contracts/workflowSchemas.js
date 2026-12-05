'use strict';

const { z } = require('zod');

const WORKFLOW_ENTITY_TYPES = Object.freeze([
  'PURCHASE_ORDER',
  'PURCHASE_REQUEST',
  'JOURNAL_ENTRY',
  'PAYMENT',
  'SALES_ORDER',
  'INVOICE',
  'EXPENSE_CLAIM',
  'STOCK_ADJUSTMENT',
  'SUPPLIER',
  'CUSTOMER',
  'PRODUCT',
  'DOCUMENT',
  'CONTRACT',
  'BUDGET',
  'CUSTOM_ENTITY'
]);

const WORKFLOW_DEFINITION_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  SUSPENDED: 'SUSPENDED',
  ARCHIVED: 'ARCHIVED'
});

const WORKFLOW_VERSION_STATUSES = Object.freeze({
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  RETIRED: 'RETIRED'
});

const WORKFLOW_INSTANCE_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  RETURNED: 'RETURNED',
  COMPLETED: 'COMPLETED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
  WITHDRAWN: 'WITHDRAWN',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED'
});

const APPROVAL_REQUEST_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  WAITING: 'WAITING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  RETURNED: 'RETURNED',
  DELEGATED: 'DELEGATED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
  SKIPPED: 'SKIPPED',
  WITHDRAWN: 'WITHDRAWN'
});

const APPROVAL_MODES = Object.freeze(['SINGLE', 'SEQUENTIAL', 'PARALLEL', 'QUORUM', 'MAJORITY']);

const APPROVAL_ASSIGNMENT_TYPES = Object.freeze(['USER', 'ROLE', 'MANAGER_CHAIN', 'DYNAMIC_PATH']);

const TIMEOUT_ACTIONS = Object.freeze(['ESCALATE', 'AUTO_RETURN', 'AUTO_CANCEL', 'MARK_EXPIRED']);

const CONDITION_OPERATORS = Object.freeze([
  '=',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
  'IN',
  'NOT_IN',
  'CONTAINS',
  'NOT_CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH',
  'IS_NULL',
  'IS_NOT_NULL',
  'BETWEEN'
]);

const SAFE_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_.]{0,80}$/;

const conditionLeafSchema = z.object({
  field: z
    .string()
    .trim()
    .regex(SAFE_IDENTIFIER_RE, 'Condition field path must be a safe alphanumeric dot path.'),
  operator: z.enum(CONDITION_OPERATORS),
  value: z.unknown().optional(),
  valueTo: z.unknown().optional()
});

const workflowConditionSchema = z.lazy(() =>
  z.union([
    conditionLeafSchema,
    z.object({
      combinator: z.enum(['AND', 'OR', 'NOT']),
      rules: z.array(workflowConditionSchema).min(1).max(30)
    })
  ])
);

const workflowStateSchema = z.object({
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9_]{1,48}$/),
  label: z.string().trim().min(1).max(100),
  category: z
    .enum([
      'INITIAL',
      'INTERMEDIATE',
      'APPROVAL',
      'RETURNED',
      'TERMINAL_SUCCESS',
      'TERMINAL_NEGATIVE'
    ])
    .default('INTERMEDIATE'),
  isTerminal: z.boolean().default(false),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  editableByInitiator: z.boolean().default(false)
});

const workflowTransitionSchema = z.object({
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,60}$/),
  label: z.string().trim().min(1).max(120),
  fromState: z.string().trim().toUpperCase(),
  toState: z.string().trim().toUpperCase(),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  requiresApproval: z.boolean().default(false),
  approvalRuleKey: z.string().trim().max(80).nullable().optional(),
  condition: workflowConditionSchema.nullable().optional(),
  emitActions: z
    .array(
      z.object({
        actionType: z.string().trim().min(1).max(64),
        targetModule: z.string().trim().min(1).max(64).default('workflow'),
        config: z.record(z.string(), z.unknown()).default({})
      })
    )
    .default([])
});

const approvalStepSpecSchema = z.object({
  stepKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,60}$/),
  levelNumber: z.coerce.number().int().min(1).max(20).default(1),
  assignmentType: z.enum(APPROVAL_ASSIGNMENT_TYPES).default('ROLE'),
  userId: z.string().uuid().nullable().optional(),
  roleCode: z.string().trim().max(80).nullable().optional(),
  dynamicPath: z.string().trim().max(120).nullable().optional(),
  requiredPermission: z.string().trim().max(120).nullable().optional(),
  requiredAuthorityAmount: z.coerce.number().min(0).nullable().optional(),
  slaHours: z.coerce.number().min(0.01).max(8760).nullable().optional(),
  timeoutAction: z.enum(TIMEOUT_ACTIONS).default('ESCALATE'),
  escalateToRoleCode: z.string().trim().max(80).nullable().optional(),
  escalateToUserId: z.string().uuid().nullable().optional()
});

const approvalRuleSpecSchema = z.object({
  ruleKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,60}$/),
  name: z.string().trim().min(1).max(140),
  targetTransitionKey: z.string().trim().max(64).nullable().optional(),
  approvalMode: z.enum(APPROVAL_MODES).default('SEQUENTIAL'),
  quorumRequired: z.coerce.number().int().min(1).max(50).nullable().optional(),
  minAmount: z.coerce.number().min(0).nullable().optional(),
  maxAmount: z.coerce.number().min(0).nullable().optional(),
  thresholdCurrency: z.string().trim().toUpperCase().length(3).default('USD'),
  condition: workflowConditionSchema.nullable().optional(),
  approvedNextState: z.string().trim().toUpperCase().default('APPROVED'),
  rejectedNextState: z.string().trim().toUpperCase().default('REJECTED'),
  returnedNextState: z.string().trim().toUpperCase().default('RETURNED'),
  requireCommentOnReject: z.boolean().default(true),
  allowAutoApprove: z.boolean().default(false),
  autoApproveCondition: workflowConditionSchema.nullable().optional(),
  steps: z.array(approvalStepSpecSchema).min(1).max(25)
});

const createWorkflowDefinitionSchema = z.object({
  workflowKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z][a-z0-9_]{1,70}$/),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).nullable().optional(),
  entityType: z.enum(WORKFLOW_ENTITY_TYPES),
  initialState: z.string().trim().toUpperCase().default('DRAFT'),
  states: z.array(workflowStateSchema).min(2).max(40),
  transitions: z.array(workflowTransitionSchema).min(1).max(100),
  approvalRules: z.array(approvalRuleSpecSchema).default([]),
  triggerConfig: z.record(z.string(), z.unknown()).default({}),
  slaPolicy: z
    .object({
      defaultSlaHours: z.coerce.number().min(0.01).max(8760).optional(),
      allowWithdrawalStates: z
        .array(z.string().trim().toUpperCase())
        .default(['DRAFT', 'SUBMITTED', 'PENDING_APPROVAL'])
    })
    .default({}),
  enforceMakerChecker: z.boolean().default(true),
  allowDuplicateApprover: z.boolean().default(false),
  publishImmediately: z.boolean().default(false)
});

const createWorkflowVersionSchema = z.object({
  initialState: z.string().trim().toUpperCase().default('DRAFT'),
  states: z.array(workflowStateSchema).min(2).max(40),
  transitions: z.array(workflowTransitionSchema).min(1).max(100),
  approvalRules: z.array(approvalRuleSpecSchema).default([]),
  triggerConfig: z.record(z.string(), z.unknown()).default({}),
  slaPolicy: z
    .object({
      defaultSlaHours: z.coerce.number().min(0.01).max(8760).optional(),
      allowWithdrawalStates: z
        .array(z.string().trim().toUpperCase())
        .default(['DRAFT', 'SUBMITTED', 'PENDING_APPROVAL'])
    })
    .default({}),
  enforceMakerChecker: z.boolean().default(true),
  allowDuplicateApprover: z.boolean().default(false),
  changeNote: z.string().trim().max(500).nullable().optional(),
  publishImmediately: z.boolean().default(false)
});

const startWorkflowInstanceSchema = z.object({
  workflowKey: z.string().trim().toLowerCase().max(80).optional(),
  entityType: z.enum(WORKFLOW_ENTITY_TYPES),
  entityId: z.string().uuid(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  title: z.string().trim().max(240).nullable().optional(),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  amount: z.coerce.number().min(0).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default('USD'),
  exchangeRateToBase: z.coerce.number().positive().max(1000000).default(1),
  baseCurrency: z.string().trim().toUpperCase().length(3).default('USD'),
  contextData: z.record(z.string(), z.unknown()).default({}),
  autoTransitionKey: z.string().trim().toLowerCase().max(64).optional()
});

const transitionWorkflowInstanceSchema = z.object({
  transitionKey: z.string().trim().toLowerCase().max(64),
  reason: z.string().trim().max(500).nullable().optional(),
  comment: z.string().trim().max(1000).nullable().optional(),
  contextPatch: z.record(z.string(), z.unknown()).default({}),
  amount: z.coerce.number().min(0).optional(),
  currency: z.string().trim().toUpperCase().length(3).optional(),
  exchangeRateToBase: z.coerce.number().positive().max(1000000).optional()
});

const cancelWorkflowInstanceSchema = z.object({
  mode: z.enum(['CANCEL', 'WITHDRAW']).default('CANCEL'),
  reason: z.string().trim().min(3).max(500)
});

const migrateWorkflowInstanceSchema = z.object({
  targetVersionId: z.string().uuid(),
  targetState: z.string().trim().toUpperCase().max(64).optional(),
  reason: z.string().trim().min(3).max(500)
});

const decideApprovalSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'RETURN']).default('APPROVE'),
  reason: z.string().trim().max(500).nullable().optional(),
  comment: z.string().trim().max(1500).nullable().optional(),
  evidenceDocumentIds: z.array(z.string().uuid()).max(20).default([])
});

const delegateApprovalRequestSchema = z.object({
  delegateUserId: z.string().uuid(),
  reason: z.string().trim().min(3).max(400)
});

const createDelegationSchema = z.object({
  delegatorUserId: z.string().uuid().optional(),
  delegateUserId: z.string().uuid(),
  scopeType: z.enum(['ORGANIZATION', 'COMPANY', 'BRANCH', 'DEPARTMENT']).default('ORGANIZATION'),
  scopeId: z.string().uuid().nullable().optional(),
  entityTypes: z.array(z.enum(WORKFLOW_ENTITY_TYPES)).default([]),
  maxAmount: z.coerce.number().min(0).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default('USD'),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  reason: z.string().trim().min(3).max(400)
});

const upsertApprovalLimitSchema = z.object({
  subjectType: z.enum(['USER', 'ROLE']),
  userId: z.string().uuid().nullable().optional(),
  roleCode: z.string().trim().max(80).nullable().optional(),
  entityType: z.string().trim().toUpperCase().max(48).default('ALL'),
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default('USD'),
  maxAmount: z.coerce.number().min(0),
  status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE')
});

const overrideWorkflowInstanceSchema = z.object({
  targetState: z.string().trim().toUpperCase().min(1).max(64),
  reason: z.string().trim().min(5).max(500),
  comment: z.string().trim().max(1000).nullable().optional()
});

const verifyActionGateSchema = z.object({
  entityType: z.enum(WORKFLOW_ENTITY_TYPES),
  entityId: z.string().uuid(),
  actionName: z.string().trim().min(1).max(80),
  requiredStates: z.array(z.string().trim().toUpperCase()).min(1).default(['APPROVED', 'COMPLETED'])
});

module.exports = {
  WORKFLOW_ENTITY_TYPES,
  WORKFLOW_DEFINITION_STATUSES,
  WORKFLOW_VERSION_STATUSES,
  WORKFLOW_INSTANCE_STATUSES,
  APPROVAL_REQUEST_STATUSES,
  APPROVAL_MODES,
  APPROVAL_ASSIGNMENT_TYPES,
  TIMEOUT_ACTIONS,
  CONDITION_OPERATORS,
  workflowConditionSchema,
  workflowStateSchema,
  workflowTransitionSchema,
  approvalStepSpecSchema,
  approvalRuleSpecSchema,
  createWorkflowDefinitionSchema,
  createWorkflowVersionSchema,
  startWorkflowInstanceSchema,
  transitionWorkflowInstanceSchema,
  cancelWorkflowInstanceSchema,
  migrateWorkflowInstanceSchema,
  decideApprovalSchema,
  delegateApprovalRequestSchema,
  createDelegationSchema,
  upsertApprovalLimitSchema,
  overrideWorkflowInstanceSchema,
  verifyActionGateSchema
};
