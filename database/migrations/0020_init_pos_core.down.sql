-- 0020_init_pos_core.down.sql
-- Reverts Phase 26 POS core tables, trigger functions, and seeded pos.* permissions cleanly.

DROP TABLE IF EXISTS pos_sequence_counters CASCADE;
DROP TABLE IF EXISTS pos_idempotency_records CASCADE;
DROP TRIGGER IF EXISTS trg_pos_audit_events_immutable ON pos_audit_events;
DROP TABLE IF EXISTS pos_audit_events CASCADE;
DROP FUNCTION IF EXISTS app.enforce_pos_event_immutability();
DROP TABLE IF EXISTS pos_financial_handoffs CASCADE;
DROP TABLE IF EXISTS pos_payments CASCADE;
DROP TABLE IF EXISTS pos_transaction_lines CASCADE;
DROP TABLE IF EXISTS pos_transactions CASCADE;
DROP TABLE IF EXISTS pos_cart_lines CASCADE;
DROP TABLE IF EXISTS pos_carts CASCADE;
DROP TABLE IF EXISTS pos_cash_movements CASCADE;
DROP TABLE IF EXISTS pos_sessions CASCADE;
DROP TABLE IF EXISTS pos_registers CASCADE;

DELETE FROM role_permissions
WHERE permission_id IN (SELECT id FROM permissions WHERE module_slug = 'pos');

DELETE FROM permissions WHERE module_slug = 'pos';
