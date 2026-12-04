'use strict';

const { ConflictError, NotFoundError } = require('../../../../utils/errors');

async function listConfigDefinitions(client, filters = {}) {
  const params = [];
  const conditions = [];
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`category = $${params.length}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await client.query(
    `SELECT * FROM platform_configuration_definitions ${whereSql} ORDER BY category ASC, config_key ASC`,
    params
  );
  return res.rows;
}

async function findConfigDefinition(client, configKey) {
  const res = await client.query(
    `SELECT * FROM platform_configuration_definitions WHERE config_key = $1`,
    [configKey]
  );
  return res.rows[0] || null;
}

async function listPlatformModuleDefinitions(client) {
  const res = await client.query(
    `SELECT * FROM platform_module_definitions ORDER BY sort_order ASC, module_key ASC`
  );
  return res.rows;
}

async function findPlatformModuleDefinition(client, moduleKey) {
  const res = await client.query(
    `SELECT * FROM platform_module_definitions WHERE module_key = $1`,
    [moduleKey]
  );
  return res.rows[0] || null;
}

async function verifyScopeTargetExists(client, organizationId, scopeType, scopeId) {
  if (scopeType === 'ORGANIZATION') return true;
  if (!scopeId) {
    throw new NotFoundError(`Scope target ID is required for "${scopeType}".`);
  }

  let sql;
  if (scopeType === 'COMPANY') {
    sql = `SELECT id FROM companies WHERE organization_id = $1 AND id = $2`;
  } else if (scopeType === 'BRANCH') {
    sql = `SELECT id FROM branches WHERE organization_id = $1 AND id = $2`;
  } else if (scopeType === 'ROLE') {
    sql = `SELECT id FROM roles WHERE organization_id = $1 AND id = $2`;
  } else if (scopeType === 'USER') {
    sql = `SELECT user_id AS id FROM organization_memberships WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'`;
  } else {
    throw new NotFoundError(`Unsupported scopeType "${scopeType}".`);
  }

  const res = await client.query(sql, [organizationId, scopeId]);
  if (res.rowCount === 0) {
    throw new NotFoundError(
      `Target ${scopeType} (${scopeId}) was not found inside active organization.`
    );
  }
  return true;
}

async function getUserRoleIdsInOrg(client, organizationId, userId) {
  if (!userId) return [];
  const res = await client.query(
    `SELECT DISTINCT role_id
     FROM user_role_assignments
     WHERE organization_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
    [organizationId, userId]
  );
  return res.rows.map((r) => r.role_id);
}

async function listConfigEntries(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['organization_id = $1'];

  if (filters.configKey) {
    params.push(filters.configKey);
    conditions.push(`config_key = $${params.length}`);
  }
  if (filters.scopeType) {
    params.push(filters.scopeType);
    conditions.push(`scope_type = $${params.length}`);
  }

  const res = await client.query(
    `SELECT * FROM configuration_entries
     WHERE ${conditions.join(' AND ')}
     ORDER BY config_key ASC, scope_type ASC, updated_at DESC`,
    params
  );
  return res.rows;
}

async function findConfigEntryById(client, organizationId, entryId) {
  const res = await client.query(
    `SELECT * FROM configuration_entries WHERE organization_id = $1 AND id = $2`,
    [organizationId, entryId]
  );
  return res.rows[0] || null;
}

async function findConfigEntryByScope(client, organizationId, configKey, scopeType, scopeId) {
  const res = await client.query(
    `SELECT * FROM configuration_entries
     WHERE organization_id = $1
       AND config_key = $2
       AND scope_type = $3
       AND COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid) =
           COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [organizationId, configKey, scopeType, scopeId || null]
  );
  return res.rows[0] || null;
}

async function insertConfigEntry(client, payload) {
  const res = await client.query(
    `INSERT INTO configuration_entries
       (organization_id, config_key, scope_type, scope_id, value_json, is_locked, lock_reason, updated_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
     RETURNING *`,
    [
      payload.organizationId,
      payload.configKey,
      payload.scopeType,
      payload.scopeId || null,
      JSON.stringify(payload.value),
      Boolean(payload.isLocked),
      payload.isLocked ? payload.lockReason || 'Locked by administrator' : null,
      payload.updatedBy || null
    ]
  );
  return res.rows[0];
}

async function updateConfigEntry(
  client,
  organizationId,
  entryId,
  { value, isLocked, lockReason, updatedBy },
  expectedVersion
) {
  const sets = [];
  const params = [organizationId, entryId];

  if (value !== undefined) {
    params.push(JSON.stringify(value));
    sets.push(`value_json = $${params.length}::jsonb`);
  }
  if (isLocked !== undefined) {
    params.push(Boolean(isLocked));
    sets.push(`is_locked = $${params.length}`);
    params.push(isLocked ? lockReason || 'Locked by administrator' : null);
    sets.push(`lock_reason = $${params.length}`);
  }
  params.push(updatedBy || null);
  sets.push(`updated_by = $${params.length}`);
  sets.push('version = version + 1');

  let guard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    guard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE configuration_entries
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2${guard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const existing = await findConfigEntryById(client, organizationId, entryId);
    if (!existing) {
      throw new NotFoundError('Configuration entry was not found.');
    }
    throw new ConflictError('Configuration entry was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function listRevisionsForEntry(client, organizationId, entryId) {
  const res = await client.query(
    `SELECT * FROM configuration_revisions
     WHERE organization_id = $1 AND entry_id = $2
     ORDER BY version_number DESC`,
    [organizationId, entryId]
  );
  return res.rows;
}

async function findRevision(client, organizationId, entryId, { targetRevisionId, targetVersionNumber }) {
  if (targetRevisionId) {
    const res = await client.query(
      `SELECT * FROM configuration_revisions
       WHERE organization_id = $1 AND entry_id = $2 AND id = $3`,
      [organizationId, entryId, targetRevisionId]
    );
    return res.rows[0] || null;
  }
  if (targetVersionNumber !== undefined && targetVersionNumber !== null) {
    const res = await client.query(
      `SELECT * FROM configuration_revisions
       WHERE organization_id = $1 AND entry_id = $2 AND version_number = $3`,
      [organizationId, entryId, Number(targetVersionNumber)]
    );
    return res.rows[0] || null;
  }

  // Fallback: immediate previous revision before current version
  const res = await client.query(
    `SELECT * FROM configuration_revisions
     WHERE organization_id = $1 AND entry_id = $2
     ORDER BY version_number DESC
     OFFSET 1 LIMIT 1`,
    [organizationId, entryId]
  );
  return res.rows[0] || null;
}

async function markActiveRevisionStatus(client, organizationId, entryId, nextStatus) {
  await client.query(
    `UPDATE configuration_revisions
     SET revision_status = $3
     WHERE organization_id = $1 AND entry_id = $2 AND revision_status = 'ACTIVE'`,
    [organizationId, entryId, nextStatus]
  );
}

async function insertConfigRevision(client, payload) {
  const res = await client.query(
    `INSERT INTO configuration_revisions
       (organization_id, entry_id, config_key, scope_type, scope_id, version_number,
        previous_value, new_value, revision_status, change_reason, actor_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11)
     RETURNING *`,
    [
      payload.organizationId,
      payload.entryId,
      payload.configKey,
      payload.scopeType,
      payload.scopeId || null,
      payload.versionNumber,
      payload.previousValue !== undefined ? JSON.stringify(payload.previousValue) : null,
      JSON.stringify(payload.newValue),
      payload.revisionStatus || 'ACTIVE',
      payload.changeReason || null,
      payload.actorUserId || null
    ]
  );
  return res.rows[0];
}

async function listOrganizationModules(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM organization_modules WHERE organization_id = $1`,
    [organizationId]
  );
  return res.rows;
}

async function upsertOrganizationModule(
  client,
  { organizationId, moduleKey, status, disabledAt, changeReason, updatedBy }
) {
  const res = await client.query(
    `INSERT INTO organization_modules
       (organization_id, module_key, status, disabled_at, change_reason, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, module_key)
     DO UPDATE SET
       status = EXCLUDED.status,
       disabled_at = EXCLUDED.disabled_at,
       change_reason = EXCLUDED.change_reason,
       updated_by = EXCLUDED.updated_by,
       version = organization_modules.version + 1
     RETURNING *`,
    [
      organizationId,
      moduleKey,
      status,
      disabledAt || null,
      changeReason || null,
      updatedBy || null
    ]
  );
  return res.rows[0];
}

async function listFeatureFlags(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM feature_flags WHERE organization_id = $1 ORDER BY flag_key ASC`,
    [organizationId]
  );
  return res.rows;
}

async function listFeatureFlagOverrides(client, organizationId, flagId = null) {
  const params = [organizationId];
  let whereFlag = '';
  if (flagId) {
    params.push(flagId);
    whereFlag = ` AND feature_flag_id = $2`;
  }
  const res = await client.query(
    `SELECT * FROM feature_flag_overrides
     WHERE organization_id = $1${whereFlag}
     ORDER BY scope_type ASC, created_at ASC`,
    params
  );
  return res.rows;
}

async function findFeatureFlagByKey(client, organizationId, flagKey) {
  const res = await client.query(
    `SELECT * FROM feature_flags WHERE organization_id = $1 AND flag_key = $2`,
    [organizationId, flagKey]
  );
  return res.rows[0] || null;
}

async function upsertFeatureFlag(
  client,
  { organizationId, flagKey, name, description, isEnabled, rolloutPercent, updatedBy }
) {
  const res = await client.query(
    `INSERT INTO feature_flags
       (organization_id, flag_key, name, description, is_enabled, rollout_percent, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (organization_id, flag_key)
     DO UPDATE SET
       name = COALESCE(NULLIF(EXCLUDED.name, ''), feature_flags.name),
       description = COALESCE(EXCLUDED.description, feature_flags.description),
       is_enabled = EXCLUDED.is_enabled,
       rollout_percent = EXCLUDED.rollout_percent,
       updated_by = EXCLUDED.updated_by,
       version = feature_flags.version + 1
     RETURNING *`,
    [
      organizationId,
      flagKey,
      name || flagKey,
      description || null,
      Boolean(isEnabled),
      Number(rolloutPercent),
      updatedBy || null
    ]
  );
  return res.rows[0];
}

async function upsertFeatureFlagOverride(
  client,
  { organizationId, featureFlagId, scopeType, scopeId, isEnabled, rolloutPercent, updatedBy }
) {
  const res = await client.query(
    `INSERT INTO feature_flag_overrides
       (organization_id, feature_flag_id, scope_type, scope_id, is_enabled, rollout_percent, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (organization_id, feature_flag_id, scope_type, scope_id)
     DO UPDATE SET
       is_enabled = EXCLUDED.is_enabled,
       rollout_percent = EXCLUDED.rollout_percent,
       updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [
      organizationId,
      featureFlagId,
      scopeType,
      scopeId,
      Boolean(isEnabled),
      Number(rolloutPercent),
      updatedBy || null
    ]
  );
  return res.rows[0];
}

async function deleteFeatureFlagOverride(client, organizationId, flagId, overrideId) {
  const res = await client.query(
    `DELETE FROM feature_flag_overrides
     WHERE organization_id = $1 AND feature_flag_id = $2 AND id = $3
     RETURNING *`,
    [organizationId, flagId, overrideId]
  );
  return res.rows[0] || null;
}

async function listNumberingSeries(client, organizationId) {
  const res = await client.query(
    `SELECT * FROM numbering_series
     WHERE organization_id = $1
     ORDER BY document_type ASC, scope_type ASC`,
    [organizationId]
  );
  return res.rows;
}

async function listNumberingCounters(client, organizationId, seriesId = null) {
  const params = [organizationId];
  let whereSeries = '';
  if (seriesId) {
    params.push(seriesId);
    whereSeries = ` AND series_id = $2`;
  }
  const res = await client.query(
    `SELECT * FROM numbering_counters
     WHERE organization_id = $1${whereSeries}
     ORDER BY period_key DESC`,
    params
  );
  return res.rows;
}

async function findNumberingSeriesByScope(client, organizationId, documentType, scopeType, scopeId) {
  const res = await client.query(
    `SELECT * FROM numbering_series
     WHERE organization_id = $1
       AND document_type = $2
       AND scope_type = $3
       AND COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid) =
           COALESCE($4::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
    [organizationId, documentType, scopeType, scopeId || null]
  );
  return res.rows[0] || null;
}

async function findBestMatchingNumberingSeries(
  client,
  organizationId,
  documentType,
  { companyId = null, branchId = null } = {}
) {
  if (branchId) {
    const branchMatch = await findNumberingSeriesByScope(
      client,
      organizationId,
      documentType,
      'BRANCH',
      branchId
    );
    if (branchMatch) return branchMatch;
  }
  if (companyId) {
    const companyMatch = await findNumberingSeriesByScope(
      client,
      organizationId,
      documentType,
      'COMPANY',
      companyId
    );
    if (companyMatch) return companyMatch;
  }
  return findNumberingSeriesByScope(client, organizationId, documentType, 'ORGANIZATION', null);
}

async function upsertNumberingSeries(client, payload) {
  const existing = await findNumberingSeriesByScope(
    client,
    payload.organizationId,
    payload.documentType,
    payload.scopeType,
    payload.scopeId
  );

  if (existing) {
    const res = await client.query(
      `UPDATE numbering_series
       SET prefix = $3,
           suffix = $4,
           padding_length = $5,
           include_fiscal_year = $6,
           reset_policy = $7,
           updated_by = $8,
           version = version + 1
       WHERE organization_id = $1 AND id = $2
       RETURNING *`,
      [
        payload.organizationId,
        existing.id,
        payload.prefix ?? existing.prefix,
        payload.suffix ?? existing.suffix,
        payload.paddingLength ?? existing.padding_length,
        payload.includeFiscalYear ?? existing.include_fiscal_year,
        payload.resetPolicy ?? existing.reset_policy,
        payload.updatedBy || null
      ]
    );
    return { row: res.rows[0], created: false };
  }

  const res = await client.query(
    `INSERT INTO numbering_series
       (organization_id, document_type, scope_type, scope_id, prefix, suffix,
        padding_length, include_fiscal_year, reset_policy, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      payload.organizationId,
      payload.documentType,
      payload.scopeType,
      payload.scopeId || null,
      payload.prefix || '',
      payload.suffix || '',
      payload.paddingLength || 6,
      payload.includeFiscalYear !== false,
      payload.resetPolicy || 'YEARLY',
      payload.updatedBy || null
    ]
  );
  return { row: res.rows[0], created: true };
}

async function initializeCounterBaseline(client, organizationId, seriesId, periodKey, nextSequence) {
  const baseline = Math.max(0, Number(nextSequence) - 1);
  await client.query(
    `INSERT INTO numbering_counters (organization_id, series_id, period_key, last_sequence)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, series_id, period_key)
     DO UPDATE SET last_sequence = GREATEST(numbering_counters.last_sequence, EXCLUDED.last_sequence)`,
    [organizationId, seriesId, periodKey, baseline]
  );
}

async function allocateSequenceAtomic(client, organizationId, seriesId, periodKey) {
  const res = await client.query(
    `INSERT INTO numbering_counters (organization_id, series_id, period_key, last_sequence)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (organization_id, series_id, period_key)
     DO UPDATE SET last_sequence = numbering_counters.last_sequence + 1
     RETURNING last_sequence`,
    [organizationId, seriesId, periodKey]
  );
  return Number(res.rows[0].last_sequence);
}

module.exports = {
  listConfigDefinitions,
  findConfigDefinition,
  listPlatformModuleDefinitions,
  findPlatformModuleDefinition,
  verifyScopeTargetExists,
  getUserRoleIdsInOrg,
  listConfigEntries,
  findConfigEntryById,
  findConfigEntryByScope,
  insertConfigEntry,
  updateConfigEntry,
  listRevisionsForEntry,
  findRevision,
  markActiveRevisionStatus,
  insertConfigRevision,
  listOrganizationModules,
  upsertOrganizationModule,
  listFeatureFlags,
  listFeatureFlagOverrides,
  findFeatureFlagByKey,
  upsertFeatureFlag,
  upsertFeatureFlagOverride,
  deleteFeatureFlagOverride,
  listNumberingSeries,
  listNumberingCounters,
  findNumberingSeriesByScope,
  findBestMatchingNumberingSeries,
  upsertNumberingSeries,
  initializeCounterBaseline,
  allocateSequenceAtomic
};
