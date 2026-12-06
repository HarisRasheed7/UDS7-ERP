-- 0012_init_notifications.down.sql
-- Reverses Phase 18 Notification Engine schema cleanly.

DROP TABLE IF EXISTS notification_deliveries CASCADE;
DROP TABLE IF EXISTS notification_recipients CASCADE;
DROP TABLE IF EXISTS notifications CASCADE;
DROP TABLE IF EXISTS notification_preferences CASCADE;
DROP TABLE IF EXISTS notification_rules CASCADE;
DROP TABLE IF EXISTS notification_templates CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'notifications'
);

DELETE FROM permissions
WHERE module_slug = 'notifications';
