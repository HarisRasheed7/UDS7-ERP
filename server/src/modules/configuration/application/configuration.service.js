'use strict';

const {
  AUDIT_OUTCOMES,
  MODULE_STATUSES,
  PERMISSIONS
} = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { assertAuthorized } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/configuration.repository');

async function emitConfigAuditAndOutbox(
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
    module: 'configuration',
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
      payload: outboxPayload
    });
  }
}

function buildScopeGuard(scopeType, scopeId, tenantContext) {
  return {
    companyId:
      scopeType === 'COMPANY' ? scopeId : tenantContext.companyId || undefined,
    branchId:
      scopeType === 'BRANCH' ? scopeId : tenantContext.branchId || undefined
  };
}

/**
 * Inspects effective configuration values resolved strictly through:
 * USER -> ROLE -> BRANCH -> COMPANY -> ORGANIZATION -> PLATFORM default.
 */
async function inspectConfiguration({
  pool,
  tenantContext,
  query = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definitions = await repo.listConfigDefinitions(client, {
      category: query.category || undefined
    });
    const entries = await repo.listConfigEntries(client, tenantContext.organizationId, {
      configKey: query.configKey || undefined
    });

    const targetUserId = query.userId || tenantContext.userId || null;
    const roleIds =
      query.roleId
        ? [query.roleId]
        : await repo.getUserRoleIdsInOrg(client, tenantContext.organizationId, targetUserId);

    const resolveContext = {
      companyId: query.companyId || tenantContext.companyId || null,
      branchId: query.branchId || tenantContext.branchId || null,
      roleIds,
      userId: targetUserId
    };

    const targetDefs = query.configKey
      ? definitions.filter((d) => d.config_key === query.configKey)
      : definitions;

    const resolved = targetDefs.map((def) =>
      domain.resolveScopedConfiguration({
        definition: def,
        entries,
        context: resolveContext
      })
    );

    return {
      context: resolveContext,
      items: resolved,
      entries: entries.map(domain.serializeConfigEntry)
    };
  });
}

async function listConfigurationRevisions({
  pool,
  tenantContext,
  entryId
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const entry = await repo.findConfigEntryById(client, tenantContext.organizationId, entryId);
    if (!entry) {
      throw new NotFoundError('Configuration entry was not found.');
    }
    const revisions = await repo.listRevisionsForEntry(
      client,
      tenantContext.organizationId,
      entryId
    );
    return {
      entry: domain.serializeConfigEntry(entry),
      etag: formatEtag(entry.version),
      revisions: revisions.map(domain.serializeConfigRevision)
    };
  });
}

async function upsertConfigurationEntry({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  ifMatch = null,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SYSTEM_SETTINGS_EDIT,
    scope: buildScopeGuard(payload.scopeType, payload.scopeId, tenantContext),
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definition = await repo.findConfigDefinition(client, payload.configKey);
    if (!definition) {
      throw new NotFoundError(`Configuration definition "${payload.configKey}" does not exist.`);
    }

    await repo.verifyScopeTargetExists(
      client,
      tenantContext.organizationId,
      payload.scopeType,
      payload.scopeId
    );

    const existing = await repo.findConfigEntryByScope(
      client,
      tenantContext.organizationId,
      payload.configKey,
      payload.scopeType,
      payload.scopeId
    );

    if (existing && existing.is_locked && payload.isLocked !== false) {
      throw new BusinessRuleError(
        `Configuration "${payload.configKey}" at scope ${payload.scopeType} is locked (${existing.lock_reason || 'locked by governance'}) and cannot be changed directly.`
      );
    }

    const normalizedValue = domain.validateConfigAssignment({
      definition,
      scopeType: payload.scopeType,
      value: payload.value
    });

    if (payload.validateOnly) {
      return {
        dryRun: true,
        valid: true,
        configKey: payload.configKey,
        scopeType: payload.scopeType,
        scopeId: payload.scopeId || null,
        normalizedValue,
        existingVersion: existing ? Number(existing.version) : 0
      };
    }

    if (existing) {
      const expectedVersion = ifMatch ? assertOptimisticLock(ifMatch, existing.version) : null;
      await repo.markActiveRevisionStatus(
        client,
        tenantContext.organizationId,
        existing.id,
        'SUPERSEDED'
      );

      const updated = await repo.updateConfigEntry(
        client,
        tenantContext.organizationId,
        existing.id,
        {
          value: normalizedValue,
          isLocked: payload.isLocked,
          lockReason: payload.isLocked ? payload.changeReason || 'Locked by administrator' : null,
          updatedBy: tenantContext.userId || null
        },
        expectedVersion
      );

      const revision = await repo.insertConfigRevision(client, {
        organizationId: tenantContext.organizationId,
        entryId: updated.id,
        configKey: updated.config_key,
        scopeType: updated.scope_type,
        scopeId: updated.scope_id,
        versionNumber: updated.version,
        previousValue: existing.value_json,
        newValue: updated.value_json,
        revisionStatus: 'ACTIVE',
        changeReason: payload.changeReason || 'Configuration updated',
        actorUserId: tenantContext.userId || null
      });

      await emitConfigAuditAndOutbox(client, tenantContext, {
        action: 'CONFIGURATION_ENTRY_UPDATED',
        entityType: 'CONFIGURATION_ENTRY',
        entityId: updated.id,
        summary: `Updated "${updated.config_key}" (${updated.scope_type}) to v${updated.version}`,
        previousState: domain.serializeConfigEntry(existing),
        newState: domain.serializeConfigEntry(updated),
        outboxEventType: 'configuration.entry.updated',
        outboxPayload: {
          entryId: updated.id,
          configKey: updated.config_key,
          scopeType: updated.scope_type,
          version: updated.version
        },
        context
      });

      return {
        entry: domain.serializeConfigEntry(updated),
        revision: domain.serializeConfigRevision(revision),
        etag: formatEtag(updated.version)
      };
    }

    const inserted = await repo.insertConfigEntry(client, {
      organizationId: tenantContext.organizationId,
      configKey: payload.configKey,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId || null,
      value: normalizedValue,
      isLocked: Boolean(payload.isLocked),
      lockReason: payload.isLocked ? payload.changeReason || 'Locked by administrator' : null,
      updatedBy: tenantContext.userId || null
    });

    const revision = await repo.insertConfigRevision(client, {
      organizationId: tenantContext.organizationId,
      entryId: inserted.id,
      configKey: inserted.config_key,
      scopeType: inserted.scope_type,
      scopeId: inserted.scope_id,
      versionNumber: inserted.version,
      previousValue: null,
      newValue: inserted.value_json,
      revisionStatus: 'ACTIVE',
      changeReason: payload.changeReason || 'Initial configuration override created',
      actorUserId: tenantContext.userId || null
    });

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: 'CONFIGURATION_ENTRY_CREATED',
      entityType: 'CONFIGURATION_ENTRY',
      entityId: inserted.id,
      summary: `Created configuration override "${inserted.config_key}" (${inserted.scope_type})`,
      newState: domain.serializeConfigEntry(inserted),
      outboxEventType: 'configuration.entry.created',
      outboxPayload: {
        entryId: inserted.id,
        configKey: inserted.config_key,
        scopeType: inserted.scope_type,
        version: inserted.version
      },
      context
    });

    return {
      entry: domain.serializeConfigEntry(inserted),
      revision: domain.serializeConfigRevision(revision),
      etag: formatEtag(inserted.version)
    };
  });
}

async function rollbackConfigurationEntry({
  pool,
  tenantContext,
  tenantCache = null,
  entryId,
  payload = {},
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findConfigEntryById(client, tenantContext.organizationId, entryId);
    if (!existing) {
      throw new NotFoundError('Configuration entry was not found.');
    }

    await assertAuthorized({
      pool,
      tenantContext,
      permissionCode: PERMISSIONS.SYSTEM_SETTINGS_ROLLBACK,
      scope: buildScopeGuard(existing.scope_type, existing.scope_id, tenantContext),
      tenantCache
    });

    if (existing.is_locked) {
      throw new BusinessRuleError(
        `Locked configuration "${existing.config_key}" cannot be rolled back while locked.`
      );
    }

    const expectedVersion = assertOptimisticLock(ifMatch, existing.version);
    const targetRev = await repo.findRevision(client, tenantContext.organizationId, entryId, {
      targetRevisionId: payload.targetRevisionId,
      targetVersionNumber: payload.targetVersionNumber
    });
    if (!targetRev) {
      throw new NotFoundError('No historical configuration revision is available for rollback.');
    }

    const definition = await repo.findConfigDefinition(client, existing.config_key);
    const validatedRestore = domain.validateConfigAssignment({
      definition,
      scopeType: existing.scope_type,
      value: targetRev.new_value
    });

    await repo.markActiveRevisionStatus(
      client,
      tenantContext.organizationId,
      entryId,
      'ROLLED_BACK'
    );

    const updated = await repo.updateConfigEntry(
      client,
      tenantContext.organizationId,
      entryId,
      {
        value: validatedRestore,
        updatedBy: tenantContext.userId || null
      },
      expectedVersion
    );

    const rollbackRevision = await repo.insertConfigRevision(client, {
      organizationId: tenantContext.organizationId,
      entryId: updated.id,
      configKey: updated.config_key,
      scopeType: updated.scope_type,
      scopeId: updated.scope_id,
      versionNumber: updated.version,
      previousValue: existing.value_json,
      newValue: updated.value_json,
      revisionStatus: 'ACTIVE',
      changeReason:
        payload.changeReason || `Rolled back to revision v${targetRev.version_number}`,
      actorUserId: tenantContext.userId || null
    });

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: 'CONFIGURATION_ENTRY_ROLLED_BACK',
      entityType: 'CONFIGURATION_ENTRY',
      entityId: updated.id,
      summary: `Rolled back "${updated.config_key}" to value from v${targetRev.version_number} (now v${updated.version})`,
      previousState: domain.serializeConfigEntry(existing),
      newState: domain.serializeConfigEntry(updated),
      metadata: { restoredFromVersion: targetRev.version_number },
      outboxEventType: 'configuration.entry.rolled_back',
      outboxPayload: {
        entryId: updated.id,
        configKey: updated.config_key,
        restoredFromVersion: targetRev.version_number,
        version: updated.version
      },
      context
    });

    return {
      entry: domain.serializeConfigEntry(updated),
      revision: domain.serializeConfigRevision(rollbackRevision),
      etag: formatEtag(updated.version)
    };
  });
}

// ---------------------------------------------------------------------------
// Module Registry & Dependency Graph
// ---------------------------------------------------------------------------

async function listModules({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definitions = await repo.listPlatformModuleDefinitions(client);
    const orgRows = await repo.listOrganizationModules(client, tenantContext.organizationId);
    const orgByKey = new Map(orgRows.map((r) => [r.module_key, r]));

    return definitions.map((def) =>
      domain.serializeModuleState(def, orgByKey.get(def.module_key) || null)
    );
  });
}

async function isModuleEnabled({ pool, tenantContext, moduleKey }) {
  const modules = await listModules({ pool, tenantContext });
  const found = modules.find((m) => m.moduleKey === moduleKey);
  return Boolean(found?.enabled);
}

async function setModuleStatus({
  pool,
  tenantContext,
  tenantCache = null,
  moduleKey,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SYSTEM_MODULES_MANAGE,
    scope: {},
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definitions = await repo.listPlatformModuleDefinitions(client);
    const orgRows = await repo.listOrganizationModules(client, tenantContext.organizationId);

    const plan = domain.validateModuleStateTransition({
      moduleKey,
      targetEnabled: payload.enabled,
      definitions,
      orgModuleRows: orgRows,
      cascadePrerequisites: Boolean(payload.cascadePrerequisites)
    });

    const changedKeys = [];
    for (const keyToEnable of plan.modulesToActivate) {
      await repo.upsertOrganizationModule(client, {
        organizationId: tenantContext.organizationId,
        moduleKey: keyToEnable,
        status: MODULE_STATUSES.ENABLED,
        disabledAt: null,
        changeReason: payload.changeReason || `Enabled module ${moduleKey}`,
        updatedBy: tenantContext.userId || null
      });
      changedKeys.push(keyToEnable);
    }

    for (const keyToDisable of plan.modulesToDisable) {
      await repo.upsertOrganizationModule(client, {
        organizationId: tenantContext.organizationId,
        moduleKey: keyToDisable,
        status: MODULE_STATUSES.DISABLED,
        disabledAt: new Date(),
        changeReason: payload.changeReason || `Disabled module ${keyToDisable}`,
        updatedBy: tenantContext.userId || null
      });
      changedKeys.push(keyToDisable);
    }

    const updatedOrgRows = await repo.listOrganizationModules(client, tenantContext.organizationId);
    const orgByKey = new Map(updatedOrgRows.map((r) => [r.module_key, r]));
    const def = definitions.find((d) => d.module_key === moduleKey);
    const serialized = domain.serializeModuleState(def, orgByKey.get(moduleKey) || null);

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: payload.enabled ? 'MODULE_ENABLED' : 'MODULE_DISABLED',
      entityType: 'ORGANIZATION_MODULE',
      entityId: orgByKey.get(moduleKey)?.id || tenantContext.organizationId,
      summary: `${payload.enabled ? 'Enabled' : 'Disabled'} module ${moduleKey}${changedKeys.length > 1 ? ` (cascaded: ${changedKeys.join(', ')})` : ''}`,
      newState: serialized,
      metadata: { changedKeys },
      outboxEventType: payload.enabled ? 'module.enabled' : 'module.disabled',
      outboxPayload: { moduleKey, changedKeys, enabled: payload.enabled },
      context
    });

    return {
      module: serialized,
      changedModules: changedKeys
    };
  });
}

// ---------------------------------------------------------------------------
// Scoped Feature Flags
// ---------------------------------------------------------------------------

async function listFeatureFlags({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const flags = await repo.listFeatureFlags(client, tenantContext.organizationId);
    const overrides = await repo.listFeatureFlagOverrides(client, tenantContext.organizationId);
    const targetUserId = query.userId || tenantContext.userId || null;
    const roleIds = await repo.getUserRoleIdsInOrg(
      client,
      tenantContext.organizationId,
      targetUserId
    );
    const evalContext = {
      companyId: query.companyId || tenantContext.companyId || null,
      branchId: query.branchId || tenantContext.branchId || null,
      roleIds,
      userId: targetUserId,
      organizationId: tenantContext.organizationId
    };

    const byFlagId = new Map();
    for (const o of overrides) {
      if (!byFlagId.has(o.feature_flag_id)) byFlagId.set(o.feature_flag_id, []);
      byFlagId.get(o.feature_flag_id).push(o);
    }

    return flags.map((flag) => {
      const flagOverrides = byFlagId.get(flag.id) || [];
      const evaluation = domain.evaluateFeatureFlagState({
        flagRow: flag,
        overrides: flagOverrides,
        context: evalContext
      });
      return {
        ...domain.serializeFeatureFlag(flag, flagOverrides),
        effectiveEnabled: evaluation.enabled,
        resolvedFromScope: evaluation.resolvedFromScope
      };
    });
  });
}

async function upsertFeatureFlag({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SYSTEM_FEATURES_MANAGE,
    scope: buildScopeGuard(payload.scopeType, payload.scopeId, tenantContext),
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyScopeTargetExists(
      client,
      tenantContext.organizationId,
      payload.scopeType,
      payload.scopeId
    );

    if (payload.scopeType === 'ORGANIZATION') {
      const flagRow = await repo.upsertFeatureFlag(client, {
        organizationId: tenantContext.organizationId,
        flagKey: payload.flagKey,
        name: payload.name || payload.flagKey,
        description: payload.description || null,
        isEnabled: payload.isEnabled,
        rolloutPercent: payload.rolloutPercent,
        updatedBy: tenantContext.userId || null
      });
      const overrides = await repo.listFeatureFlagOverrides(
        client,
        tenantContext.organizationId,
        flagRow.id
      );

      await emitConfigAuditAndOutbox(client, tenantContext, {
        action: 'FEATURE_FLAG_UPDATED',
        entityType: 'FEATURE_FLAG',
        entityId: flagRow.id,
        summary: `Set feature flag "${flagRow.flag_key}" = ${flagRow.is_enabled} (${flagRow.rollout_percent}%) at ORGANIZATION`,
        newState: domain.serializeFeatureFlag(flagRow, overrides),
        outboxEventType: 'feature_flag.updated',
        outboxPayload: { flagKey: flagRow.flag_key, isEnabled: flagRow.is_enabled },
        context
      });

      return domain.serializeFeatureFlag(flagRow, overrides);
    }

    let flagRow = await repo.findFeatureFlagByKey(
      client,
      tenantContext.organizationId,
      payload.flagKey
    );
    if (!flagRow) {
      flagRow = await repo.upsertFeatureFlag(client, {
        organizationId: tenantContext.organizationId,
        flagKey: payload.flagKey,
        name: payload.name || payload.flagKey,
        description: payload.description || null,
        isEnabled: false,
        rolloutPercent: 100,
        updatedBy: tenantContext.userId || null
      });
    }

    await repo.upsertFeatureFlagOverride(client, {
      organizationId: tenantContext.organizationId,
      featureFlagId: flagRow.id,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId,
      isEnabled: payload.isEnabled,
      rolloutPercent: payload.rolloutPercent,
      updatedBy: tenantContext.userId || null
    });

    const overrides = await repo.listFeatureFlagOverrides(
      client,
      tenantContext.organizationId,
      flagRow.id
    );

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: 'FEATURE_FLAG_OVERRIDE_UPDATED',
      entityType: 'FEATURE_FLAG',
      entityId: flagRow.id,
      summary: `Set feature flag "${flagRow.flag_key}" override = ${payload.isEnabled} at ${payload.scopeType}:${payload.scopeId}`,
      newState: domain.serializeFeatureFlag(flagRow, overrides),
      outboxEventType: 'feature_flag.override.updated',
      outboxPayload: {
        flagKey: flagRow.flag_key,
        scopeType: payload.scopeType,
        scopeId: payload.scopeId,
        isEnabled: payload.isEnabled
      },
      context
    });

    return domain.serializeFeatureFlag(flagRow, overrides);
  });
}

async function evaluateFeatureFlag({
  pool,
  tenantContext,
  flagKey,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const flagRow = await repo.findFeatureFlagByKey(client, tenantContext.organizationId, flagKey);
    if (!flagRow) {
      return { flagKey, enabled: false, resolvedFromScope: 'DEFAULT', rolloutPercent: 0 };
    }
    const overrides = await repo.listFeatureFlagOverrides(
      client,
      tenantContext.organizationId,
      flagRow.id
    );
    const targetUserId = context.userId || tenantContext.userId || null;
    const roleIds = await repo.getUserRoleIdsInOrg(
      client,
      tenantContext.organizationId,
      targetUserId
    );
    return domain.evaluateFeatureFlagState({
      flagRow,
      overrides,
      context: {
        organizationId: tenantContext.organizationId,
        companyId: context.companyId || tenantContext.companyId || null,
        branchId: context.branchId || tenantContext.branchId || null,
        roleIds,
        userId: targetUserId
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Scoped Numbering Series & Concurrency-Safe Sequence Allocation
// ---------------------------------------------------------------------------

async function listNumberingSeries({ pool, tenantContext }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const seriesList = await repo.listNumberingSeries(client, tenantContext.organizationId);
    const counters = await repo.listNumberingCounters(client, tenantContext.organizationId);
    const bySeries = new Map();
    for (const c of counters) {
      if (!bySeries.has(c.series_id)) bySeries.set(c.series_id, []);
      bySeries.get(c.series_id).push(c);
    }
    return seriesList.map((s) => domain.serializeNumberingSeries(s, bySeries.get(s.id) || []));
  });
}

async function upsertNumberingSeries({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SYSTEM_NUMBERING_MANAGE,
    scope: buildScopeGuard(payload.scopeType, payload.scopeId, tenantContext),
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyScopeTargetExists(
      client,
      tenantContext.organizationId,
      payload.scopeType,
      payload.scopeId
    );

    const { row, created } = await repo.upsertNumberingSeries(client, {
      organizationId: tenantContext.organizationId,
      documentType: payload.documentType,
      scopeType: payload.scopeType,
      scopeId: payload.scopeId || null,
      prefix: payload.prefix,
      suffix: payload.suffix,
      paddingLength: payload.paddingLength,
      includeFiscalYear: payload.includeFiscalYear,
      resetPolicy: payload.resetPolicy,
      updatedBy: tenantContext.userId || null
    });

    if (payload.nextSequence && payload.nextSequence > 1) {
      const periodKey = domain.computePeriodKey(row.reset_policy);
      await repo.initializeCounterBaseline(
        client,
        tenantContext.organizationId,
        row.id,
        periodKey,
        payload.nextSequence
      );
    }

    const counters = await repo.listNumberingCounters(
      client,
      tenantContext.organizationId,
      row.id
    );

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: created ? 'NUMBERING_SERIES_CREATED' : 'NUMBERING_SERIES_UPDATED',
      entityType: 'NUMBERING_SERIES',
      entityId: row.id,
      summary: `${created ? 'Configured' : 'Updated'} numbering series for ${row.document_type} (${row.scope_type})`,
      newState: domain.serializeNumberingSeries(row, counters),
      outboxEventType: 'configuration.numbering.updated',
      outboxPayload: {
        seriesId: row.id,
        documentType: row.document_type,
        scopeType: row.scope_type
      },
      context
    });

    return domain.serializeNumberingSeries(row, counters);
  });
}

async function allocateNextNumber({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SYSTEM_NUMBERING_MANAGE,
    scope: {
      companyId: payload.companyId || tenantContext.companyId || undefined,
      branchId: payload.branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const series = await repo.findBestMatchingNumberingSeries(
      client,
      tenantContext.organizationId,
      payload.documentType,
      {
        companyId: payload.companyId || tenantContext.companyId || null,
        branchId: payload.branchId || tenantContext.branchId || null
      }
    );

    if (!series) {
      throw new NotFoundError(
        `No numbering series configured for document type "${payload.documentType}".`
      );
    }

    const now = new Date();
    const fiscalYear = payload.fiscalYear || now.getUTCFullYear();
    const periodKey = domain.computePeriodKey(series.reset_policy, now, fiscalYear);
    const sequenceNumber = await repo.allocateSequenceAtomic(
      client,
      tenantContext.organizationId,
      series.id,
      periodKey
    );

    const formattedNumber = domain.formatSequenceNumber({
      prefix: series.prefix,
      suffix: series.suffix,
      includeFiscalYear: series.include_fiscal_year,
      fiscalYear,
      paddingLength: series.padding_length,
      sequenceNumber
    });

    await emitConfigAuditAndOutbox(client, tenantContext, {
      action: 'NUMBERING_SEQUENCE_ALLOCATED',
      entityType: 'NUMBERING_SERIES',
      entityId: series.id,
      summary: `Allocated "${formattedNumber}" for ${series.document_type} (period ${periodKey})`,
      metadata: { formattedNumber, sequenceNumber, periodKey },
      context
    });

    return {
      seriesId: series.id,
      documentType: series.document_type,
      scopeType: series.scope_type,
      periodKey,
      sequenceNumber,
      formattedNumber
    };
  });
}

module.exports = {
  inspectConfiguration,
  listConfigurationRevisions,
  upsertConfigurationEntry,
  rollbackConfigurationEntry,
  listModules,
  isModuleEnabled,
  setModuleStatus,
  listFeatureFlags,
  upsertFeatureFlag,
  evaluateFeatureFlag,
  listNumberingSeries,
  upsertNumberingSeries,
  allocateNextNumber
};
