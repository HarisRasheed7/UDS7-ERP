'use strict';

const crypto = require('crypto');
const { MODULE_STATUSES, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ValidationError } = require('../../../utils/errors');

const PRECEDENCE_ORDER = Object.freeze([
  'USER',
  'ROLE',
  'BRANCH',
  'COMPANY',
  'ORGANIZATION',
  'PLATFORM'
]);

/**
 * Validates that a candidate configuration value and scope comply with platform definition schema,
 * allowed scopes, and non-bypassable security/integrity invariants.
 */
function validateConfigAssignment({ definition, scopeType, value }) {
  if (!definition) {
    throw new ValidationError('Unknown configuration key.');
  }

  const allowedScopes = Array.isArray(definition.allowed_scopes)
    ? definition.allowed_scopes
    : ['ORGANIZATION'];
  if (!allowedScopes.includes(scopeType)) {
    throw new BusinessRuleError(
      `Configuration "${definition.config_key}" does not support scope "${scopeType}". Allowed scopes: ${allowedScopes.join(', ')}.`
    );
  }

  const rules = definition.validation_rules || {};
  if (definition.is_security_critical || rules.immutableTrue === true) {
    if (value !== true) {
      throw new BusinessRuleError(
        `Security-critical invariant "${definition.config_key}" cannot be disabled or weakened via configuration.`
      );
    }
  }

  let normalizedValue = value;

  switch (definition.value_type) {
    case 'BOOLEAN':
      if (typeof value !== 'boolean') {
        throw new ValidationError(
          `Configuration "${definition.config_key}" requires a boolean value.`
        );
      }
      break;
    case 'INTEGER': {
      const num = typeof value === 'number' ? value : Number(value);
      if (!Number.isInteger(num)) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" requires an integer value.`
        );
      }
      if (rules.min !== undefined && num < Number(rules.min)) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" must be >= ${rules.min}.`
        );
      }
      if (rules.max !== undefined && num > Number(rules.max)) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" must be <= ${rules.max}.`
        );
      }
      normalizedValue = num;
      break;
    }
    case 'DECIMAL': {
      let dec;
      try {
        dec = toDecimal(value);
      } catch {
        throw new ValidationError(
          `Configuration "${definition.config_key}" requires a valid decimal value.`
        );
      }
      if (rules.min !== undefined && dec.lessThan(toDecimal(rules.min))) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" must be >= ${rules.min}.`
        );
      }
      if (rules.max !== undefined && dec.greaterThan(toDecimal(rules.max))) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" must be <= ${rules.max}.`
        );
      }
      normalizedValue = dec.toFixed(4);
      break;
    }
    case 'STRING':
      if (typeof value !== 'string') {
        throw new ValidationError(
          `Configuration "${definition.config_key}" requires a string value.`
        );
      }
      if (rules.pattern && !new RegExp(rules.pattern).test(value)) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" does not match required pattern.`
        );
      }
      normalizedValue = value.trim();
      break;
    case 'ENUM': {
      const allowedValues = Array.isArray(rules.enumValues) ? rules.enumValues : [];
      if (typeof value !== 'string' || !allowedValues.includes(value)) {
        throw new ValidationError(
          `Configuration "${definition.config_key}" must be one of: ${allowedValues.join(', ')}.`
        );
      }
      break;
    }
    case 'JSON':
      if (value === null || typeof value !== 'object') {
        throw new ValidationError(
          `Configuration "${definition.config_key}" requires a JSON object or array.`
        );
      }
      break;
    default:
      throw new ValidationError(`Unsupported configuration valueType "${definition.value_type}".`);
  }

  return normalizedValue;
}

/**
 * Deterministic scope inheritance resolution:
 * USER -> ROLE -> BRANCH -> COMPANY -> ORGANIZATION -> PLATFORM default.
 */
function resolveScopedConfiguration({ definition, entries = [], context = {} }) {
  const { companyId = null, branchId = null, roleIds = [], userId = null } = context;

  const normalizedRoleSet = new Set(Array.isArray(roleIds) ? roleIds.map(String) : []);
  const byScope = new Map();

  for (const row of entries) {
    if (row.config_key !== definition.config_key) continue;
    if (row.scope_type === 'ORGANIZATION') {
      byScope.set('ORGANIZATION', row);
    } else if (row.scope_type === 'COMPANY' && companyId && row.scope_id === companyId) {
      byScope.set('COMPANY', row);
    } else if (row.scope_type === 'BRANCH' && branchId && row.scope_id === branchId) {
      byScope.set('BRANCH', row);
    } else if (
      row.scope_type === 'ROLE' &&
      row.scope_id &&
      normalizedRoleSet.has(String(row.scope_id))
    ) {
      const existingRoleEntry = byScope.get('ROLE');
      if (
        !existingRoleEntry ||
        String(row.scope_id).localeCompare(String(existingRoleEntry.scope_id)) < 0
      ) {
        byScope.set('ROLE', row);
      }
    } else if (row.scope_type === 'USER' && userId && row.scope_id === userId) {
      byScope.set('USER', row);
    }
  }

  const inheritanceChain = [];
  for (const scope of ['PLATFORM', 'ORGANIZATION', 'COMPANY', 'BRANCH', 'ROLE', 'USER']) {
    if (scope === 'PLATFORM') {
      inheritanceChain.push({
        scopeType: 'PLATFORM',
        scopeId: null,
        value: definition.default_value,
        isDefault: true
      });
    } else if (byScope.has(scope)) {
      const matched = byScope.get(scope);
      inheritanceChain.push({
        scopeType: scope,
        scopeId: matched.scope_id || null,
        entryId: matched.id,
        value: matched.value_json,
        version: Number(matched.version),
        isLocked: Boolean(matched.is_locked)
      });
    }
  }

  let effectiveEntry = null;
  let resolvedFromScope = 'PLATFORM';
  for (const scope of PRECEDENCE_ORDER) {
    if (scope === 'PLATFORM') break;
    if (byScope.has(scope)) {
      effectiveEntry = byScope.get(scope);
      resolvedFromScope = scope;
      break;
    }
  }

  return {
    configKey: definition.config_key,
    category: definition.category,
    label: definition.label,
    valueType: definition.value_type,
    isSecurityCritical: Boolean(definition.is_security_critical),
    isLockable: Boolean(definition.is_lockable),
    allowedScopes: definition.allowed_scopes || ['ORGANIZATION'],
    validationRules: definition.validation_rules || {},
    defaultValue: definition.default_value,
    effectiveValue: effectiveEntry ? effectiveEntry.value_json : definition.default_value,
    resolvedFromScope,
    resolvedFromScopeId: effectiveEntry ? effectiveEntry.scope_id || null : null,
    activeEntryId: effectiveEntry ? effectiveEntry.id : null,
    activeVersion: effectiveEntry ? Number(effectiveEntry.version) : 0,
    isLocked: effectiveEntry ? Boolean(effectiveEntry.is_locked) : false,
    inheritanceChain
  };
}

/**
 * Enforces module enablement DAG dependencies on activation and deactivation.
 */
function validateModuleStateTransition({
  moduleKey,
  targetEnabled,
  definitions = [],
  orgModuleRows = [],
  cascadePrerequisites = false
}) {
  const defMap = new Map(definitions.map((d) => [d.module_key, d]));
  const targetDef = defMap.get(moduleKey);
  if (!targetDef) {
    throw new ValidationError(`Unknown ERP module "${moduleKey}".`);
  }

  const effectiveEnabled = new Map();
  for (const def of definitions) {
    effectiveEnabled.set(def.module_key, Boolean(def.default_enabled));
  }
  for (const row of orgModuleRows) {
    effectiveEnabled.set(row.module_key, row.status === MODULE_STATUSES.ENABLED);
  }

  if (!targetEnabled) {
    if (targetDef.is_core) {
      throw new BusinessRuleError(`Core foundation module "${moduleKey}" cannot be disabled.`);
    }

    const activeDependents = [];
    for (const def of definitions) {
      if (def.module_key === moduleKey) continue;
      const deps = Array.isArray(def.dependencies) ? def.dependencies : [];
      if (deps.includes(moduleKey) && effectiveEnabled.get(def.module_key)) {
        activeDependents.push(def.module_key);
      }
    }

    if (activeDependents.length > 0) {
      throw new BusinessRuleError(
        `Cannot disable module "${moduleKey}" while dependent module(s) remain enabled: ${activeDependents.join(', ')}.`
      );
    }

    return { modulesToActivate: [], modulesToDisable: [moduleKey] };
  }

  // Activating: resolve missing transitive prerequisites in topological order
  const missingOrder = [];
  const visited = new Set();

  function collectPrerequisites(key) {
    const def = defMap.get(key);
    if (!def) return;
    const deps = Array.isArray(def.dependencies) ? def.dependencies : [];
    for (const dep of deps) {
      if (!visited.has(dep)) {
        visited.add(dep);
        collectPrerequisites(dep);
        if (!effectiveEnabled.get(dep)) {
          missingOrder.push(dep);
        }
      }
    }
  }

  collectPrerequisites(moduleKey);

  if (missingOrder.length > 0 && !cascadePrerequisites) {
    throw new BusinessRuleError(
      `Cannot enable module "${moduleKey}" until required dependencies are enabled: ${missingOrder.join(', ')}.`
    );
  }

  return {
    modulesToActivate: [...missingOrder, moduleKey],
    modulesToDisable: []
  };
}

/**
 * Evaluates a scoped feature flag cleanly without replacing authorization permissions.
 */
function evaluateFeatureFlagState({ flagRow, overrides = [], context = {} }) {
  if (!flagRow)
    return { flagKey: null, enabled: false, resolvedFromScope: 'DEFAULT', bucket: null };

  const {
    companyId = null,
    branchId = null,
    roleIds = [],
    userId = null,
    organizationId = flagRow.organization_id
  } = context;
  const roleSet = new Set(Array.isArray(roleIds) ? roleIds.map(String) : []);

  let selectedOverride = null;
  let resolvedFromScope = 'ORGANIZATION';

  const candidates = [
    { scope: 'USER', match: (o) => o.scope_type === 'USER' && userId && o.scope_id === userId },
    {
      scope: 'ROLE',
      match: (o) => o.scope_type === 'ROLE' && roleSet.has(String(o.scope_id))
    },
    {
      scope: 'BRANCH',
      match: (o) => o.scope_type === 'BRANCH' && branchId && o.scope_id === branchId
    },
    {
      scope: 'COMPANY',
      match: (o) => o.scope_type === 'COMPANY' && companyId && o.scope_id === companyId
    }
  ];

  for (const candidate of candidates) {
    const matched = overrides.find(candidate.match);
    if (matched) {
      selectedOverride = matched;
      resolvedFromScope = candidate.scope;
      break;
    }
  }

  const baseEnabled = selectedOverride
    ? Boolean(selectedOverride.is_enabled)
    : Boolean(flagRow.is_enabled);
  const rolloutPercent = selectedOverride
    ? Number(selectedOverride.rollout_percent)
    : Number(flagRow.rollout_percent);

  if (!baseEnabled || rolloutPercent <= 0) {
    return {
      flagKey: flagRow.flag_key,
      enabled: false,
      resolvedFromScope,
      rolloutPercent
    };
  }

  if (rolloutPercent >= 100) {
    return {
      flagKey: flagRow.flag_key,
      enabled: true,
      resolvedFromScope,
      rolloutPercent
    };
  }

  const subjectKey = `${flagRow.flag_key}:${organizationId}:${userId || 'org'}`;
  const digest = crypto.createHash('sha256').update(subjectKey).digest();
  const bucket = digest.readUInt16BE(0) % 100;

  return {
    flagKey: flagRow.flag_key,
    enabled: bucket < rolloutPercent,
    resolvedFromScope,
    rolloutPercent,
    bucket
  };
}

function computePeriodKey(resetPolicy, now = new Date(), explicitFiscalYear = null) {
  const year = explicitFiscalYear || now.getUTCFullYear();
  if (resetPolicy === 'NONE') return 'ALL';
  if (resetPolicy === 'MONTHLY') {
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }
  return String(year);
}

function formatSequenceNumber({
  prefix = '',
  suffix = '',
  includeFiscalYear = true,
  fiscalYear = new Date().getUTCFullYear(),
  paddingLength = 6,
  sequenceNumber = 1
}) {
  const padded = String(sequenceNumber).padStart(Number(paddingLength) || 6, '0');
  const yearPart = includeFiscalYear ? `${fiscalYear}-` : '';
  return `${prefix || ''}${yearPart}${padded}${suffix || ''}`;
}

function serializeConfigEntry(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    configKey: row.config_key,
    scopeType: row.scope_type,
    scopeId: row.scope_id || null,
    value: row.value_json,
    isLocked: Boolean(row.is_locked),
    lockReason: row.lock_reason || null,
    version: Number(row.version),
    updatedBy: row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeConfigRevision(row) {
  if (!row) return null;
  return {
    id: row.id,
    entryId: row.entry_id,
    configKey: row.config_key,
    scopeType: row.scope_type,
    scopeId: row.scope_id || null,
    versionNumber: Number(row.version_number),
    previousValue: row.previous_value,
    newValue: row.new_value,
    revisionStatus: row.revision_status,
    changeReason: row.change_reason || null,
    actorUserId: row.actor_user_id || null,
    createdAt: row.created_at
  };
}

function serializeModuleState(defRow, orgRow = null) {
  const status = orgRow
    ? orgRow.status
    : defRow.default_enabled
      ? MODULE_STATUSES.ENABLED
      : MODULE_STATUSES.DISABLED;
  return {
    moduleKey: defRow.module_key,
    name: defRow.name,
    category: defRow.category,
    description: defRow.description || null,
    dependencies: Array.isArray(defRow.dependencies) ? defRow.dependencies : [],
    isCore: Boolean(defRow.is_core),
    defaultEnabled: Boolean(defRow.default_enabled),
    status,
    enabled: status === MODULE_STATUSES.ENABLED,
    disabledAt: orgRow?.disabled_at || null,
    changeReason: orgRow?.change_reason || null,
    version: orgRow ? Number(orgRow.version) : 1,
    updatedAt: orgRow?.updated_at || defRow.updated_at
  };
}

function serializeFeatureFlag(flagRow, overrides = []) {
  return {
    id: flagRow.id,
    organizationId: flagRow.organization_id,
    flagKey: flagRow.flag_key,
    name: flagRow.name,
    description: flagRow.description || null,
    isEnabled: Boolean(flagRow.is_enabled),
    rolloutPercent: Number(flagRow.rollout_percent),
    version: Number(flagRow.version),
    updatedBy: flagRow.updated_by || null,
    updatedAt: flagRow.updated_at,
    overrides: overrides.map((o) => ({
      id: o.id,
      scopeType: o.scope_type,
      scopeId: o.scope_id,
      isEnabled: Boolean(o.is_enabled),
      rolloutPercent: Number(o.rollout_percent),
      updatedAt: o.updated_at
    }))
  };
}

function serializeNumberingSeries(row, counters = []) {
  return {
    id: row.id,
    organizationId: row.organization_id,
    documentType: row.document_type,
    scopeType: row.scope_type,
    scopeId: row.scope_id || null,
    prefix: row.prefix || '',
    suffix: row.suffix || '',
    paddingLength: Number(row.padding_length),
    includeFiscalYear: Boolean(row.include_fiscal_year),
    resetPolicy: row.reset_policy,
    version: Number(row.version),
    updatedAt: row.updated_at,
    counters: counters.map((c) => ({
      id: c.id,
      periodKey: c.period_key,
      lastSequence: Number(c.last_sequence),
      updatedAt: c.updated_at
    }))
  };
}

module.exports = {
  PRECEDENCE_ORDER,
  validateConfigAssignment,
  resolveScopedConfiguration,
  validateModuleStateTransition,
  evaluateFeatureFlagState,
  computePeriodKey,
  formatSequenceNumber,
  serializeConfigEntry,
  serializeConfigRevision,
  serializeModuleState,
  serializeFeatureFlag,
  serializeNumberingSeries
};
