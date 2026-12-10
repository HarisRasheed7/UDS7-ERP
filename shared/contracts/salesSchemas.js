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
  confirmSalesOrderSchema
};
