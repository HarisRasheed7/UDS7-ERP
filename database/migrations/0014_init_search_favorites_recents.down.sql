-- 0014_init_search_favorites_recents.down.sql
-- Reverses Phase 20 Universal Search, Favorites & Recents schema cleanly.

DROP TABLE IF EXISTS user_recent_items CASCADE;
DROP TABLE IF EXISTS user_favorites CASCADE;
DROP TABLE IF EXISTS search_index_checkpoints CASCADE;
DROP TABLE IF EXISTS search_index_entries CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'search'
);

DELETE FROM permissions
WHERE module_slug = 'search';
