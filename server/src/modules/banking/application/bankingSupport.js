'use strict';

const crypto = require('crypto');
const { AUDIT_OUTCOMES, ERROR_CODES } = require('@platform/shared');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ConflictError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');

function hashRequestPayload(payload) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload || {}))
    .digest('hex');
}

function assertVersion(currentVersion, expectedVersion, label) {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(currentVersion) !== Number(expectedVersion)) {
      throw new ConflictError(
        `The ${label} was modified concurrently. Refresh and retry.`,
        ERROR_CODES.STALE_VERSION,
        [{ currentVersion: Number(currentVersion), expectedVersion: Number(expectedVersion) }]
      );
    }
  }
}

async function authorizeBanking({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });
}

async function emitBankingAudit(
  client,
  tenantContext,
  {
    action,
    entityType,
    auditEntityType,
    entityId,
    documentNumber = null,
    summary,
    previousState = null,
    newState = null,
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
    module: 'finance',
    summary,
    previousState,
    newState,
    ipAddress: context.ip || null
  });

  if (auditEntityType) {
    await repo.insertBankAuditEvent(client, {
      organizationId: tenantContext.organizationId,
      entityType: auditEntityType,
      entityId,
      documentNumber,
      eventType: action,
      actorUserId: tenantContext.userId || null,
      summary,
      metadata: outboxPayload || {}
    });
  }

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

async function runWithBankingIdempotency(
  client,
  tenantContext,
  { operationScope, idempotencyKey, requestPayload, responseStatus = 200, execute }
) {
  if (!idempotencyKey) {
    const data = await execute();
    return { replayed: false, data };
  }
  const orgId = tenantContext.organizationId;
  const reqHash = hashRequestPayload(requestPayload);
  const existing = await repo.findIdempotencyRecord(client, orgId, operationScope, idempotencyKey);
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ConflictError(
        `Idempotency-Key "${idempotencyKey}" was already used with a different request payload.`,
        ERROR_CODES.CONFLICT
      );
    }
    return { replayed: true, data: existing.response_body };
  }

  const data = await execute();
  await repo.insertIdempotencyRecord(client, {
    organizationId: orgId,
    operationScope,
    idempotencyKey,
    requestHash: reqHash,
    responseStatus,
    responseBody: data
  });
  return { replayed: false, data };
}

module.exports = {
  assertVersion,
  authorizeBanking,
  emitBankingAudit,
  runWithBankingIdempotency
};
