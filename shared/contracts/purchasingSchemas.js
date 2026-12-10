'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const PURCHASE_REQUISITION_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'PARTIALLY_CONVERTED',
  'CONVERTED',
  'CANCELLED'
]);

const PURCHASE_PRIORITIES = Object.freeze(['LOW', 'NORMAL', 'HIGH', 'URGENT']);

const PURCHASE_ORDER_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CLOSED',
  'CANCELLED'
]);

const GOODS_RECEIPT_STATUSES = Object.freeze([
  'POSTED',
  'PARTIALLY_RETURNED',
  'RETURNED',
  'CANCELLED'
]);

const RECEIPT_DISCREPANCY_TYPES = Object.freeze([
  'NONE',
  'SHORT_DELIVERY',
  'OVER_DELIVERY',
  'DAMAGED',
  'QUALITY_HOLD',
  'WRONG_ITEM'
]);

const PURCHASE_RETURN_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'POSTED',
  'CANCELLED'
]);

const COMMITMENT_STATUSES = Object.freeze([
  'OPEN',
  'PARTIALLY_LIQUIDATED',
  'LIQUIDATED',
  'RELEASED'
]);

const AP_HANDOFF_TYPES = Object.freeze(['ACCRUAL_RECEIPT', 'DEBIT_RETURN_MEMO']);

const AP_HANDOFF_STATUSES = Object.freeze([
  'PENDING_AP_MATCH',
  'MATCHED',
  'PARTIALLY_BILLED',
  'BILLED',
  'CANCELLED'
]);

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a finite positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const nonNegativeDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null) {
    ctx.addIssue({
      code: 'custom',
      message: 'Value must be a finite non-negative decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const isoDateField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const rateField = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0 || num > 1000000) {
      ctx.addIssue({
        code: 'custom',
        message: 'Exchange rate must be a positive finite number.'
      });
      return z.NEVER;
    }
    return num.toFixed(6);
  })
  .default('1.000000');

const pctField = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    const num = Number(val);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      ctx.addIssue({
        code: 'custom',
        message: 'Percentage must be between 0 and 100.'
      });
      return z.NEVER;
    }
    return num.toFixed(4);
  })
  .default('0.0000');

const requisitionLineSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  requestedQty: positiveDecimalField,
  estimatedUnitPrice: nonNegativeDecimalField.optional().default('0.0000'),
  notes: z.string().trim().max(500).nullable().optional()
});

const createRequisitionSchema = z.object({
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  destinationWarehouseId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().nullable().optional(),
  preferredSupplierId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(2).max(200),
  priority: z.enum(PURCHASE_PRIORITIES).default('NORMAL'),
  neededByDate: isoDateField.nullable().optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().default('USD'),
  justification: z.string().trim().max(1500).nullable().optional(),
  submitImmediately: z.boolean().optional().default(false),
  lines: z.array(requisitionLineSchema).min(1).max(100)
});

const decideDocumentSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(500).nullable().optional(),
  expectedVersion: z.number().int().min(1).optional()
});

const cancelDocumentSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  expectedVersion: z.number().int().min(1).optional()
});

const convertRequisitionLineSchema = z.object({
  requisitionLineId: z.string().uuid(),
  quantity: positiveDecimalField.optional(),
  unitPrice: nonNegativeDecimalField.optional(),
  taxRatePct: pctField.optional()
});

const convertRequisitionToPoSchema = z.object({
  supplierId: z.string().uuid(),
  destinationWarehouseId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().nullable().optional(),
  paymentTermId: z.string().uuid().nullable().optional(),
  taxProfileId: z.string().uuid().nullable().optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: rateField.optional(),
  expectedDeliveryDate: isoDateField.nullable().optional(),
  overDeliveryTolerancePct: pctField.optional(),
  supplierTermsNotes: z.string().trim().max(1000).nullable().optional(),
  notes: z.string().trim().max(1500).nullable().optional(),
  submitForApproval: z.boolean().optional().default(false),
  lines: z.array(convertRequisitionLineSchema).min(1).max(100).optional()
});

const purchaseOrderLineSchema = z.object({
  requisitionLineId: z.string().uuid().nullable().optional(),
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  orderedQty: positiveDecimalField,
  unitPrice: nonNegativeDecimalField,
  taxRatePct: pctField.optional(),
  notes: z.string().trim().max(500).nullable().optional()
});

const createPurchaseOrderSchema = z.object({
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  requisitionId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid(),
  destinationWarehouseId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().nullable().optional(),
  orderDate: isoDateField.optional(),
  expectedDeliveryDate: isoDateField.nullable().optional(),
  paymentTermId: z.string().uuid().nullable().optional(),
  supplierTermsNotes: z.string().trim().max(1000).nullable().optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: rateField.optional(),
  taxProfileId: z.string().uuid().nullable().optional(),
  overDeliveryTolerancePct: pctField.optional(),
  notes: z.string().trim().max(1500).nullable().optional(),
  submitForApproval: z.boolean().optional().default(false),
  lines: z.array(purchaseOrderLineSchema).min(1).max(100)
});

const updatePurchaseOrderSchema = z.object({
  supplierId: z.string().uuid().optional(),
  destinationWarehouseId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().optional(),
  expectedDeliveryDate: isoDateField.nullable().optional(),
  paymentTermId: z.string().uuid().nullable().optional(),
  supplierTermsNotes: z.string().trim().max(1000).nullable().optional(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: rateField.optional(),
  taxProfileId: z.string().uuid().nullable().optional(),
  overDeliveryTolerancePct: pctField.optional(),
  notes: z.string().trim().max(1500).nullable().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  lines: z.array(purchaseOrderLineSchema).min(1).max(100).optional()
});

const goodsReceiptLineSchema = z
  .object({
    purchaseOrderLineId: z.string().uuid(),
    binId: z.string().uuid().nullable().optional(),
    receivedQty: nonNegativeDecimalField,
    acceptedQty: nonNegativeDecimalField,
    rejectedQty: nonNegativeDecimalField.optional().default('0.0000'),
    discrepancyType: z.enum(RECEIPT_DISCREPANCY_TYPES).optional().default('NONE'),
    discrepancyReason: z.string().trim().max(500).nullable().optional(),
    batchNumber: z.string().trim().max(100).nullable().optional(),
    manufactureDate: isoDateField.nullable().optional(),
    expiryDate: isoDateField.nullable().optional(),
    serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).default([]),
    notes: z.string().trim().max(500).nullable().optional()
  })
  .refine(
    (line) => {
      const rec = Number(line.receivedQty);
      const acc = Number(line.acceptedQty);
      const rej = Number(line.rejectedQty || '0');
      return Math.abs(acc + rej - rec) < 0.00001;
    },
    {
      message: 'acceptedQty + rejectedQty must equal receivedQty.'
    }
  );

const createGoodsReceiptSchema = z.object({
  warehouseId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  receiptDate: isoDateField.optional(),
  effectiveAt: z.string().datetime().optional(),
  supplierDeliveryNote: z.string().trim().max(120).nullable().optional(),
  discrepancySummary: z.string().trim().max(1000).nullable().optional(),
  notes: z.string().trim().max(1500).nullable().optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  lines: z.array(goodsReceiptLineSchema).min(1).max(100)
});

const purchaseReturnLineSchema = z.object({
  purchaseOrderLineId: z.string().uuid(),
  goodsReceiptLineId: z.string().uuid().nullable().optional(),
  binId: z.string().uuid().nullable().optional(),
  returnQty: positiveDecimalField,
  batchNumber: z.string().trim().max(100).nullable().optional(),
  serialNumbers: z.array(z.string().trim().min(1).max(120)).max(500).default([]),
  reason: z.string().trim().max(500).nullable().optional()
});

const createPurchaseReturnSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  goodsReceiptId: z.string().uuid().nullable().optional(),
  warehouseId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  returnDate: isoDateField.optional(),
  returnReason: z.string().trim().min(3).max(500),
  submitForApproval: z.boolean().optional().default(false),
  lines: z.array(purchaseReturnLineSchema).min(1).max(100)
});

const postPurchaseReturnSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
  effectiveAt: z.string().datetime().optional(),
  notes: z.string().trim().max(1000).nullable().optional()
});

const updateApHandoffStatusSchema = z.object({
  status: z.enum(AP_HANDOFF_STATUSES),
  apInvoiceReference: z.string().trim().min(2).max(120).nullable().optional()
});

const purchasingListQuerySchema = z.object({
  status: z.string().trim().max(32).optional(),
  supplierId: z.string().uuid().optional(),
  purchaseOrderId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

module.exports = {
  PURCHASE_REQUISITION_STATUSES,
  PURCHASE_PRIORITIES,
  PURCHASE_ORDER_STATUSES,
  GOODS_RECEIPT_STATUSES,
  RECEIPT_DISCREPANCY_TYPES,
  PURCHASE_RETURN_STATUSES,
  COMMITMENT_STATUSES,
  AP_HANDOFF_TYPES,
  AP_HANDOFF_STATUSES,
  createRequisitionSchema,
  decideDocumentSchema,
  cancelDocumentSchema,
  convertRequisitionToPoSchema,
  createPurchaseOrderSchema,
  updatePurchaseOrderSchema,
  createGoodsReceiptSchema,
  createPurchaseReturnSchema,
  postPurchaseReturnSchema,
  updateApHandoffStatusSchema,
  purchasingListQuerySchema
};
