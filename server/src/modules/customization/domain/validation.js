'use strict';

const { CUSTOM_FIELD_STATUSES, toDecimal } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError, ValidationError } = require('../../../utils/errors');
const { evaluateSafeFormula, validateFormulaExpression } = require('./sandbox');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const COMPATIBLE_WIDENING_MAP = Object.freeze({
  TEXT: new Set(['TEXT', 'LONG_TEXT']),
  INTEGER: new Set(['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE']),
  DECIMAL: new Set(['DECIMAL', 'CURRENCY', 'PERCENTAGE']),
  DATE: new Set(['DATE', 'DATETIME'])
});

function validateFieldDefinitionInput(payload, { isUpdate = false } = {}) {
  const fieldType = payload.fieldType;
  if (!isUpdate && (fieldType === 'SELECT' || fieldType === 'MULTI_SELECT')) {
    if (!Array.isArray(payload.options) || payload.options.length === 0) {
      throw new ValidationError(
        `Custom field type "${fieldType}" requires at least one allowed option.`
      );
    }
  }
  if (
    isUpdate &&
    payload.options !== undefined &&
    (fieldType === 'SELECT' || fieldType === 'MULTI_SELECT')
  ) {
    if (!Array.isArray(payload.options) || payload.options.length === 0) {
      throw new ValidationError(
        `Custom field type "${fieldType}" requires at least one allowed option.`
      );
    }
  }

  if (fieldType === 'FORMULA' || payload.formulaExpression) {
    if (!payload.formulaExpression || !String(payload.formulaExpression).trim()) {
      throw new ValidationError('FORMULA custom fields require a non-empty formulaExpression.');
    }
    validateFormulaExpression(payload.formulaExpression);
  }

  if (payload.validationRules?.pattern) {
    try {
      new RegExp(payload.validationRules.pattern);
    } catch {
      throw new ValidationError('validationRules.pattern must be a valid regular expression.');
    }
  }
}

/**
 * Protects stored business values during schema evolution cleanly.
 */
function validateFieldDefinitionEvolution(existingRow, updates, hasExistingValues) {
  if (!hasExistingValues || !updates.fieldType || updates.fieldType === existingRow.field_type) {
    return;
  }

  const allowedWidening = COMPATIBLE_WIDENING_MAP[existingRow.field_type];
  if (!allowedWidening || !allowedWidening.has(updates.fieldType)) {
    throw new BusinessRuleError(
      `Cannot change custom field "${existingRow.field_key}" from ${existingRow.field_type} to incompatible type ${updates.fieldType} while saved record values exist.`
    );
  }
}

function isEmptyCustomValue(val) {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string' && val.trim() === '') return true;
  if (Array.isArray(val) && val.length === 0) return true;
  return false;
}

/**
 * Validates and coerces one submitted runtime custom field value against its definition schema.
 */
function validateAndNormalizeFieldValue(fieldDef, rawValue) {
  if (fieldDef.field_type === 'FORMULA') {
    throw new BusinessRuleError(
      `Formula custom field "${fieldDef.field_key}" is derived automatically and cannot be assigned manually.`
    );
  }

  if (isEmptyCustomValue(rawValue)) {
    if (fieldDef.is_required) {
      throw new ValidationError(
        `Custom field "${fieldDef.label}" (${fieldDef.field_key}) is required.`
      );
    }
    return null;
  }

  const rules = fieldDef.validation_rules || {};

  switch (fieldDef.field_type) {
    case 'TEXT':
    case 'LONG_TEXT':
    case 'PHONE': {
      if (typeof rawValue !== 'string') {
        throw new ValidationError(`"${fieldDef.label}" must be a text string.`);
      }
      const val = rawValue.trim();
      if (rules.minLength !== undefined && val.length < Number(rules.minLength)) {
        throw new ValidationError(
          `"${fieldDef.label}" must be at least ${rules.minLength} characters.`
        );
      }
      if (rules.maxLength !== undefined && val.length > Number(rules.maxLength)) {
        throw new ValidationError(
          `"${fieldDef.label}" must be at most ${rules.maxLength} characters.`
        );
      }
      if (rules.pattern && !new RegExp(rules.pattern).test(val)) {
        throw new ValidationError(`"${fieldDef.label}" does not match the required pattern.`);
      }
      return val;
    }
    case 'EMAIL': {
      if (typeof rawValue !== 'string' || !EMAIL_RE.test(rawValue.trim())) {
        throw new ValidationError(`"${fieldDef.label}" must be a valid email address.`);
      }
      return rawValue.trim().toLowerCase();
    }
    case 'URL': {
      if (typeof rawValue !== 'string') {
        throw new ValidationError(`"${fieldDef.label}" must be a URL string.`);
      }
      const trimmedUrl = rawValue.trim();
      if (!/^https?:\/\/.+/i.test(trimmedUrl)) {
        throw new ValidationError(
          `"${fieldDef.label}" must start with http:// or https:// (unsafe protocols rejected).`
        );
      }
      try {
        new URL(trimmedUrl);
      } catch {
        throw new ValidationError(`"${fieldDef.label}" is not a valid URL.`);
      }
      return trimmedUrl;
    }
    case 'INTEGER': {
      const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      if (!Number.isInteger(num)) {
        throw new ValidationError(`"${fieldDef.label}" must be a whole integer.`);
      }
      if (rules.min !== undefined && num < Number(rules.min)) {
        throw new ValidationError(`"${fieldDef.label}" must be >= ${rules.min}.`);
      }
      if (rules.max !== undefined && num > Number(rules.max)) {
        throw new ValidationError(`"${fieldDef.label}" must be <= ${rules.max}.`);
      }
      return num;
    }
    case 'DECIMAL':
    case 'CURRENCY':
    case 'PERCENTAGE': {
      let dec;
      try {
        dec = toDecimal(rawValue);
      } catch {
        throw new ValidationError(`"${fieldDef.label}" must be a valid numeric value.`);
      }
      if (rules.min !== undefined && dec.lessThan(toDecimal(rules.min))) {
        throw new ValidationError(`"${fieldDef.label}" must be >= ${rules.min}.`);
      }
      if (rules.max !== undefined && dec.greaterThan(toDecimal(rules.max))) {
        throw new ValidationError(`"${fieldDef.label}" must be <= ${rules.max}.`);
      }
      const places = rules.decimalPlaces !== undefined ? Number(rules.decimalPlaces) : 4;
      return dec.toFixed(places);
    }
    case 'BOOLEAN': {
      if (typeof rawValue !== 'boolean') {
        throw new ValidationError(`"${fieldDef.label}" must be true or false.`);
      }
      return rawValue;
    }
    case 'DATE': {
      if (typeof rawValue !== 'string' || !DATE_RE.test(rawValue.trim())) {
        throw new ValidationError(`"${fieldDef.label}" must be formatted as YYYY-MM-DD.`);
      }
      const parsed = Date.parse(`${rawValue.trim()}T00:00:00Z`);
      if (Number.isNaN(parsed)) {
        throw new ValidationError(`"${fieldDef.label}" is not a calendar-valid date.`);
      }
      if (rules.minDate && rawValue.trim() < rules.minDate) {
        throw new ValidationError(`"${fieldDef.label}" cannot be earlier than ${rules.minDate}.`);
      }
      if (rules.maxDate && rawValue.trim() > rules.maxDate) {
        throw new ValidationError(`"${fieldDef.label}" cannot be later than ${rules.maxDate}.`);
      }
      return rawValue.trim();
    }
    case 'DATETIME': {
      if (typeof rawValue !== 'string' || Number.isNaN(Date.parse(rawValue.trim()))) {
        throw new ValidationError(`"${fieldDef.label}" must be a valid ISO-8601 datetime string.`);
      }
      return new Date(rawValue.trim()).toISOString();
    }
    case 'SELECT': {
      if (typeof rawValue !== 'string') {
        throw new ValidationError(`"${fieldDef.label}" must be a selected option value.`);
      }
      const validValues = new Set((fieldDef.options || []).map((o) => o.value));
      if (!validValues.has(rawValue)) {
        throw new ValidationError(
          `"${rawValue}" is not an allowed option for "${fieldDef.label}".`
        );
      }
      return rawValue;
    }
    case 'MULTI_SELECT': {
      if (!Array.isArray(rawValue)) {
        throw new ValidationError(`"${fieldDef.label}" must be an array of option values.`);
      }
      const validValues = new Set((fieldDef.options || []).map((o) => o.value));
      const deduped = Array.from(new Set(rawValue));
      for (const item of deduped) {
        if (typeof item !== 'string' || !validValues.has(item)) {
          throw new ValidationError(`"${item}" is not an allowed option for "${fieldDef.label}".`);
        }
      }
      return deduped;
    }
    case 'LOOKUP': {
      if (typeof rawValue !== 'string' || !UUID_RE.test(rawValue.trim())) {
        throw new ValidationError(`"${fieldDef.label}" must be a valid referenced record UUID.`);
      }
      return rawValue.trim();
    }
    default:
      throw new ValidationError(`Unsupported custom field type "${fieldDef.field_type}".`);
  }
}

/**
 * Evaluates permission & scope visibility cleanly so restricted fields are never returned.
 */
function canViewCustomField(fieldDef, { permissionSet, companyId = null, branchId = null } = {}) {
  if (fieldDef.view_permission) {
    if (!permissionSet || !permissionSet.has(fieldDef.view_permission)) {
      return false;
    }
  }
  const scopes = fieldDef.visible_scopes || {};
  if (Array.isArray(scopes.companyIds) && scopes.companyIds.length > 0 && companyId) {
    if (!scopes.companyIds.includes(companyId)) return false;
  }
  if (Array.isArray(scopes.branchIds) && scopes.branchIds.length > 0 && branchId) {
    if (!scopes.branchIds.includes(branchId)) return false;
  }
  return true;
}

function assertCanEditCustomField(fieldDef, { permissionSet, entityStatus = null } = {}) {
  if (fieldDef.status !== CUSTOM_FIELD_STATUSES.ACTIVE) {
    throw new BusinessRuleError(
      `Custom field "${fieldDef.label}" (${fieldDef.status}) is inactive and cannot accept edits.`
    );
  }
  if (fieldDef.edit_permission) {
    if (!permissionSet || !permissionSet.has(fieldDef.edit_permission)) {
      throw new ForbiddenError(
        `Editing custom field "${fieldDef.label}" requires permission "${fieldDef.edit_permission}".`
      );
    }
  }
  if (
    entityStatus &&
    Array.isArray(fieldDef.editable_statuses) &&
    fieldDef.editable_statuses.length > 0 &&
    !fieldDef.editable_statuses.includes(entityStatus)
  ) {
    throw new BusinessRuleError(
      `Custom field "${fieldDef.label}" is read-only when record status is "${entityStatus}".`
    );
  }
}

function toSearchableString(fieldDef, normalizedValue) {
  if (!fieldDef.is_searchable || normalizedValue === null || normalizedValue === undefined) {
    return null;
  }
  if (Array.isArray(normalizedValue)) {
    return normalizedValue.join(' ').toLowerCase();
  }
  return String(normalizedValue).trim().toLowerCase();
}

/**
 * Computes derived FORMULA custom fields safely on retrieval using visible values + optional entity fields.
 */
function resolveVisibleEntityCustomFields({
  definitions = [],
  valueRows = [],
  entityContextFields = {},
  accessContext = {}
}) {
  const storedByKey = new Map(valueRows.map((r) => [r.field_key, r.value_json]));

  // Build sandbox variable scope using stored values + safe scalar entity fields
  const rawFormulaScope = { ...entityContextFields };
  for (const def of definitions) {
    if (storedByKey.has(def.field_key)) {
      rawFormulaScope[def.field_key] = storedByKey.get(def.field_key);
    } else if (def.default_value !== null && def.default_value !== undefined) {
      rawFormulaScope[def.field_key] = def.default_value;
    }
  }

  const visibleFields = [];
  const valuesMap = {};

  for (const def of definitions) {
    if (!canViewCustomField(def, accessContext)) {
      continue;
    }

    let resolvedValue = null;
    if (def.field_type === 'FORMULA' && def.formula_expression) {
      try {
        resolvedValue = evaluateSafeFormula(def.formula_expression, rawFormulaScope);
      } catch {
        resolvedValue = null;
      }
    } else if (storedByKey.has(def.field_key)) {
      resolvedValue = storedByKey.get(def.field_key);
    } else if (def.default_value !== null && def.default_value !== undefined) {
      resolvedValue = def.default_value;
    }

    // Check conditional visibility if visibleWhenField is defined
    const scopes = def.visible_scopes || {};
    if (scopes.visibleWhenField && scopes.visibleWhenEquals !== undefined) {
      const driverValue = rawFormulaScope[scopes.visibleWhenField];
      if (driverValue !== scopes.visibleWhenEquals) {
        continue;
      }
    }

    valuesMap[def.field_key] = resolvedValue;
    visibleFields.push({
      ...serializeFieldDefinition(def),
      value: resolvedValue
    });
  }

  return { values: valuesMap, fields: visibleFields };
}

/**
 * Escapes CSV formula-injection triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) cleanly on export.
 */
function sanitizeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const str = Array.isArray(val) ? val.join('; ') : String(val);
  const needsPrefix = /^[=+\-@\t\r]/.test(str);
  const safeStr = needsPrefix ? `'${str}` : str;
  if (/[",\n\r]/.test(safeStr)) {
    return `"${safeStr.replace(/"/g, '""')}"`;
  }
  return safeStr;
}

function serializeFieldDefinition(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    entityType: row.entity_type,
    fieldKey: row.field_key,
    label: row.label,
    description: row.description || null,
    helpText: row.help_text || null,
    fieldType: row.field_type,
    isRequired: Boolean(row.is_required),
    isSearchable: Boolean(row.is_searchable),
    isExportable: Boolean(row.is_exportable),
    defaultValue: row.default_value ?? null,
    options: Array.isArray(row.options) ? row.options : [],
    validationRules: row.validation_rules || {},
    formulaExpression: row.formula_expression || null,
    viewPermission: row.view_permission || null,
    editPermission: row.edit_permission || null,
    visibleScopes: row.visible_scopes || {},
    editableStatuses: Array.isArray(row.editable_statuses) ? row.editable_statuses : [],
    sectionName: row.section_name,
    sortOrder: Number(row.sort_order),
    status: row.status,
    archivedAt: row.archived_at || null,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeFormLayout(row, versions = []) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    entityType: row.entity_type,
    formKey: row.form_key,
    name: row.name,
    layoutMode: row.layout_mode,
    sections: Array.isArray(row.sections) ? row.sections : [],
    currentVersion: Number(row.current_version),
    status: row.status,
    version: Number(row.version),
    updatedAt: row.updated_at,
    ...(versions.length > 0
      ? {
          versions: versions.map((v) => ({
            id: v.id,
            versionNumber: Number(v.version_number),
            layoutMode: v.layout_mode,
            sections: v.sections,
            changeNote: v.change_note || null,
            createdAt: v.created_at
          }))
        }
      : {})
  };
}

module.exports = {
  COMPATIBLE_WIDENING_MAP,
  validateFieldDefinitionInput,
  validateFieldDefinitionEvolution,
  isEmptyCustomValue,
  validateAndNormalizeFieldValue,
  canViewCustomField,
  assertCanEditCustomField,
  toSearchableString,
  resolveVisibleEntityCustomFields,
  sanitizeCsvCell,
  serializeFieldDefinition,
  serializeFormLayout
};
