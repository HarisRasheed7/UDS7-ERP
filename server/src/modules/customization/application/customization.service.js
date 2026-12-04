'use strict';

const { AUDIT_OUTCOMES, CUSTOM_FIELD_STATUSES } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { getEffectivePermissions } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain/validation');
const { evaluateSafeFormula, validateFormulaExpression } = require('../domain/sandbox');
const repo = require('../infrastructure/repositories/customization.repository');

async function emitCustomizationAuditAndOutbox(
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
    module: 'customization',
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

async function resolveCallerPermissionSet({ pool, tenantContext, tenantCache = null }) {
  const effective = await getEffectivePermissions({
    pool,
    tenantContext,
    tenantCache
  });
  const denied = new Set(effective.deniedPermissions || []);
  return new Set((effective.permissions || []).filter((code) => !denied.has(code)));
}

// ---------------------------------------------------------------------------
// Custom Field Definitions & Lifecycle Evolution
// ---------------------------------------------------------------------------

async function listCustomFields({ pool, tenantContext, tenantCache = null, query = {} }) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const rows = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
      entityType: query.entityType || undefined,
      status: query.status || undefined
    });

    const visibleRows =
      query.includeRestricted === 'true'
        ? rows
        : rows.filter((row) =>
            domain.canViewCustomField(row, {
              permissionSet,
              companyId: query.companyId || tenantContext.companyId || null,
              branchId: query.branchId || tenantContext.branchId || null
            })
          );

    return visibleRows.map(domain.serializeFieldDefinition);
  });
}

async function createCustomField({ pool, tenantContext, payload, context = {} }) {
  domain.validateFieldDefinitionInput(payload, { isUpdate: false });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertFieldDefinition(client, {
      ...payload,
      organizationId: tenantContext.organizationId,
      createdBy: tenantContext.userId || null,
      updatedBy: tenantContext.userId || null
    });

    const serialized = domain.serializeFieldDefinition(created);
    await emitCustomizationAuditAndOutbox(client, tenantContext, {
      action: 'CUSTOM_FIELD_CREATED',
      entityType: 'CUSTOM_FIELD_DEFINITION',
      entityId: created.id,
      summary: `Defined custom field "${created.field_key}" (${created.field_type}) on ${created.entity_type}`,
      newState: serialized,
      outboxEventType: 'customization.field.created',
      outboxPayload: {
        fieldId: created.id,
        entityType: created.entity_type,
        fieldKey: created.field_key
      },
      context
    });

    return {
      field: serialized,
      etag: formatEtag(created.version)
    };
  });
}

async function updateCustomField({
  pool,
  tenantContext,
  fieldId,
  payload,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findFieldDefinitionById(
      client,
      tenantContext.organizationId,
      fieldId
    );
    if (!existing) {
      throw new NotFoundError('Custom field definition was not found.');
    }

    const expectedVersion = assertOptimisticLock(ifMatch, existing.version);

    const candidateType = payload.fieldType || existing.field_type;
    domain.validateFieldDefinitionInput(
      {
        ...payload,
        fieldType: candidateType,
        formulaExpression:
          payload.formulaExpression !== undefined
            ? payload.formulaExpression
            : existing.formula_expression
      },
      { isUpdate: true }
    );

    const hasValues = await repo.hasStoredValuesForField(
      client,
      tenantContext.organizationId,
      fieldId
    );
    domain.validateFieldDefinitionEvolution(existing, payload, hasValues);

    const archivedAt =
      payload.status === CUSTOM_FIELD_STATUSES.ARCHIVED
        ? new Date()
        : payload.status === CUSTOM_FIELD_STATUSES.ACTIVE
          ? null
          : undefined;

    const updated = await repo.updateFieldDefinition(
      client,
      tenantContext.organizationId,
      fieldId,
      {
        ...payload,
        archivedAt,
        updatedBy: tenantContext.userId || null
      },
      expectedVersion
    );

    const serialized = domain.serializeFieldDefinition(updated);
    await emitCustomizationAuditAndOutbox(client, tenantContext, {
      action: 'CUSTOM_FIELD_UPDATED',
      entityType: 'CUSTOM_FIELD_DEFINITION',
      entityId: updated.id,
      summary: `Updated custom field "${updated.field_key}" on ${updated.entity_type} (v${updated.version})`,
      previousState: domain.serializeFieldDefinition(existing),
      newState: serialized,
      outboxEventType: 'customization.field.updated',
      outboxPayload: {
        fieldId: updated.id,
        fieldKey: updated.field_key,
        status: updated.status
      },
      context
    });

    return {
      field: serialized,
      etag: formatEtag(updated.version)
    };
  });
}

async function setCustomFieldArchiveState({
  pool,
  tenantContext,
  fieldId,
  archive = true,
  ifMatch,
  context = {}
}) {
  return updateCustomField({
    pool,
    tenantContext,
    fieldId,
    payload: {
      status: archive ? CUSTOM_FIELD_STATUSES.ARCHIVED : CUSTOM_FIELD_STATUSES.ACTIVE
    },
    ifMatch,
    context
  });
}

// ---------------------------------------------------------------------------
// Metadata-Driven Form Layouts & Versioning
// ---------------------------------------------------------------------------

async function listFormLayouts({ pool, tenantContext, query = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const layouts = await repo.listFormLayouts(
      client,
      tenantContext.organizationId,
      query.entityType || null
    );
    const enriched = [];
    for (const layout of layouts) {
      const versions = await repo.listFormVersions(client, tenantContext.organizationId, layout.id);
      enriched.push(domain.serializeFormLayout(layout, versions));
    }
    return enriched;
  });
}

async function upsertFormLayout({ pool, tenantContext, payload, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const defs = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
      entityType: payload.entityType
    });
    const knownKeys = new Set(defs.map((d) => d.field_key));
    for (const section of payload.sections) {
      for (const fk of section.fieldKeys || []) {
        if (!knownKeys.has(fk)) {
          throw new BusinessRuleError(
            `Form section "${section.title}" references undefined field "${fk}" for entity ${payload.entityType}.`
          );
        }
      }
    }

    const { layout, created } = await repo.upsertFormLayout(client, {
      organizationId: tenantContext.organizationId,
      entityType: payload.entityType,
      formKey: payload.formKey || 'default_form',
      name: payload.name,
      layoutMode: payload.layoutMode,
      sections: payload.sections,
      changeNote: payload.changeNote || null,
      updatedBy: tenantContext.userId || null
    });

    const versions = await repo.listFormVersions(client, tenantContext.organizationId, layout.id);
    const serialized = domain.serializeFormLayout(layout, versions);

    await emitCustomizationAuditAndOutbox(client, tenantContext, {
      action: created ? 'CUSTOM_FORM_CREATED' : 'CUSTOM_FORM_VERSION_PUBLISHED',
      entityType: 'CUSTOM_FORM_LAYOUT',
      entityId: layout.id,
      summary: `${created ? 'Created' : 'Published'} form "${layout.name}" (${layout.entity_type}) v${layout.current_version}`,
      newState: serialized,
      outboxEventType: 'customization.form.updated',
      outboxPayload: {
        layoutId: layout.id,
        entityType: layout.entity_type,
        currentVersion: layout.current_version
      },
      context
    });

    return serialized;
  });
}

// ---------------------------------------------------------------------------
// In-Transaction Helpers (Clean Facade for Phase 13/14 & Standalone APIs)
// ---------------------------------------------------------------------------

async function getEntityCustomFieldsInTx(
  client,
  tenantContext,
  {
    entityType,
    entityId,
    entityContextFields = {},
    permissionSet = new Set(),
    companyId = null,
    branchId = null
  }
) {
  const definitions = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
    entityType
  });
  const activeOrArchivedWithData = definitions.filter(
    (d) => d.status !== CUSTOM_FIELD_STATUSES.ARCHIVED
  );
  const valueRows = await repo.listEntityCustomValues(
    client,
    tenantContext.organizationId,
    entityType,
    entityId
  );

  return domain.resolveVisibleEntityCustomFields({
    definitions: activeOrArchivedWithData,
    valueRows,
    entityContextFields,
    accessContext: {
      permissionSet,
      companyId: companyId || tenantContext.companyId || null,
      branchId: branchId || tenantContext.branchId || null
    }
  });
}

async function persistRecordCustomFieldsInTx(
  client,
  tenantContext,
  {
    entityType,
    entityId,
    submittedValues = undefined,
    entityStatus = null,
    validateRequired = true,
    permissionSet = new Set(),
    companyId = null,
    branchId = null,
    context = {}
  }
) {
  const definitions = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
    entityType,
    status: CUSTOM_FIELD_STATUSES.ACTIVE
  });

  const hasSubmitted =
    submittedValues !== undefined &&
    submittedValues !== null &&
    typeof submittedValues === 'object';

  if (definitions.length === 0) {
    if (hasSubmitted && Object.keys(submittedValues).length > 0) {
      throw new BusinessRuleError(
        `No active custom field definitions exist for ${entityType}; unknown keys supplied.`
      );
    }
    return { values: {}, fields: [] };
  }

  const defByKey = new Map(definitions.map((d) => [d.field_key, d]));

  if (hasSubmitted) {
    for (const submittedKey of Object.keys(submittedValues)) {
      if (!defByKey.has(submittedKey)) {
        throw new BusinessRuleError(
          `Unknown or inactive custom field "${submittedKey}" for entity ${entityType}.`
        );
      }
    }
  }

  const existingRows = await repo.listEntityCustomValues(
    client,
    tenantContext.organizationId,
    entityType,
    entityId
  );
  const existingMap = new Map(existingRows.map((r) => [r.field_key, r.value_json]));

  for (const def of definitions) {
    const wasSupplied =
      hasSubmitted && Object.prototype.hasOwnProperty.call(submittedValues, def.field_key);

    if (wasSupplied) {
      domain.assertCanEditCustomField(def, { permissionSet, entityStatus });
      const normalized = domain.validateAndNormalizeFieldValue(def, submittedValues[def.field_key]);

      if (normalized === null) {
        await repo.deleteCustomFieldValue(
          client,
          tenantContext.organizationId,
          entityType,
          entityId,
          def.field_key
        );
      } else {
        await repo.upsertCustomFieldValue(client, {
          organizationId: tenantContext.organizationId,
          entityType,
          entityId,
          fieldId: def.id,
          fieldKey: def.field_key,
          valueJson: normalized,
          textSearchValue: domain.toSearchableString(def, normalized),
          updatedBy: tenantContext.userId || null
        });
      }
    } else if (
      validateRequired &&
      def.is_required &&
      def.field_type !== 'FORMULA' &&
      !existingMap.has(def.field_key)
    ) {
      if (def.default_value !== null && def.default_value !== undefined) {
        await repo.upsertCustomFieldValue(client, {
          organizationId: tenantContext.organizationId,
          entityType,
          entityId,
          fieldId: def.id,
          fieldKey: def.field_key,
          valueJson: def.default_value,
          textSearchValue: domain.toSearchableString(def, def.default_value),
          updatedBy: tenantContext.userId || null
        });
      } else if (
        domain.canViewCustomField(def, {
          permissionSet,
          companyId: companyId || tenantContext.companyId || null,
          branchId: branchId || tenantContext.branchId || null
        })
      ) {
        domain.validateAndNormalizeFieldValue(def, null);
      }
    }
  }

  if (hasSubmitted && Object.keys(submittedValues).length > 0) {
    await emitCustomizationAuditAndOutbox(client, tenantContext, {
      action: 'CUSTOM_FIELD_VALUES_UPDATED',
      entityType,
      entityId,
      summary: `Updated custom fields (${Object.keys(submittedValues).join(', ')}) on ${entityType}`,
      metadata: { updatedKeys: Object.keys(submittedValues) },
      outboxEventType: 'customization.values.updated',
      outboxPayload: {
        entityType,
        entityId,
        updatedKeys: Object.keys(submittedValues)
      },
      context
    });
  }

  return getEntityCustomFieldsInTx(client, tenantContext, {
    entityType,
    entityId,
    permissionSet,
    companyId,
    branchId
  });
}

async function getEntityCustomFields({
  pool,
  tenantContext,
  tenantCache = null,
  entityType,
  entityId,
  companyId = null,
  branchId = null
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyEntityTargetExists(client, tenantContext.organizationId, entityType, entityId);
    const definitions = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
      entityType
    });
    const layouts = await repo.listFormLayouts(client, tenantContext.organizationId, entityType);
    const result = await getEntityCustomFieldsInTx(client, tenantContext, {
      entityType,
      entityId,
      permissionSet,
      companyId,
      branchId
    });
    return {
      entityType,
      entityId,
      values: result.values,
      fields: result.fields,
      layout: layouts[0] ? domain.serializeFormLayout(layouts[0]) : null,
      totalDefinitions: definitions.length
    };
  });
}

async function upsertEntityCustomFields({
  pool,
  tenantContext,
  tenantCache = null,
  entityType,
  entityId,
  payload,
  context = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyEntityTargetExists(client, tenantContext.organizationId, entityType, entityId);
    const result = await persistRecordCustomFieldsInTx(client, tenantContext, {
      entityType,
      entityId,
      submittedValues: payload.values,
      entityStatus: payload.entityStatus || null,
      validateRequired: payload.validateRequired !== false,
      permissionSet,
      context
    });
    return {
      entityType,
      entityId,
      values: result.values,
      fields: result.fields
    };
  });
}

async function searchEntityCustomFields({
  pool,
  tenantContext,
  tenantCache = null,
  query = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const matches = await repo.searchCustomFieldMatches(client, tenantContext.organizationId, {
      entityType: query.entityType,
      fieldKey: query.fieldKey || undefined,
      queryText: query.q || undefined,
      limit: query.limit || 50
    });

    const filtered = matches.filter((m) =>
      domain.canViewCustomField(
        {
          view_permission: m.view_permission,
          visible_scopes: m.visible_scopes
        },
        {
          permissionSet,
          companyId: query.companyId || tenantContext.companyId || null,
          branchId: query.branchId || tenantContext.branchId || null
        }
      )
    );

    const entityIds = Array.from(new Set(filtered.map((r) => r.entity_id)));
    return {
      entityType: query.entityType,
      entityIds,
      matches: filtered.map((m) => ({
        entityId: m.entity_id,
        fieldKey: m.field_key,
        value: m.value_json,
        updatedAt: m.updated_at
      }))
    };
  });
}

async function exportEntityCustomFields({
  pool,
  tenantContext,
  tenantCache = null,
  entityType,
  format = 'json',
  context = {}
}) {
  const permissionSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const definitions = await repo.listFieldDefinitions(client, tenantContext.organizationId, {
      entityType
    });
    const exportableDefs = definitions.filter(
      (d) =>
        d.is_exportable &&
        d.status !== CUSTOM_FIELD_STATUSES.ARCHIVED &&
        domain.canViewCustomField(d, {
          permissionSet,
          companyId: tenantContext.companyId || null,
          branchId: tenantContext.branchId || null
        })
    );
    const exportKeys = exportableDefs.map((d) => d.field_key);
    const allowedSet = new Set(exportKeys);

    const rawValues = await repo.listAllEntityValuesForExport(
      client,
      tenantContext.organizationId,
      entityType
    );

    const rowsByEntity = new Map();
    for (const r of rawValues) {
      if (!allowedSet.has(r.field_key)) continue;
      if (!rowsByEntity.has(r.entity_id)) {
        rowsByEntity.set(r.entity_id, { entityId: r.entity_id });
      }
      rowsByEntity.get(r.entity_id)[r.field_key] = r.value_json;
    }

    const records = Array.from(rowsByEntity.values());

    await emitCustomizationAuditAndOutbox(client, tenantContext, {
      action: 'CUSTOM_FIELD_DATASET_EXPORTED',
      entityType: 'CUSTOM_FIELD_EXPORT',
      entityId: tenantContext.organizationId,
      summary: `Exported ${records.length} ${entityType} custom field record(s) (${format})`,
      metadata: { entityType, format, exportedFields: exportKeys, recordCount: records.length },
      context
    });

    if (format === 'csv') {
      const headers = ['entityId', ...exportKeys];
      const csvLines = [headers.join(',')];
      for (const rec of records) {
        csvLines.push(headers.map((h) => domain.sanitizeCsvCell(rec[h])).join(','));
      }
      return {
        format: 'csv',
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${entityType.toLowerCase()}-custom-fields.csv"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store'
        },
        csv: csvLines.join('\n')
      };
    }

    return {
      format: 'json',
      entityType,
      columns: exportKeys,
      records
    };
  });
}

function previewSafeFormula({ formulaExpression, sampleValues = {} }) {
  validateFormulaExpression(formulaExpression);
  const result = evaluateSafeFormula(formulaExpression, sampleValues);
  return { valid: true, result };
}

module.exports = {
  resolveCallerPermissionSet,
  listCustomFields,
  createCustomField,
  updateCustomField,
  setCustomFieldArchiveState,
  listFormLayouts,
  upsertFormLayout,
  getEntityCustomFieldsInTx,
  persistRecordCustomFieldsInTx,
  getEntityCustomFields,
  upsertEntityCustomFields,
  searchEntityCustomFields,
  exportEntityCustomFields,
  previewSafeFormula
};
