'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const SALES_QUOTATION_STATUSES = Object.freeze([
  'DRAFT',
  'SENT',
  'ACCEPTED',
  'CONVERTED',
  'EXPIRED',
  'REJECTED',
  'CANCELLED'
]);

const SALES_ORDER_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'CONFIRMED',
  'PARTIALLY_FULFILLED',
  'FULFILLED',
  'CANCELLED',
  'REJECTED'
]);

const SALES_DELIVERY_STATUSES = Object.freeze([
  'DISPATCHED',
  'DELIVERED',
  'PARTIALLY_RETURNED',
  'RETURNED'
]);

const SALES_RETURN_STATUSES = Object.freeze([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'POSTED',
  'CANCELLED'
]);

const SALES_HANDOFF_TYPES = Object.freeze(['INVOICE_SALE', 'CREDIT_NOTE']);

const SALES_HANDOFF_STATUSES = Object.freeze([
  'READY_TO_INVOICE',
  'INVOICED',
  'POSTED_TO_AR',
  'CANCELLED'
]);

const SALES_DISCOUNT_APPROVAL_THRESHOLD_PCT = 15;

const uuidSchema = z.string().uuid();
const optionalDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.')
  .optional()
  .nullable();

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

const percentageDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parseNonNegativeDecimalString(val);
  if (parsed === null || Number(parsed) > 100) {
    ctx.addIssue({
      code: 'custom',
      message: 'Percentage must be between 0 and 100 with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const salesQuotationLineSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional().nullable(),
  uomId: uuidSchema,
  quantity: positiveDecimalField,
  unitPrice: nonNegativeDecimalField.optional().nullable(),
  discountPct: percentageDecimalField.optional().default('0'),
  taxRatePct: percentageDecimalField.optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable()
});

const createSalesQuotationSchema = z.object({
  customerId: uuidSchema,
  sourceWarehouseId: uuidSchema.optional().nullable(),
  sourceLocationId: uuidSchema,
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  quoteDate: optionalDateString,
  validUntil: optionalDateString,
  paymentTermId: uuidSchema.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: positiveDecimalField.optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  lines: z.array(salesQuotationLineSchema).min(1).max(200)
});

const updateSalesQuotationStatusSchema = z.object({
  status: z.enum(['SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  notes: z.string().trim().max(2000).optional().nullable()
});

const convertQuotationToOrderSchema = z.object({
  orderDate: optionalDateString,
  requestedDeliveryDate: optionalDateString,
  expectedVersion: z.coerce.number().int().min(1).optional(),
  autoConfirm: z.boolean().optional().default(false),
  notes: z.string().trim().max(2000).optional().nullable()
});

const salesOrderLineSchema = z.object({
  productId: uuidSchema,
  variantId: uuidSchema.optional().nullable(),
  uomId: uuidSchema,
  quantity: positiveDecimalField,
  unitPrice: nonNegativeDecimalField.optional().nullable(),
  discountPct: percentageDecimalField.optional().default('0'),
  taxRatePct: percentageDecimalField.optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable()
});

const createSalesOrderSchema = z.object({
  customerId: uuidSchema,
  sourceWarehouseId: uuidSchema.optional().nullable(),
  sourceLocationId: uuidSchema,
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  quotationId: uuidSchema.optional().nullable(),
  orderDate: optionalDateString,
  requestedDeliveryDate: optionalDateString,
  paymentTermId: uuidSchema.optional().nullable(),
  currencyCode: z.string().trim().length(3).toUpperCase().optional(),
  exchangeRate: positiveDecimalField.optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  lines: z.array(salesOrderLineSchema).min(1).max(200)
});

const updateSalesOrderSchema = z.object({
  sourceWarehouseId: uuidSchema.optional().nullable(),
  sourceLocationId: uuidSchema.optional(),
  requestedDeliveryDate: optionalDateString,
  paymentTermId: uuidSchema.optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  lines: z.array(salesOrderLineSchema).min(1).max(200).optional()
});

const salesOrderDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().min(2).max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const confirmSalesOrderSchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
  notes: z.string().trim().max(1000).optional().nullable()
});

const cancelSalesOrderSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const salesDeliveryLineSchema = z.object({
  salesOrderLineId: uuidSchema,
  deliveredQty: positiveDecimalField,
  binId: uuidSchema.optional().nullable(),
  batchNumber: z.string().trim().max(100).optional().nullable(),
  serialNumbers: z.array(z.string().trim().min(1).max(100)).max(500).optional().default([])
});

const createSalesDeliverySchema = z.object({
  warehouseId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  deliveryDate: optionalDateString,
  carrierName: z.string().trim().max(120).optional().nullable(),
  trackingReference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  expectedOrderVersion: z.coerce.number().int().min(1).optional(),
  lines: z.array(salesDeliveryLineSchema).min(1).max(200)
});

const salesReturnLineSchema = z.object({
  salesOrderLineId: uuidSchema,
  deliveryLineId: uuidSchema.optional().nullable(),
  returnQty: positiveDecimalField,
  binId: uuidSchema.optional().nullable(),
  batchNumber: z.string().trim().max(100).optional().nullable(),
  serialNumbers: z.array(z.string().trim().min(1).max(100)).max(500).optional().default([]),
  reason: z.string().trim().max(500).optional().nullable()
});

const createSalesReturnSchema = z.object({
  salesOrderId: uuidSchema,
  deliveryId: uuidSchema.optional().nullable(),
  warehouseId: uuidSchema.optional().nullable(),
  locationId: uuidSchema.optional().nullable(),
  returnDate: optionalDateString,
  returnReason: z.string().trim().min(3).max(1000),
  restockInventory: z.boolean().optional().default(true),
  lines: z.array(salesReturnLineSchema).min(1).max(200)
});

const salesReturnDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().min(2).max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const updateSalesHandoffSchema = z.object({
  status: z.enum(SALES_HANDOFF_STATUSES),
  arInvoiceReference: z.string().trim().max(120).optional().nullable()
});

const salesListQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.string().trim().max(40).optional(),
  customerId: uuidSchema.optional(),
  locationId: uuidSchema.optional(),
  fromDate: optionalDateString,
  toDate: optionalDateString,
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  SALES_QUOTATION_STATUSES,
  SALES_ORDER_STATUSES,
  SALES_DELIVERY_STATUSES,
  SALES_RETURN_STATUSES,
  SALES_HANDOFF_TYPES,
  SALES_HANDOFF_STATUSES,
  SALES_DISCOUNT_APPROVAL_THRESHOLD_PCT,
  salesQuotationLineSchema,
  createSalesQuotationSchema,
  updateSalesQuotationStatusSchema,
  convertQuotationToOrderSchema,
  salesOrderLineSchema,
  createSalesOrderSchema,
  updateSalesOrderSchema,
  salesOrderDecisionSchema,
  confirmSalesOrderSchema,
  cancelSalesOrderSchema,
  salesDeliveryLineSchema,
  createSalesDeliverySchema,
  salesReturnLineSchema,
  createSalesReturnSchema,
  salesReturnDecisionSchema,
  updateSalesHandoffSchema,
  salesListQuerySchema
};
