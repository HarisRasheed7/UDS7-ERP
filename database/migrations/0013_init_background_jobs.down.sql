-- 0013_init_background_jobs.down.sql
-- Reverses Phase 19 Background Jobs & Reliable Asynchronous Work schema cleanly.

DROP TABLE IF EXISTS background_job_dead_letters CASCADE;
DROP TABLE IF EXISTS background_job_effects CASCADE;
DROP TABLE IF EXISTS background_job_attempts CASCADE;
DROP TABLE IF EXISTS background_jobs CASCADE;
DROP TABLE IF EXISTS background_job_schedules CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'jobs'
);

DELETE FROM permissions
WHERE module_slug = 'jobs';
