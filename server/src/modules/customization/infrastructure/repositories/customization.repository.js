'use strict';

const { ConflictError, NotFoundError } = require('../../../../utils/errors');

const ENTITY_TABLE_MAP = Object.freeze({
  PRODUCT: { table: 'products', idColumn: 'id' },
  CUSTOMER: { table: 'customers', idColumn: 'id' },
  SUPPLIER: { table: 'suppliers', idColumn: 'id' },
  DOCUMENT: { table: 'documents', idColumn: 'id' },
  COMPANY: { table: 'companies', idColumn: 'id' },
  BRANCH: { table: 'branches', idColumn: 'id' }
});

async function verifyEntityTargetExists(client, organizationId, entityType, entityId) {
  const mapping = ENTITY_TABLE_MAP[entityType];
  if (!mapping) {
    return true;
  }
  const res = await client.query(
    `SELECT ${mapping.idColumn} FROM ${mapping.table} WHERE organization_id = $1 AND ${mapping.idColumn} = $2`,
    [organizationId, entityId]
  );
  if (res.rowCount === 0) {
    throw new NotFoundError(
      `Target ${entityType} record (${entityId}) was not found inside active organization.`
    );
  }
  return true;
}

async function listFieldDefinitions(client, organizationId, filters = {}) {
  const params = [organizationId];
  const conditions = ['organization_id = $1'];

  if (filters.entityType) {
    params.push(filters.entityType);
    conditions.push(`entity_type = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }

  const res = await client.query(
    `SELECT * FROM custom_field_definitions
     WHERE ${conditions.join(' AND ')}
     ORDER BY entity_type ASC, sort_order ASC, created_at ASC`,
    params
  );
  return res.rows;
}

async function findFieldDefinitionById(client, organizationId, fieldId) {
  const res = await client.query(
    `SELECT * FROM custom_field_definitions WHERE organization_id = $1 AND id = $2`,
    [organizationId, fieldId]
  );
  return res.rows[0] || null;
}

async function hasStoredValuesForField(client, organizationId, fieldId) {
  const res = await client.query(
    `SELECT 1 FROM custom_field_values WHERE organization_id = $1 AND field_id = $2 LIMIT 1`,
    [organizationId, fieldId]
  );
  return res.rowCount > 0;
}

async function insertFieldDefinition(client, payload) {
  const res = await client.query(
    `INSERT INTO custom_field_definitions
       (organization_id, entity_type, field_key, label, description, help_text, field_type,
        is_required, is_searchable, is_exportable, default_value, options, validation_rules,
        formula_expression, view_permission, edit_permission, visible_scopes, editable_statuses,
        section_name, sort_order, created_by, updated_by)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb,
        $14, $15, $16, $17::jsonb, $18::jsonb, $19, $20, $21, $22)
     RETURNING *`,
    [
      payload.organizationId,
      payload.entityType,
      payload.fieldKey,
      payload.label,
      payload.description || null,
      payload.helpText || null,
      payload.fieldType,
      Boolean(payload.isRequired),
      payload.isSearchable !== false,
      payload.isExportable !== false,
      payload.defaultValue !== undefined ? JSON.stringify(payload.defaultValue) : null,
      JSON.stringify(payload.options || []),
      JSON.stringify(payload.validationRules || {}),
      payload.formulaExpression || null,
      payload.viewPermission || null,
      payload.editPermission || null,
      JSON.stringify(payload.visibleScopes || {}),
      JSON.stringify(payload.editableStatuses || []),
      payload.sectionName || 'Additional Information',
      Number(payload.sortOrder ?? 100),
      payload.createdBy || null,
      payload.updatedBy || null
    ]
  );
  return res.rows[0];
}

async function updateFieldDefinition(client, organizationId, fieldId, updates, expectedVersion) {
  const sets = [];
  const params = [organizationId, fieldId];

  const assignMap = [
    ['label', 'label', null],
    ['description', 'description', null],
    ['helpText', 'help_text', null],
    ['fieldType', 'field_type', null],
    ['isRequired', 'is_required', null],
    ['isSearchable', 'is_searchable', null],
    ['isExportable', 'is_exportable', null],
    ['formulaExpression', 'formula_expression', null],
    ['viewPermission', 'view_permission', null],
    ['editPermission', 'edit_permission', null],
    ['sectionName', 'section_name', null],
    ['sortOrder', 'sort_order', null],
    ['status', 'status', null],
    ['archivedAt', 'archived_at', null],
    ['updatedBy', 'updated_by', null]
  ];

  for (const [jsKey, col] of assignMap) {
    if (updates[jsKey] !== undefined) {
      params.push(updates[jsKey]);
      sets.push(`${col} = $${params.length}`);
    }
  }

  const jsonMap = [
    ['defaultValue', 'default_value'],
    ['options', 'options'],
    ['validationRules', 'validation_rules'],
    ['visibleScopes', 'visible_scopes'],
    ['editableStatuses', 'editable_statuses']
  ];

  for (const [jsKey, col] of jsonMap) {
    if (updates[jsKey] !== undefined) {
      params.push(updates[jsKey] === null ? null : JSON.stringify(updates[jsKey]));
      sets.push(`${col} = $${params.length}::jsonb`);
    }
  }

  sets.push('version = version + 1');

  let guard = '';
  if (expectedVersion !== undefined && expectedVersion !== null) {
    params.push(expectedVersion);
    guard = ` AND version = $${params.length}`;
  }

  const res = await client.query(
    `UPDATE custom_field_definitions
     SET ${sets.join(', ')}
     WHERE organization_id = $1 AND id = $2${guard}
     RETURNING *`,
    params
  );

  if (res.rowCount === 0) {
    const existing = await findFieldDefinitionById(client, organizationId, fieldId);
    if (!existing) {
      throw new NotFoundError('Custom field definition was not found.');
    }
    throw new ConflictError('Custom field definition was modified concurrently.', 'STALE_VERSION');
  }
  return res.rows[0];
}

async function listFormLayouts(client, organizationId, entityType = null) {
  const params = [organizationId];
  let entityClause = '';
  if (entityType) {
    params.push(entityType);
    entityClause = ` AND entity_type = $2`;
  }
  const res = await client.query(
    `SELECT * FROM custom_form_layouts
     WHERE organization_id = $1${entityClause}
     ORDER BY entity_type ASC, form_key ASC`,
    params
  );
  return res.rows;
}

async function findFormLayoutByKey(client, organizationId, entityType, formKey) {
  const res = await client.query(
    `SELECT * FROM custom_form_layouts
     WHERE organization_id = $1 AND entity_type = $2 AND form_key = $3`,
    [organizationId, entityType, formKey]
  );
  return res.rows[0] || null;
}

async function listFormVersions(client, organizationId, layoutId) {
  const res = await client.query(
    `SELECT * FROM custom_form_versions
     WHERE organization_id = $1 AND layout_id = $2
     ORDER BY version_number DESC`,
    [organizationId, layoutId]
  );
  return res.rows;
}

async function upsertFormLayout(client, payload) {
  const existing = await findFormLayoutByKey(
    client,
    payload.organizationId,
    payload.entityType,
    payload.formKey
  );

  if (existing) {
    const nextFormVersion = Number(existing.current_version) + 1;
    const res = await client.query(
      `UPDATE custom_form_layouts
       SET name = $3,
           layout_mode = $4,
           sections = $5::jsonb,
           current_version = $6,
           updated_by = $7,
           version = version + 1
       WHERE organization_id = $1 AND id = $2
       RETURNING *`,
      [
        payload.organizationId,
        existing.id,
        payload.name,
        payload.layoutMode,
        JSON.stringify(payload.sections),
        nextFormVersion,
        payload.updatedBy || null
      ]
    );
    await client.query(
      `INSERT INTO custom_form_versions
         (organization_id, layout_id, version_number, layout_mode, sections, change_note, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        payload.organizationId,
        existing.id,
        nextFormVersion,
        payload.layoutMode,
        JSON.stringify(payload.sections),
        payload.changeNote || null,
        payload.updatedBy || null
      ]
    );
    return { layout: res.rows[0], created: false };
  }

  const res = await client.query(
    `INSERT INTO custom_form_layouts
       (organization_id, entity_type, form_key, name, layout_mode, sections, current_version, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 1, $7)
     RETURNING *`,
    [
      payload.organizationId,
      payload.entityType,
      payload.formKey,
      payload.name,
      payload.layoutMode,
      JSON.stringify(payload.sections),
      payload.updatedBy || null
    ]
  );
  const layout = res.rows[0];
  await client.query(
    `INSERT INTO custom_form_versions
       (organization_id, layout_id, version_number, layout_mode, sections, change_note, created_by)
     VALUES ($1, $2, 1, $3, $4::jsonb, $5, $6)`,
    [
      payload.organizationId,
      layout.id,
      layout.layout_mode,
      JSON.stringify(payload.sections),
      payload.changeNote || 'Initial layout v1',
      payload.updatedBy || null
    ]
  );
  return { layout, created: true };
}

async function listEntityCustomValues(client, organizationId, entityType, entityId) {
  const res = await client.query(
    `SELECT * FROM custom_field_values
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3`,
    [organizationId, entityType, entityId]
  );
  return res.rows;
}

async function upsertCustomFieldValue(
  client,
  { organizationId, entityType, entityId, fieldId, fieldKey, valueJson, textSearchValue, updatedBy }
) {
  const res = await client.query(
    `INSERT INTO custom_field_values
       (organization_id, entity_type, entity_id, field_id, field_key, value_json, text_search_value, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     ON CONFLICT (organization_id, entity_type, entity_id, field_key)
     DO UPDATE SET
       value_json = EXCLUDED.value_json,
       text_search_value = EXCLUDED.text_search_value,
       updated_by = EXCLUDED.updated_by
     RETURNING *`,
    [
      organizationId,
      entityType,
      entityId,
      fieldId,
      fieldKey,
      JSON.stringify(valueJson),
      textSearchValue,
      updatedBy || null
    ]
  );
  return res.rows[0];
}

async function deleteCustomFieldValue(client, organizationId, entityType, entityId, fieldKey) {
  await client.query(
    `DELETE FROM custom_field_values
     WHERE organization_id = $1 AND entity_type = $2 AND entity_id = $3 AND field_key = $4`,
    [organizationId, entityType, entityId, fieldKey]
  );
}

async function searchCustomFieldMatches(
  client,
  organizationId,
  { entityType, fieldKey, queryText, limit = 50 }
) {
  const params = [organizationId, entityType];
  const conditions = ['v.organization_id = $1', 'v.entity_type = $2', 'd.is_searchable = TRUE'];

  if (fieldKey) {
    params.push(fieldKey);
    conditions.push(`v.field_key = $${params.length}`);
  }
  if (queryText) {
    params.push(`%${String(queryText).trim().toLowerCase()}%`);
    conditions.push(`v.text_search_value ILIKE $${params.length}`);
  }

  params.push(Math.min(Math.max(Number(limit) || 50, 1), 100));
  const res = await client.query(
    `SELECT v.*, d.view_permission, d.visible_scopes
     FROM custom_field_values v
     INNER JOIN custom_field_definitions d
       ON d.organization_id = v.organization_id AND d.id = v.field_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY v.updated_at DESC
     LIMIT $${params.length}`,
    params
  );
  return res.rows;
}

async function listAllEntityValuesForExport(client, organizationId, entityType) {
  const res = await client.query(
    `SELECT entity_type, entity_id, field_key, value_json, updated_at
     FROM custom_field_values
     WHERE organization_id = $1 AND entity_type = $2
     ORDER BY entity_id ASC, field_key ASC`,
    [organizationId, entityType]
  );
  return res.rows;
}

module.exports = {
  verifyEntityTargetExists,
  listFieldDefinitions,
  findFieldDefinitionById,
  hasStoredValuesForField,
  insertFieldDefinition,
  updateFieldDefinition,
  listFormLayouts,
  findFormLayoutByKey,
  listFormVersions,
  upsertFormLayout,
  listEntityCustomValues,
  upsertCustomFieldValue,
  deleteCustomFieldValue,
  searchCustomFieldMatches,
  listAllEntityValuesForExport
};
