'use strict';

const crypto = require('crypto');
const { AUDIT_OUTCOMES, ERROR_CODES, PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const hardwareDomain = require('../domain/hardwareEngine');
const posRepo = require('../infrastructure/repositories/pos.repository');
const hwRepo = require('../infrastructure/repositories/posHardware.repository');

function stableHash(payload) {
  const copy = { ...(payload || {}) };
  delete copy.idempotencyKey;
  return crypto.createHash('sha256').update(JSON.stringify(copy)).digest('hex');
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

async function authorizeHw({
  pool,
  tenantContext,
  tenantCache,
  permissionCode,
  companyId = null,
  branchId = null,
  warehouseId = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined,
      warehouseId: warehouseId || undefined
    },
    tenantCache
  });
}

async function emitHwAudit(
  client,
  tenantContext,
  { action, entityType, entityId, summary, newState = null, previousState = null, context = {} }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'pos',
    summary,
    previousState,
    newState,
    ipAddress: context.ip || null
  });
}

async function executeIdempotent(client, orgId, scope, idempotencyKey, payload, executor) {
  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (!cleanKey) {
    return { replayed: false, body: await executor(null) };
  }

  const reqHash = stableHash(payload);
  const existing = await posRepo.findIdempotencyRecord(client, orgId, scope, cleanKey);
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ConflictError(
        `Idempotency-Key "${cleanKey}" was already used with a different ${scope} payload.`,
        ERROR_CODES.IDEMPOTENCY_CONFLICT
      );
    }
    return { replayed: true, body: existing.response_body };
  }

  const body = await executor(cleanKey);
  await posRepo.insertIdempotencyRecord(client, {
    organizationId: orgId,
    operationScope: scope,
    idempotencyKey: cleanKey,
    requestHash: reqHash,
    responseStatus: 201,
    responseBody: body
  });
  return { replayed: false, body };
}

async function listProfiles({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listHardwareProfiles(client, tenantContext.organizationId, query)
  );
}

async function getProfileById({ pool, tenantContext, tenantCache, profileId }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const profile = await hwRepo.findHardwareProfileById(
      client,
      tenantContext.organizationId,
      profileId
    );
    if (!profile) throw new NotFoundError('POS hardware profile not found.');
    return profile;
  });
}

async function createProfile({ pool, tenantContext, tenantCache, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId,
    warehouseId: payload.warehouseId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await hwRepo.insertHardwareProfile(client, {
      organizationId: tenantContext.organizationId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      warehouseId: payload.warehouseId || null,
      profileCode: payload.profileCode,
      name: payload.name,
      receiptPaperWidth: payload.receiptPaperWidth,
      printerFallbackMode: payload.printerFallbackMode,
      autoCutReceipt: payload.autoCutReceipt,
      openDrawerOnCash: payload.openDrawerOnCash,
      drawerKickPulseMs: payload.drawerKickPulseMs,
      barcodePrefixStrip: payload.barcodePrefixStrip,
      barcodeSuffixStrip: payload.barcodeSuffixStrip,
      enableVariableWeightBarcode: payload.enableVariableWeightBarcode,
      weightUnitDefault: payload.weightUnitDefault,
      terminalTimeoutMs: payload.terminalTimeoutMs,
      maxPrintRetries: payload.maxPrintRetries,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.hardware.profile.created',
      entityType: 'pos_hardware_profile',
      entityId: created.id,
      summary: `Created POS hardware profile ${created.profile_code}.`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateProfile({ pool, tenantContext, tenantCache, profileId, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await hwRepo.findHardwareProfileById(
      client,
      tenantContext.organizationId,
      profileId,
      true
    );
    if (!existing) throw new NotFoundError('POS hardware profile not found.');
    assertVersion(existing.version, payload.expectedVersion, 'POS hardware profile');

    const updated = await hwRepo.updateHardwareProfile(
      client,
      tenantContext.organizationId,
      profileId,
      {
        ...payload,
        actorUserId: tenantContext.userId
      }
    );
    await emitHwAudit(client, tenantContext, {
      action: 'pos.hardware.profile.updated',
      entityType: 'pos_hardware_profile',
      entityId: updated.id,
      summary: `Updated POS hardware profile ${updated.profile_code}.`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listDevices({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listHardwareDevices(client, tenantContext.organizationId, query)
  );
}

async function createDevice({ pool, tenantContext, tenantCache, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const reg = await posRepo.findRegisterById(
      client,
      tenantContext.organizationId,
      payload.registerId
    );
    if (!reg) throw new NotFoundError('POS register not found for hardware device.');

    if (payload.profileId) {
      const profile = await hwRepo.findHardwareProfileById(
        client,
        tenantContext.organizationId,
        payload.profileId
      );
      if (!profile) throw new NotFoundError('POS hardware profile not found.');
    }

    const created = await hwRepo.insertHardwareDevice(client, {
      organizationId: tenantContext.organizationId,
      ...payload,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.hardware.device.created',
      entityType: 'pos_hardware_device',
      entityId: created.id,
      summary: `Registered ${created.device_type} (${created.device_code}) on register ${reg.register_code}.`,
      newState: created,
      context
    });
    return created;
  });
}

async function updateDevice({ pool, tenantContext, tenantCache, deviceId, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await hwRepo.findHardwareDeviceById(
      client,
      tenantContext.organizationId,
      deviceId,
      true
    );
    if (!existing) throw new NotFoundError('POS hardware device not found.');
    assertVersion(existing.version, payload.expectedVersion, 'POS hardware device');

    const updated = await hwRepo.updateHardwareDevice(
      client,
      tenantContext.organizationId,
      deviceId,
      {
        ...payload,
        actorUserId: tenantContext.userId
      }
    );

    await emitHwAudit(client, tenantContext, {
      action: 'pos.hardware.device.updated',
      entityType: 'pos_hardware_device',
      entityId: updated.id,
      summary: `Updated peripheral ${updated.device_code} (${updated.status}/${updated.simulator_mode}).`,
      previousState: existing,
      newState: updated,
      context
    });
    return updated;
  });
}

async function runDeviceDiagnostic({
  pool,
  tenantContext,
  tenantCache,
  deviceId,
  payload,
  context
}) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_TEST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const device = await hwRepo.findHardwareDeviceById(
      client,
      tenantContext.organizationId,
      deviceId,
      true
    );
    if (!device) throw new NotFoundError('POS hardware device not found.');

    const diag = hardwareDomain.runHardwareDiagnosticCheck({
      device,
      simulateModeOverride: payload?.simulateModeOverride || null,
      testType: payload?.testType || 'SELF_TEST'
    });

    const nextStatus =
      device.status === 'DISABLED'
        ? 'DISABLED'
        : diag.outcome === 'PASS'
          ? 'ONLINE'
          : diag.outcome === 'DEGRADED'
            ? 'DEGRADED'
            : 'OFFLINE';

    const updatedDevice = await hwRepo.updateHardwareDevice(
      client,
      tenantContext.organizationId,
      deviceId,
      {
        status: nextStatus,
        lastDiagnosticJson: diag,
        lastHeartbeatAt: new Date().toISOString(),
        actorUserId: tenantContext.userId
      }
    );

    const logEntry = await hwRepo.insertDiagnosticLog(client, {
      organizationId: tenantContext.organizationId,
      deviceId: device.id,
      registerId: device.register_id,
      deviceType: device.device_type,
      testType: payload?.testType || 'SELF_TEST',
      outcome: diag.outcome,
      latencyMs: diag.latencyMs,
      simulatorMode: diag.simulatorMode,
      summary: diag.summary,
      details: diag.details,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.hardware.diagnostic.executed',
      entityType: 'pos_hardware_device',
      entityId: device.id,
      summary: diag.summary,
      newState: logEntry,
      context
    });

    return { device: updatedDevice, diagnostic: logEntry };
  });
}

async function listDiagnosticLogs({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listDiagnosticLogs(client, tenantContext.organizationId, query)
  );
}

async function parseBarcodeScan({ pool, tenantContext, tenantCache, payload }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    let profile = null;
    if (payload.profileId) {
      profile = await hwRepo.findHardwareProfileById(
        client,
        tenantContext.organizationId,
        payload.profileId
      );
    } else if (payload.registerId) {
      const scanner = await hwRepo.findPrimaryDeviceForRegister(
        client,
        tenantContext.organizationId,
        payload.registerId,
        'BARCODE_SCANNER'
      );
      if (scanner?.profile_id) {
        profile = await hwRepo.findHardwareProfileById(
          client,
          tenantContext.organizationId,
          scanner.profile_id
        );
      }
    }

    const parsed = hardwareDomain.parseScannedBarcode(payload.rawScan, profile || {});
    const matches = await posRepo.lookupPosCatalogItems(client, tenantContext.organizationId, {
      q: parsed.lookupCode,
      limit: 5
    });
    return {
      ...parsed,
      matchedItems: matches
    };
  });
}

async function listPrintJobs({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listPrintJobs(client, tenantContext.organizationId, query)
  );
}

async function dispatchPrintJob({ pool, tenantContext, tenantCache, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_PRINT_EXECUTE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { body } = await executeIdempotent(
      client,
      orgId,
      'POS_PRINT',
      payload.idempotencyKey,
      payload,
      async (cleanKey) => {
        const register = await posRepo.findRegisterById(client, orgId, payload.registerId);
        if (!register) throw new NotFoundError('POS register not found.');

        const device = payload.deviceId
          ? await hwRepo.findHardwareDeviceById(client, orgId, payload.deviceId)
          : await hwRepo.findPrimaryDeviceForRegister(
              client,
              orgId,
              register.id,
              'RECEIPT_PRINTER'
            );

        const profile = device?.profile_id
          ? await hwRepo.findHardwareProfileById(client, orgId, device.profile_id)
          : null;

        let transaction = null;
        let lines = [];
        let payments = [];
        if (payload.transactionId) {
          transaction = await posRepo.findTransactionById(client, orgId, payload.transactionId);
          if (!transaction) throw new NotFoundError('POS transaction not found for print job.');
          lines = await posRepo.listTransactionLines(client, orgId, transaction.id);
          payments = await posRepo.listPaymentsByTransaction(client, orgId, transaction.id);
        }

        const artifacts = hardwareDomain.buildPrintableReceiptArtifacts({
          documentType: payload.documentType,
          register,
          profile,
          transaction,
          lines,
          payments,
          customTitle: payload.customTitle,
          customBody: payload.customBody
        });

        const dispatch = hardwareDomain.evaluatePrinterDriverDispatch({
          device,
          profile,
          currentRetryCount: 0,
          fallbackOnFailure: payload.fallbackOnFailure !== false
        });

        const jobNumber = await posRepo.allocateSequenceNumber(client, orgId, 'POS_PRINT', 'PRT');
        const created = await hwRepo.insertPrintJob(client, {
          organizationId: orgId,
          registerId: register.id,
          sessionId: payload.sessionId || transaction?.session_id || null,
          transactionId: payload.transactionId || null,
          deviceId: device?.id || null,
          jobNumber,
          documentType: payload.documentType,
          payloadFormat: artifacts.payloadFormat,
          renderedPayload: artifacts.renderedPayload,
          fallbackHtml: artifacts.fallbackHtml,
          status: dispatch.status,
          retryCount: dispatch.retryCount,
          maxRetries: dispatch.maxRetries,
          fallbackChannel: dispatch.fallbackChannel,
          lastError: dispatch.error,
          idempotencyKey: cleanKey,
          actorUserId: tenantContext.userId,
          printedAt: dispatch.ok ? new Date().toISOString() : null
        });

        await emitHwAudit(client, tenantContext, {
          action: 'pos.print.dispatched',
          entityType: 'pos_print_job',
          entityId: created.id,
          summary: `Print job ${jobNumber} (${created.document_type}) resolved as ${created.status}.`,
          newState: created,
          context
        });
        return created;
      }
    );
    return body;
  });
}

async function retryOrFallbackPrintJob({
  pool,
  tenantContext,
  tenantCache,
  jobId,
  payload,
  context
}) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_PRINT_EXECUTE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const job = await hwRepo.findPrintJobById(client, orgId, jobId, true);
    if (!job) throw new NotFoundError('POS print job not found.');
    assertVersion(job.version, payload.expectedVersion, 'POS print job');

    let nextUpdate;
    if (payload.action === 'FALLBACK_BROWSER') {
      nextUpdate = {
        status: 'FALLBACK_BROWSER',
        fallbackChannel: 'BROWSER_PRINT',
        lastError: job.last_error,
        printedAt: new Date().toISOString()
      };
    } else if (payload.action === 'FALLBACK_EMAIL') {
      if (!payload.recipientEmail) {
        throw new BusinessRuleError('Email fallback requires a valid recipientEmail.');
      }
      nextUpdate = {
        status: 'FALLBACK_EMAIL',
        fallbackChannel: `EMAIL:${payload.recipientEmail}`,
        lastError: job.last_error,
        printedAt: new Date().toISOString()
      };
      await TenantOutboxRunner.enqueue(client, tenantContext, {
        eventType: 'pos.receipt.email_fallback',
        aggregateType: 'pos_print_job',
        aggregateId: job.id,
        payload: { jobNumber: job.job_number, recipientEmail: payload.recipientEmail }
      });
    } else {
      if (job.retry_count >= job.max_retries) {
        throw new BusinessRuleError(
          `Print job "${job.job_number}" exceeded max retries (${job.max_retries}); use browser or email fallback.`
        );
      }
      const device = job.device_id
        ? await hwRepo.findHardwareDeviceById(client, orgId, job.device_id)
        : await hwRepo.findPrimaryDeviceForRegister(
            client,
            orgId,
            job.register_id,
            'RECEIPT_PRINTER'
          );
      const profile = device?.profile_id
        ? await hwRepo.findHardwareProfileById(client, orgId, device.profile_id)
        : null;
      const dispatch = hardwareDomain.evaluatePrinterDriverDispatch({
        device,
        profile,
        currentRetryCount: job.retry_count,
        fallbackOnFailure: false
      });
      nextUpdate = {
        status: dispatch.status,
        retryCount: dispatch.retryCount,
        fallbackChannel: dispatch.fallbackChannel,
        lastError: dispatch.error,
        printedAt: dispatch.ok ? new Date().toISOString() : null
      };
    }

    const updated = await hwRepo.updatePrintJob(client, orgId, jobId, nextUpdate);
    await emitHwAudit(client, tenantContext, {
      action: `pos.print.${payload.action.toLowerCase()}`,
      entityType: 'pos_print_job',
      entityId: updated.id,
      summary: `Print job ${updated.job_number} updated to ${updated.status}.`,
      previousState: job,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listDrawerKicks({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listDrawerKicks(client, tenantContext.organizationId, query)
  );
}

async function kickCashDrawer({ pool, tenantContext, tenantCache, payload, context }) {
  const perm =
    payload.triggerReason === 'DIAGNOSTIC_TEST'
      ? PERMISSIONS.POS_HARDWARE_TEST
      : PERMISSIONS.POS_CASH_MOVEMENT_MANAGE;
  await authorizeHw({ pool, tenantContext, tenantCache, permissionCode: perm });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const reg = await posRepo.findRegisterById(client, orgId, payload.registerId);
    if (!reg) throw new NotFoundError('POS register not found.');

    const device = payload.deviceId
      ? await hwRepo.findHardwareDeviceById(client, orgId, payload.deviceId)
      : await hwRepo.findPrimaryDeviceForRegister(client, orgId, reg.id, 'CASH_DRAWER');

    const kickEval = hardwareDomain.evaluateDrawerKick({
      device,
      triggerReason: payload.triggerReason,
      auditNote: payload.auditNote
    });

    const recorded = await hwRepo.insertDrawerKick(client, {
      organizationId: orgId,
      registerId: reg.id,
      sessionId: payload.sessionId || null,
      deviceId: device?.id || null,
      transactionId: payload.transactionId || null,
      triggerReason: payload.triggerReason,
      kickStatus: kickEval.kickStatus,
      auditNote: payload.auditNote || null,
      failureReason: kickEval.failureReason,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.drawer.kick',
      entityType: 'pos_drawer_kick',
      entityId: recorded.id,
      summary: `Drawer kick (${recorded.trigger_reason}) on ${reg.register_code}: ${recorded.kick_status}.`,
      newState: recorded,
      context
    });
    return recorded;
  });
}

async function listTerminalIntents({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_HARDWARE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listPaymentTerminalIntents(client, tenantContext.organizationId, query)
  );
}

async function createTerminalIntent({ pool, tenantContext, tenantCache, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_TERMINAL_PAYMENT_EXECUTE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { body } = await executeIdempotent(
      client,
      orgId,
      'POS_TERMINAL_INTENT',
      payload.idempotencyKey,
      payload,
      async (cleanKey) => {
        const reg = await posRepo.findRegisterById(client, orgId, payload.registerId);
        if (!reg) throw new NotFoundError('POS register not found.');

        const device = payload.deviceId
          ? await hwRepo.findHardwareDeviceById(client, orgId, payload.deviceId)
          : await hwRepo.findPrimaryDeviceForRegister(client, orgId, reg.id, 'PAYMENT_TERMINAL');

        const evalRes = hardwareDomain.evaluatePaymentTerminalIntent({
          device,
          requestedAmount: payload.requestedAmount,
          intentType: payload.intentType
        });

        const intentNumber = await posRepo.allocateSequenceNumber(
          client,
          orgId,
          'POS_TERM_INTENT',
          'TRM'
        );

        const created = await hwRepo.insertPaymentTerminalIntent(client, {
          organizationId: orgId,
          registerId: reg.id,
          sessionId: payload.sessionId || null,
          deviceId: device?.id || null,
          transactionId: payload.transactionId || null,
          intentNumber,
          intentType: payload.intentType || 'AUTH_CAPTURE',
          requestedAmount: payload.requestedAmount,
          approvedAmount: evalRes.approvedAmount,
          currencyCode: payload.currencyCode || reg.currency_code || 'USD',
          status: evalRes.status,
          authCode: evalRes.authCode,
          cardBrand: evalRes.cardBrand,
          cardLast4: evalRes.cardLast4,
          failureReason: evalRes.failureReason,
          idempotencyKey: cleanKey,
          actorUserId: tenantContext.userId,
          processedAt: new Date().toISOString()
        });

        await emitHwAudit(client, tenantContext, {
          action: 'pos.terminal_intent.processed',
          entityType: 'pos_payment_terminal_intent',
          entityId: created.id,
          summary: `Terminal intent ${intentNumber} (${created.requested_amount}) -> ${created.status}.`,
          newState: created,
          context
        });
        return created;
      }
    );
    return body;
  });
}

async function cancelTerminalIntent({
  pool,
  tenantContext,
  tenantCache,
  intentId,
  payload,
  context
}) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_TERMINAL_PAYMENT_EXECUTE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const intent = await hwRepo.findPaymentTerminalIntentById(client, orgId, intentId, true);
    if (!intent) throw new NotFoundError('Payment terminal intent not found.');
    assertVersion(intent.version, payload.expectedVersion, 'payment terminal intent');

    if (intent.status === 'SETTLED' || intent.status === 'CANCELLED') {
      throw new BusinessRuleError(`Cannot cancel terminal intent in status "${intent.status}".`);
    }

    const updated = await hwRepo.updatePaymentTerminalIntentStatus(client, orgId, intentId, {
      status: 'CANCELLED',
      failureReason: payload.reason || 'Cancelled by cashier',
      processedAt: new Date().toISOString()
    });
    await emitHwAudit(client, tenantContext, {
      action: 'pos.terminal_intent.cancelled',
      entityType: 'pos_payment_terminal_intent',
      entityId: updated.id,
      summary: `Cancelled payment terminal intent ${updated.intent_number}.`,
      previousState: intent,
      newState: updated,
      context
    });
    return updated;
  });
}

async function listStoreDayCloses({ pool, tenantContext, tenantCache, query }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    hwRepo.listStoreDayCloses(client, tenantContext.organizationId, query)
  );
}

async function submitStoreDayClose({ pool, tenantContext, tenantCache, payload, context }) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_CLOSE,
    companyId: payload.companyId,
    branchId: payload.branchId,
    warehouseId: payload.warehouseId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const sessions = await hwRepo.findSessionsForStoreDay(client, orgId, {
      businessDate: payload.businessDate,
      companyId: payload.companyId,
      branchId: payload.branchId,
      warehouseId: payload.warehouseId
    });
    const payments = await hwRepo.listPaymentsForSessions(
      client,
      orgId,
      sessions.map((s) => s.id)
    );

    const summary = hardwareDomain.computeStoreDayCloseSummary({
      sessions,
      payments,
      countedCashTotal: payload.countedCashTotal,
      allowWithZeroSessions: payload.allowWithZeroSessions
    });

    const storeCloseNumber = await posRepo.allocateSequenceNumber(
      client,
      orgId,
      'POS_STORE_EOD',
      'EOD'
    );

    const created = await hwRepo.insertStoreDayClose(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      warehouseId: payload.warehouseId || null,
      storeCloseNumber,
      businessDate: payload.businessDate,
      ...summary,
      status: 'SUBMITTED',
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.store_eod.submitted',
      entityType: 'pos_store_day_close',
      entityId: created.id,
      summary: `Submitted multi-register store EOD ${storeCloseNumber} (${created.session_count} shifts).`,
      newState: created,
      context
    });
    return created;
  });
}

async function reconcileStoreDayClose({
  pool,
  tenantContext,
  tenantCache,
  closeId,
  payload,
  context
}) {
  await authorizeHw({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_STORE_OPS_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await hwRepo.findStoreDayCloseById(client, orgId, closeId, true);
    if (!existing) throw new NotFoundError('Store day close record not found.');
    assertVersion(existing.version, payload.expectedVersion, 'store day close');

    if (existing.status === 'RECONCILED') {
      throw new BusinessRuleError('Store day close is already reconciled.');
    }

    hardwareDomain.assertStoreEodMakerCheckerSoD({
      actorUserId: tenantContext.userId,
      submittedByUserId: existing.submitted_by
    });

    const reconciled = await hwRepo.reconcileStoreDayCloseRow(client, orgId, closeId, {
      reconciliationNotes: payload.reconciliationNotes,
      actorUserId: tenantContext.userId
    });

    await emitHwAudit(client, tenantContext, {
      action: 'pos.store_eod.reconciled',
      entityType: 'pos_store_day_close',
      entityId: reconciled.id,
      summary: `Reconciled multi-register store EOD ${reconciled.store_close_number}.`,
      previousState: existing,
      newState: reconciled,
      context
    });
    return reconciled;
  });
}

module.exports = {
  listProfiles,
  getProfileById,
  createProfile,
  updateProfile,
  listDevices,
  createDevice,
  updateDevice,
  runDeviceDiagnostic,
  listDiagnosticLogs,
  parseBarcodeScan,
  listPrintJobs,
  dispatchPrintJob,
  retryOrFallbackPrintJob,
  listDrawerKicks,
  kickCashDrawer,
  listTerminalIntents,
  createTerminalIntent,
  cancelTerminalIntent,
  listStoreDayCloses,
  submitStoreDayClose,
  reconcileStoreDayClose
};
