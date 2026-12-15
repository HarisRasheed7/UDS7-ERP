'use strict';

const {
  accountingListQuerySchema,
  createGlJournalSchema,
  executePostingRuleSchema,
  journalTransitionSchema,
  reverseGlJournalSchema,
  updateGlDraftJournalSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const { formatEtag, parseIfMatchHeader } = require('../../../utils/concurrency');
const {
  authenticateRequest,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const glService = require('../application/accounting.service');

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
    throw new ServiceUnavailableError('Database pool is not configured for Accounting.');
  }
  return activePool;
}

function extractExpectedVersion(request) {
  if (request.body && request.body.expectedVersion !== undefined) {
    return request.body.expectedVersion;
  }
  const ifMatch = request.headers && request.headers['if-match'];
  return ifMatch ? parseIfMatchHeader(ifMatch) : undefined;
}

function extractIdempotencyKey(request) {
  const headerVal = request.headers && request.headers['idempotency-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  return request.body && request.body.idempotencyKey
    ? String(request.body.idempotencyKey).trim()
    : null;
}

function toPageArgs(result) {
  return {
    items: result.items,
    page: Math.floor(result.offset / result.limit) + 1,
    pageSize: result.limit,
    total: result.total
  };
}

async function registerJournalLedgerRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });

  fastify.get(
    '/accounting/journals',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listJournalEntries({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.post(
    '/accounting/journals',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: createGlJournalSchema })]
    },
    async (request, reply) => {
      const created = await glService.createJournalEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(created.version));
      return sendCreated(reply, request, created);
    }
  );

  fastify.get(
    '/accounting/journals/:id',
    { preHandler: [requireAuth, requireTenant, validateRequest({ params: uuidParamSchema })] },
    async (request, reply) => {
      const entry = await glService.getJournalEntryById({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id
      });
      reply.header('ETag', formatEtag(entry.version));
      return sendSuccess(reply, request, entry);
    }
  );

  fastify.patch(
    '/accounting/journals/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: updateGlDraftJournalSchema })
      ]
    },
    async (request, reply) => {
      const updated = await glService.updateDraftJournal({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/accounting/journals/:id/submit',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: journalTransitionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await glService.submitJournalEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/accounting/journals/:id/approve',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: journalTransitionSchema })
      ]
    },
    async (request, reply) => {
      const updated = await glService.approveJournalEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(updated.version));
      return sendSuccess(reply, request, updated);
    }
  );

  fastify.post(
    '/accounting/journals/:id/post',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: journalTransitionSchema })
      ]
    },
    async (request, reply) => {
      const posted = await glService.postJournalEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: {
          ...request.body,
          expectedVersion: extractExpectedVersion(request),
          idempotencyKey: extractIdempotencyKey(request)
        },
        context: requestMeta(request)
      });
      reply.header('ETag', formatEtag(posted.version));
      return sendSuccess(reply, request, posted);
    }
  );

  fastify.post(
    '/accounting/journals/:id/reverse',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ params: uuidParamSchema, body: reverseGlJournalSchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.reverseJournalEntry({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        entryId: request.params.id,
        payload: { ...request.body, expectedVersion: extractExpectedVersion(request) },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/accounting/posting-rules/execute',
    {
      preHandler: [requireAuth, requireTenant, validateRequest({ body: executePostingRuleSchema })]
    },
    async (request, reply) => {
      const result = await glService.executePostingRule({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: { ...request.body, idempotencyKey: extractIdempotencyKey(request) },
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/accounting/ledger-postings',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await glService.listLedgerPostings({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendPaginated(reply, request, toPageArgs(result));
    }
  );

  fastify.get(
    '/accounting/trial-balance',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        validateRequest({ query: accountingListQuerySchema })
      ]
    },
    async (request, reply) => {
      const report = await glService.getTrialBalance({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, report);
    }
  );
}

module.exports = { registerJournalLedgerRoutes };
