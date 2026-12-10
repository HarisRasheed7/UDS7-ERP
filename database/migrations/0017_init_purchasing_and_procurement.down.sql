-- 0017_init_purchasing_and_procurement.down.sql
-- Clean rollback for Phase 23 Purchasing and Procurement tables, triggers, functions, and permissions.

DROP TABLE IF EXISTS purchase_sequence_counters;
DROP TABLE IF EXISTS purchase_idempotency_records;
DROP TABLE IF EXISTS purchase_document_events;
DROP TABLE IF EXISTS purchase_ap_handoffs;
DROP TABLE IF EXISTS purchase_commitments;
DROP TABLE IF EXISTS purchase_return_lines;
DROP TABLE IF EXISTS purchase_returns;
DROP TABLE IF EXISTS goods_receipt_lines;
DROP TABLE IF EXISTS goods_receipts;
DROP TABLE IF EXISTS purchase_order_lines;
DROP TABLE IF EXISTS purchase_orders;
DROP TABLE IF EXISTS purchase_requisition_lines;
DROP TABLE IF EXISTS purchase_requisitions;

DROP FUNCTION IF EXISTS app.enforce_purchase_event_immutability();

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions
  WHERE code IN (
    'purchase.requisition.view',
    'purchase.requisition.create',
    'purchase.requisition.approve',
    'purchase.order.manage',
    'purchase.receipt.view',
    'purchase.receipt.post',
    'purchase.return.view',
    'purchase.return.create',
    'purchase.return.approve',
    'purchase.handoff.view'
  )
);

DELETE FROM permissions
WHERE code IN (
  'purchase.requisition.view',
  'purchase.requisition.create',
  'purchase.requisition.approve',
  'purchase.order.manage',
  'purchase.receipt.view',
  'purchase.receipt.post',
  'purchase.return.view',
  'purchase.return.create',
  'purchase.return.approve',
  'purchase.handoff.view'
);
