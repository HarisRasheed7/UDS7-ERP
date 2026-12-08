'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString } = require('./inventorySchemas');

const WAREHOUSE_TYPES = Object.freeze([
  'FULFILLMENT',
  'DISTRIBUTION',
  'COLD_STORAGE',
  'MANUFACTURING',
  'RETAIL_BACKROOM',
  'QUARANTINE'
]);

const WAREHOUSE_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE', 'MAINTENANCE', 'ARCHIVED']);

const WAREHOUSE_PICKING_STRATEGIES = Object.freeze(['FEFO', 'FIFO', 'MANUAL']);

const WAREHOUSE_BIN_LEVELS = Object.freeze([
  'ZONE',
  'AISLE',
  'RACK',
  'SHELF',
  'BIN',
  'RECEIVING_DOCK',
  'STAGING',
  'PACKING',
  'DISPATCH',
  'QUARANTINE',
  'DAMAGED'
]);

const WAREHOUSE_BIN_STATUSES = Object.freeze(['ACTIVE', 'LOCKED', 'FULL', 'ARCHIVED']);

const WAREHOUSE_TRANSFER_MODES = Object.freeze(['TWO_STEP', 'DIRECT']);

const WAREHOUSE_TRANSFER_STATUSES = Object.freeze([
  'DRAFT',
  'REQUESTED',
  'APPROVED',
  'REJECTED',
  'DISPATCHED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED'
]);

const WAREHOUSE_TASK_TYPES = Object.freeze(['PUTAWAY', 'PICK', 'BIN_TRANSFER']);

const WAREHOUSE_TASK_STATUSES = Object.freeze(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);

const LOT_QC_STATUSES = Object.freeze(['RELEASED', 'QUARANTINED', 'EXPIRED', 'RECALLED']);

const SERIAL_STATUSES = Object.freeze([
  'IN_STOCK',
  'RESERVED',
  'IN_TRANSIT',
  'ISSUED',
  'QUARANTINED',
  'SCRAPPED'
]);

const positiveDecimalField = z.union([z.string(), z.number()]).transform((val, ctx) => {
  const parsed = parsePositiveDecimalString(val);
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: 'Quantity must be a finite positive decimal with at most 4 decimal places.'
    });
    return z.NEVER;
  }
  return parsed;
});

const optionalCapacityField = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    const parsed = parsePositiveDecimalString(val);
    if (!parsed) {
      ctx.addIssue({
        code: 'custom',
        message: 'Capacity must be a positive decimal with at most 4 decimal places.'
      });
      return z.NEVER;
    }
    return parsed;
  })
  .nullable()
  .optional();

const isoDateField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format.');

const serialArrayField = z.array(z.string().trim().min(1).max(120)).max(500).default([]);

const createWarehouseSchema = z.object({
  companyId: z.string().uuid().nullable().optional(),
  branchId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Warehouse code may only include letters, numbers, ., _, -.'),
  name: z.string().trim().min(2).max(200),
  warehouseType: z.enum(WAREHOUSE_TYPES).default('FULFILLMENT'),
  pickingStrategy: z.enum(WAREHOUSE_PICKING_STRATEGIES).default('FEFO'),
  restrictToAssignedUsers: z.boolean().default(false),
  allowPartialTransfers: z.boolean().default(true),
  createDefaultStructure: z.boolean().default(true),
  settings: z.record(z.any()).optional()
});

const updateWarehouseSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  warehouseType: z.enum(WAREHOUSE_TYPES).optional(),
  pickingStrategy: z.enum(WAREHOUSE_PICKING_STRATEGIES).optional(),
  restrictToAssignedUsers: z.boolean().optional(),
  allowPartialTransfers: z.boolean().optional(),
  status: z.enum(WAREHOUSE_STATUSES).optional(),
  settings: z.record(z.any()).optional()
});

const createWarehouseBinSchema = z.object({
  parentBinId: z.string().uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, 'Bin code may only include letters, numbers, ., _, -.'),
  name: z.string().trim().min(2).max(200),
  binLevel: z.enum(WAREHOUSE_BIN_LEVELS).default('BIN'),
  barcode: z.string().trim().min(1).max(128).nullable().optional(),
  maxCapacityQty: optionalCapacityField,
  pickPriority: z.coerce.number().int().min(1).max(10000).default(100),
  isPickable: z.boolean().default(true),
  isReceivable: z.boolean().default(true),
  status: z.enum(WAREHOUSE_BIN_STATUSES).default('ACTIVE')
});

const updateWarehouseBinSchema = z.object({
  name: z.string().trim().min(2).max(200).optional(),
  barcode: z.string().trim().min(1).max(128).nullable().optional(),
  maxCapacityQty: optionalCapacityField,
  pickPriority: z.coerce.number().int().min(1).max(10000).optional(),
  isPickable: z.boolean().optional(),
  isReceivable: z.boolean().optional(),
  status: z.enum(WAREHOUSE_BIN_STATUSES).optional()
});

const upsertWarehouseAccessSchema = z.object({
  userId: z.string().uuid(),
  canView: z.boolean().default(true),
  canManageBins: z.boolean().default(false),
  canPutaway: z.boolean().default(false),
  canPick: z.boolean().default(false),
  canTransferOut: z.boolean().default(false),
  canTransferIn: z.boolean().default(false),
  canManageTraceability: z.boolean().default(false),
  expiresAt: z.string().datetime().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional()
});

const revokeWarehouseAccessSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().trim().max(500).nullable().optional()
});

const warehouseReceivePutawaySchema = z.object({
  destinationBinId: z.string().uuid().nullable().optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        variantId: z.string().uuid().nullable().optional(),
        uomId: z.string().uuid().nullable().optional(),
        quantity: positiveDecimalField,
        unitCost: optionalCapacityField,
        binId: z.string().uuid().nullable().optional(),
        batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
        manufactureDate: isoDateField.nullable().optional(),
        expiryDate: isoDateField.nullable().optional(),
        supplierId: z.string().uuid().nullable().optional(),
        serialNumbers: serialArrayField.optional(),
        notes: z.string().trim().max(500).nullable().optional()
      })
    )
    .min(1)
    .max(100)
});

const executeWarehouseBinMoveSchema = z.object({
  taskType: z.enum(WAREHOUSE_TASK_TYPES).default('BIN_TRANSFER'),
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  uomId: z.string().uuid().nullable().optional(),
  quantity: positiveDecimalField,
  sourceBinId: z.string().uuid().nullable().optional(),
  destinationBinId: z.string().uuid(),
  lotId: z.string().uuid().nullable().optional(),
  batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
  serialNumbers: serialArrayField.optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional()
});

const warehousePickAndIssueSchema = z.object({
  sourceBinId: z.string().uuid().nullable().optional(),
  referenceCode: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        variantId: z.string().uuid().nullable().optional(),
        uomId: z.string().uuid().nullable().optional(),
        quantity: positiveDecimalField,
        sourceBinId: z.string().uuid().nullable().optional(),
        lotId: z.string().uuid().nullable().optional(),
        batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
        serialNumbers: serialArrayField.optional()
      })
    )
    .min(1)
    .max(100)
});

const createWarehouseTransferSchema = z
  .object({
    sourceWarehouseId: z.string().uuid(),
    destinationWarehouseId: z.string().uuid(),
    transferMode: z.enum(WAREHOUSE_TRANSFER_MODES).default('TWO_STEP'),
    priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
    submitForApproval: z.boolean().default(true),
    expectedDeliveryAt: z.string().datetime().nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
    lines: z
      .array(
        z.object({
          productId: z.string().uuid(),
          variantId: z.string().uuid().nullable().optional(),
          uomId: z.string().uuid().nullable().optional(),
          quantity: positiveDecimalField,
          sourceBinId: z.string().uuid().nullable().optional(),
          destinationBinId: z.string().uuid().nullable().optional(),
          lotId: z.string().uuid().nullable().optional(),
          batchNumber: z.string().trim().min(1).max(120).nullable().optional(),
          expiryDate: isoDateField.nullable().optional(),
          serialNumbers: serialArrayField.optional(),
          notes: z.string().trim().max(500).nullable().optional()
        })
      )
      .min(1)
      .max(100)
  })
  .superRefine((data, ctx) => {
    if (data.sourceWarehouseId === data.destinationWarehouseId) {
      ctx.addIssue({
        code: 'custom',
        path: ['destinationWarehouseId'],
        message: 'Destination warehouse must differ from source warehouse.'
      });
    }
  });

const decideWarehouseTransferSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT', 'CANCEL']),
  reason: z.string().trim().max(500).nullable().optional()
});

const dispatchWarehouseTransferSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional()
});

const receiveWarehouseTransferSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(160).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  lines: z
    .array(
      z.object({
        lineId: z.string().uuid(),
        receiveQuantity: positiveDecimalField,
        destinationBinId: z.string().uuid().nullable().optional()
      })
    )
    .optional()
});

const upsertLotSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  batchNumber: z.string().trim().min(1).max(120),
  manufactureDate: isoDateField.nullable().optional(),
  expiryDate: isoDateField.nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  qcStatus: z.enum(LOT_QC_STATUSES).default('RELEASED'),
  qcNotes: z.string().trim().max(500).nullable().optional()
});

const updateLotQcStatusSchema = z.object({
  qcStatus: z.enum(LOT_QC_STATUSES),
  qcNotes: z.string().trim().max(500).nullable().optional()
});

const updateSerialStatusSchema = z.object({
  status: z.enum(['IN_STOCK', 'QUARANTINED', 'SCRAPPED']),
  notes: z.string().trim().max(500).nullable().optional()
});

const warehouseQuerySchema = z.object({
  status: z.enum(WAREHOUSE_STATUSES).optional(),
  warehouseType: z.enum(WAREHOUSE_TYPES).optional(),
  branchId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25)
});

const traceabilityQuerySchema = z.object({
  productId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  batchNumber: z.string().trim().max(120).optional(),
  serialNumber: z.string().trim().max(120).optional(),
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional()
});

const pickSuggestionQuerySchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().optional(),
  quantity: positiveDecimalField
});

module.exports = {
  WAREHOUSE_TYPES,
  WAREHOUSE_STATUSES,
  WAREHOUSE_PICKING_STRATEGIES,
  WAREHOUSE_BIN_LEVELS,
  WAREHOUSE_BIN_STATUSES,
  WAREHOUSE_TRANSFER_MODES,
  WAREHOUSE_TRANSFER_STATUSES,
  WAREHOUSE_TASK_TYPES,
  WAREHOUSE_TASK_STATUSES,
  LOT_QC_STATUSES,
  SERIAL_STATUSES,
  createWarehouseSchema,
  updateWarehouseSchema,
  createWarehouseBinSchema,
  updateWarehouseBinSchema,
  upsertWarehouseAccessSchema,
  revokeWarehouseAccessSchema,
  warehouseReceivePutawaySchema,
  executeWarehouseBinMoveSchema,
  warehousePickAndIssueSchema,
  createWarehouseTransferSchema,
  decideWarehouseTransferSchema,
  dispatchWarehouseTransferSchema,
  receiveWarehouseTransferSchema,
  upsertLotSchema,
  updateLotQcStatusSchema,
  updateSerialStatusSchema,
  warehouseQuerySchema,
  traceabilityQuerySchema,
  pickSuggestionQuerySchema
};
