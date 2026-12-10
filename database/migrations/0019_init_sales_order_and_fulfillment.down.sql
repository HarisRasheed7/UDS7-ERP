-- 0019_init_sales_order_and_fulfillment.down.sql
-- Clean rollback for Phase 25 Sales Order and Fulfillment tables, triggers, functions, and permissions.

DROP TABLE IF EXISTS sales_sequence_counters;
DROP TABLE IF EXISTS sales_idempotency_records;
DROP TABLE IF EXISTS sales_document_events;
DROP TABLE IF EXISTS sales_invoicing_handoffs;
DROP TABLE IF EXISTS sales_return_lines;
DROP TABLE IF EXISTS sales_returns;
DROP TABLE IF EXISTS sales_delivery_lines;
DROP TABLE IF EXISTS sales_deliveries;
DROP TABLE IF EXISTS sales_order_lines;
DROP TABLE IF EXISTS sales_orders;
DROP TABLE IF EXISTS sales_quotation_lines;
DROP TABLE IF EXISTS sales_quotations;

DROP FUNCTION IF EXISTS app.enforce_sales_event_immutability();

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions WHERE module_slug = 'sales'
);

DELETE FROM permissions WHERE module_slug = 'sales';
