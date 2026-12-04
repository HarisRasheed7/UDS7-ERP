-- 0009_init_configuration_and_modules.down.sql
-- Reverses Phase 15 Configuration, Feature/Module Registry & Numbering schema cleanly.

DROP TABLE IF EXISTS numbering_counters CASCADE;
DROP TABLE IF EXISTS numbering_series CASCADE;
DROP TABLE IF EXISTS feature_flag_overrides CASCADE;
DROP TABLE IF EXISTS feature_flags CASCADE;
DROP TABLE IF EXISTS organization_modules CASCADE;
DROP TABLE IF EXISTS configuration_revisions CASCADE;
DROP TABLE IF EXISTS configuration_entries CASCADE;
DROP TABLE IF EXISTS platform_module_definitions CASCADE;
DROP TABLE IF EXISTS platform_configuration_definitions CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
    'system.settings.view',
    'system.settings.edit',
    'system.settings.rollback',
    'system.modules.manage',
    'system.features.manage',
    'system.numbering.manage'
  )
);

DELETE FROM permissions
WHERE code IN (
  'system.settings.view',
  'system.settings.edit',
  'system.settings.rollback',
  'system.modules.manage',
  'system.features.manage',
  'system.numbering.manage'
);
