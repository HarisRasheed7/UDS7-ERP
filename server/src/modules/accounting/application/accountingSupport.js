'use strict';

const { AUDIT_OUTCOMES, ERROR_CODES } = require('@platform/shared');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ConflictError } = require('../../../utils/errors');
const repo = require('../infrastructure/repositories');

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

async function authorizeGl({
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

async function emitGlAudit(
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
    await repo.insertGlAuditEvent(client, {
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

module.exports = {
  assertVersion,
  authorizeGl,
  emitGlAudit
};
