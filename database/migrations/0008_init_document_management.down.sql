-- 0008_init_document_management.down.sql
-- Reverses Phase 14 Document & File Management schema cleanly in strict FK dependency order.

DROP TABLE IF EXISTS document_links CASCADE;
DROP TABLE IF EXISTS document_versions CASCADE;
DROP TABLE IF EXISTS documents CASCADE;
DROP TABLE IF EXISTS document_folders CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE code IN (
    'documents.file.view',
    'documents.file.upload',
    'documents.file.download',
    'documents.file.edit',
    'documents.file.archive',
    'documents.file.delete',
    'documents.admin.manage'
  )
);

DELETE FROM permissions
WHERE code IN (
  'documents.file.view',
  'documents.file.upload',
  'documents.file.download',
  'documents.file.edit',
  'documents.file.archive',
  'documents.file.delete',
  'documents.admin.manage'
);
