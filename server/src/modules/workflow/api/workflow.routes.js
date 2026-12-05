'use strict';

const {
  API_HEADERS,
  PERMISSIONS,
  cancelWorkflowInstanceSchema,
  createDelegationSchema,
  createWorkflowDefinitionSchema,
  createWorkflowVersionSchema,
  decideApprovalSchema,
  delegateApprovalRequestSchema,
  idempotencyKeySchema,
  migrateWorkflowInstanceSchema,
  overrideWorkflowInstanceSchema,
  startWorkflowInstanceSchema,
  transitionWorkflowInstanceSchema,
  upsertApprovalLimitSchema,
  uuidParamSchema,
  verifyActionGateSchema
} = require('@platform/shared');
const { z } = require('zod');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  computeRequestHash,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError, ValidationError } = require('../../../utils/errors');
const workflowService = require('../application/workflow.service');

const versionParamsSchema = z.object({
  id: z.string().uuid(),
  versionId: z.string().uuid()
});

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool, request) {
  const activePool = pool ?? request?.serverDbPool;
  if (!activePool) {
    throw new ServiceUnavailableError('Database pool is not configured for workflow engine.');
  }
  return activePool;
}

function extractOptionalIdempotency(request, routeSignature) {
  const raw = request.headers[API_HEADERS.IDEMPOTENCY_KEY];
  if (!raw) {
    return { idempotencyKey: null, requestHash: null };
  }
  const parsed = idempotencyKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError('Invalid Idempotency-Key header format.', [
      {
        field: `headers.${API_HEADERS.IDEMPOTENCY_KEY}`,
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: parsed.error.issues[0]?.message || 'Malformed Idempotency-Key.'
      }
    ]);
  }
  return {
    idempotencyKey: parsed.data,
    requestHash: computeRequestHash({ method: 'POST', routeSignature, body: request.body })
  };
}

async function registerWorkflowRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Definitions & Immutable Versioning
  fastify.get(
    '/workflows/definitions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW)
      ]
    },
    async (request, reply) => {
      const definitions = await workflowService.listDefinitions({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { definitions });
    }
  );

  fastify.get(
    '/workflows/definitions/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_DEFINITIONS_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.getDefinitionDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        definitionId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/definitions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_DEFINITIONS_MANAGE),
        validateRequest({ body: createWorkflowDefinitionSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.createDefinition({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/definitions/:id/versions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_DEFINITIONS_MANAGE),
        validateRequest({ params: uuidParamSchema, body: createWorkflowVersionSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.createVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        definitionId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/definitions/:id/versions/:versionId/publish',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_DEFINITIONS_PUBLISH),
        validateRequest({ params: versionParamsSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.publishVersion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        definitionId: request.params.id,
        versionId: request.params.versionId,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 2. Approval Authority Limits & Delegations
  fastify.get(
    '/workflows/limits',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_VIEW)
      ]
    },
    async (request, reply) => {
      const limits = await workflowService.listAuthorityLimits({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { limits });
    }
  );

  fastify.post(
    '/workflows/limits',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_LIMITS_MANAGE),
        validateRequest({ body: upsertApprovalLimitSchema })
      ]
    },
    async (request, reply) => {
      const limit = await workflowService.upsertAuthorityLimit({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { limit });
    }
  );

  fastify.get(
    '/workflows/delegations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_VIEW)
      ]
    },
    async (request, reply) => {
      const delegations = await workflowService.listDelegations({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { delegations });
    }
  );

  fastify.post(
    '/workflows/delegations',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE),
        validateRequest({ body: createDelegationSchema })
      ]
    },
    async (request, reply) => {
      const delegation = await workflowService.createDelegation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, { delegation });
    }
  );

  fastify.post(
    '/workflows/delegations/:id/revoke',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const delegation = await workflowService.revokeDelegation({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        delegationId: request.params.id,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { delegation });
    }
  );

  // 3. Workflow Instances & Lifecycle Operations
  fastify.get(
    '/workflows/instances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_VIEW)
      ]
    },
    async (request, reply) => {
      const instances = await workflowService.listInstances({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { instances });
    }
  );

  fastify.get(
    '/workflows/instances/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const detail = await workflowService.getInstanceDetail({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        instanceId: request.params.id
      });
      reply.header('ETag', detail.etag);
      return sendSuccess(reply, request, detail);
    }
  );

  fastify.post(
    '/workflows/instances',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_START),
        validateRequest({ body: startWorkflowInstanceSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.startWorkflow({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/instances/:id/transition',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_TRANSITION),
        validateRequest({ params: uuidParamSchema, body: transitionWorkflowInstanceSchema })
      ]
    },
    async (request, reply) => {
      const { idempotencyKey, requestHash } = extractOptionalIdempotency(
        request,
        `POST:/workflows/instances/${request.params.id}/transition`
      );
      const result = await workflowService.transitionWorkflow({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        instanceId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH] || null,
        idempotencyKey,
        requestHash,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/instances/:id/cancel',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_VIEW),
        validateRequest({ params: uuidParamSchema, body: cancelWorkflowInstanceSchema })
      ]
    },
    async (request, reply) => {
      const instance = await workflowService.cancelOrWithdrawWorkflow({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        instanceId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { instance });
    }
  );

  fastify.post(
    '/workflows/instances/:id/migrate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_MIGRATE),
        validateRequest({ params: uuidParamSchema, body: migrateWorkflowInstanceSchema })
      ]
    },
    async (request, reply) => {
      const instance = await workflowService.migrateWorkflowInstance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        instanceId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { instance });
    }
  );

  fastify.post(
    '/workflows/instances/:id/override',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_OVERRIDE),
        validateRequest({ params: uuidParamSchema, body: overrideWorkflowInstanceSchema })
      ]
    },
    async (request, reply) => {
      const instance = await workflowService.overrideWorkflowInstance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        instanceId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { instance });
    }
  );

  // 4. Approval Inbox, Decisions, Direct Delegation & SLA Escalation
  fastify.get(
    '/workflows/approvals',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_VIEW)
      ]
    },
    async (request, reply) => {
      const approvals = await workflowService.listApprovalInbox({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, { approvals });
    }
  );

  fastify.post(
    '/workflows/approvals/:id/decide',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_DECIDE),
        validateRequest({ params: uuidParamSchema, body: decideApprovalSchema })
      ]
    },
    async (request, reply) => {
      const { idempotencyKey, requestHash } = extractOptionalIdempotency(
        request,
        `POST:/workflows/approvals/${request.params.id}/decide`
      );
      const result = await workflowService.decideApproval({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache: tenantCache ?? request.tenantCache ?? null,
        requestId: request.params.id,
        payload: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH] || null,
        idempotencyKey,
        requestHash,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/workflows/approvals/:id/delegate',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_DELEGATE),
        validateRequest({ params: uuidParamSchema, body: delegateApprovalRequestSchema })
      ]
    },
    async (request, reply) => {
      const approvalRequest = await workflowService.delegateApprovalRequest({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        requestId: request.params.id,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, { approvalRequest });
    }
  );

  fastify.post(
    '/workflows/escalations/process',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_APPROVALS_ESCALATE)
      ]
    },
    async (request, reply) => {
      const result = await workflowService.processDueEscalations({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        asOfIso: request.body?.asOfIso || null,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 5. Protected Record Action Gate Verification (Non-Bypass Proof / Downstream Guard)
  fastify.post(
    '/workflows/gate/verify',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.WORKFLOW_INSTANCES_VIEW),
        validateRequest({ body: verifyActionGateSchema })
      ]
    },
    async (request, reply) => {
      const result = await workflowService.verifyActionGate({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        payload: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );
}

module.exports = { registerWorkflowRoutes };
