-- 0010_init_custom_fields_and_forms.down.sql
-- Reverses Phase 16 Custom Fields, Form Layouts & Values schema cleanly.

DROP TABLE IF EXISTS custom_field_values CASCADE;
DROP TABLE IF EXISTS custom_form_versions CASCADE;
DROP TABLE IF EXISTS custom_form_layouts CASCADE;
DROP TABLE IF EXISTS custom_field_definitions CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
    'customization.fields.view',
    'customization.fields.manage',
    'customization.fields.archive',
    'customization.forms.manage',
    'customization.values.edit',
    'customization.values.export'
  )
);

DELETE FROM permissions
WHERE code IN (
  'customization.fields.view',
  'customization.fields.manage',
  'customization.fields.archive',
  'customization.forms.manage',
  'customization.values.edit',
  'customization.values.export'
);
