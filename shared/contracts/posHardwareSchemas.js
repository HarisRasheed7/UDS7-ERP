'use strict';

const { z } = require('zod');
const { parsePositiveDecimalString, parseNonNegativeDecimalString } = require('./inventorySchemas');

const POS_HARDWARE_DEVICE_TYPES = Object.freeze([
  'RECEIPT_PRINTER',
  'BARCODE_SCANNER',
  'CASH_DRAWER',
  'PAYMENT_TERMINAL',
  'CUSTOMER_DISPLAY',
  'WEIGHT_SCALE'
]);

const POS_HARDWARE_DRIVER_PROTOCOLS = Object.freeze([
  'ESC_POS_NETWORK',
  'ESC_POS_USB',
  'BROWSER_PRINT',
  'HID_WEDGE',
  'SERIAL_SCALE',
  'SIMULATED_TERMINAL',
  'REST_TERMINAL_BRIDGE'
]);

const POS_SIMULATOR_MODES = Object.freeze([
  'HEALTHY',
  'OFFLINE',
  'PAPER_OUT',
  'JAMMED',
  'TIMEOUT',
  'DECLINED'
]);

const POS_HARDWARE_DEVICE_STATUSES = Object.freeze(['ONLINE', 'DEGRADED', 'OFFLINE', 'DISABLED']);
const POS_RECEIPT_PAPER_WIDTHS = Object.freeze(['80MM', '58MM']);
const POS_PRINTER_FALLBACK_MODES = Object.freeze([
  'BROWSER_PRINT',
  'EMAIL_RECEIPT',
  'MANUAL_QUEUE'
]);
const POS_PRINT_DOCUMENT_TYPES = Object.freeze([
  'SALE_RECEIPT',
  'RETURN_RECEIPT',
  'SHIFT_Z_REPORT',
  'STORE_EOD_REPORT',
  'DRAWER_AUDIT'
]);
const POS_PRINT_JOB_STATUSES = Object.freeze([
  'QUEUED',
  'PRINTED',
  'FAILED',
  'FALLBACK_BROWSER',
  'FALLBACK_EMAIL'
]);
const POS_DRAWER_TRIGGER_REASONS = Object.freeze([
  'CASH_SALE',
  'CASH_REFUND',
  'NO_SALE',
  'PAY_IN',
  'SAFE_DROP',
  'DIAGNOSTIC_TEST'
]);
const POS_TERMINAL_INTENT_TYPES = Object.freeze(['AUTH_CAPTURE', 'REFUND', 'VOID']);
const POS_TERMINAL_INTENT_STATUSES = Object.freeze([
  'PENDING',
  'APPROVED',
  'DECLINED',
  'TIMEOUT',
  'CANCELLED',
  'SETTLED'
]);
const POS_STORE_DAY_CLOSE_STATUSES = Object.freeze(['DRAFT', 'SUBMITTED', 'RECONCILED']);

const uuidSchema = z.string().uuid();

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

const createHardwareProfileSchema = z.object({
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  warehouseId: uuidSchema.optional().nullable(),
  profileCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  receiptPaperWidth: z.enum(POS_RECEIPT_PAPER_WIDTHS).optional().default('80MM'),
  printerFallbackMode: z.enum(POS_PRINTER_FALLBACK_MODES).optional().default('BROWSER_PRINT'),
  autoCutReceipt: z.boolean().optional().default(true),
  openDrawerOnCash: z.boolean().optional().default(true),
  drawerKickPulseMs: z.coerce.number().int().min(40).max(500).optional().default(120),
  barcodePrefixStrip: z.string().max(16).optional().nullable(),
  barcodeSuffixStrip: z.string().max(16).optional().nullable(),
  enableVariableWeightBarcode: z.boolean().optional().default(true),
  weightUnitDefault: z.string().trim().min(1).max(16).optional().default('KG'),
  terminalTimeoutMs: z.coerce.number().int().min(1000).max(120000).optional().default(30000),
  maxPrintRetries: z.coerce.number().int().min(0).max(10).optional().default(3)
});

const updateHardwareProfileSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  receiptPaperWidth: z.enum(POS_RECEIPT_PAPER_WIDTHS).optional(),
  printerFallbackMode: z.enum(POS_PRINTER_FALLBACK_MODES).optional(),
  autoCutReceipt: z.boolean().optional(),
  openDrawerOnCash: z.boolean().optional(),
  drawerKickPulseMs: z.coerce.number().int().min(40).max(500).optional(),
  barcodePrefixStrip: z.string().max(16).optional().nullable(),
  barcodeSuffixStrip: z.string().max(16).optional().nullable(),
  enableVariableWeightBarcode: z.boolean().optional(),
  weightUnitDefault: z.string().trim().min(1).max(16).optional(),
  terminalTimeoutMs: z.coerce.number().int().min(1000).max(120000).optional(),
  maxPrintRetries: z.coerce.number().int().min(0).max(10).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const createHardwareDeviceSchema = z.object({
  registerId: uuidSchema,
  profileId: uuidSchema.optional().nullable(),
  deviceCode: z.string().trim().min(2).max(48),
  name: z.string().trim().min(2).max(160),
  deviceType: z.enum(POS_HARDWARE_DEVICE_TYPES),
  driverProtocol: z.enum(POS_HARDWARE_DRIVER_PROTOCOLS),
  endpointUri: z.string().trim().max(255).optional().nullable(),
  simulatorMode: z.enum(POS_SIMULATOR_MODES).optional().default('HEALTHY'),
  status: z.enum(POS_HARDWARE_DEVICE_STATUSES).optional().default('ONLINE'),
  isPrimary: z.boolean().optional().default(true),
  capabilities: z.record(z.string(), z.unknown()).optional().default({})
});

const updateHardwareDeviceSchema = z.object({
  profileId: uuidSchema.optional().nullable(),
  name: z.string().trim().min(2).max(160).optional(),
  driverProtocol: z.enum(POS_HARDWARE_DRIVER_PROTOCOLS).optional(),
  endpointUri: z.string().trim().max(255).optional().nullable(),
  simulatorMode: z.enum(POS_SIMULATOR_MODES).optional(),
  status: z.enum(POS_HARDWARE_DEVICE_STATUSES).optional(),
  isPrimary: z.boolean().optional(),
  capabilities: z.record(z.string(), z.unknown()).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const runDeviceDiagnosticSchema = z.object({
  testType: z.string().trim().min(2).max(48).optional().default('SELF_TEST'),
  simulateModeOverride: z.enum(POS_SIMULATOR_MODES).optional()
});

const parseBarcodeScanSchema = z.object({
  registerId: uuidSchema.optional(),
  profileId: uuidSchema.optional(),
  rawScan: z.string().min(1).max(128)
});

const dispatchPrintJobSchema = z.object({
  registerId: uuidSchema,
  sessionId: uuidSchema.optional().nullable(),
  transactionId: uuidSchema.optional().nullable(),
  deviceId: uuidSchema.optional().nullable(),
  documentType: z.enum(POS_PRINT_DOCUMENT_TYPES),
  customTitle: z.string().trim().max(120).optional().nullable(),
  customBody: z.string().max(8000).optional().nullable(),
  fallbackOnFailure: z.boolean().optional().default(true),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const retryOrFallbackPrintJobSchema = z.object({
  action: z.enum(['RETRY_DEVICE', 'FALLBACK_BROWSER', 'FALLBACK_EMAIL']),
  recipientEmail: z.string().email().optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const kickCashDrawerSchema = z.object({
  registerId: uuidSchema,
  sessionId: uuidSchema.optional().nullable(),
  deviceId: uuidSchema.optional().nullable(),
  transactionId: uuidSchema.optional().nullable(),
  triggerReason: z.enum(POS_DRAWER_TRIGGER_REASONS),
  auditNote: z.string().trim().max(500).optional().nullable()
});

const createPaymentTerminalIntentSchema = z.object({
  registerId: uuidSchema,
  sessionId: uuidSchema.optional().nullable(),
  deviceId: uuidSchema.optional().nullable(),
  transactionId: uuidSchema.optional().nullable(),
  intentType: z.enum(POS_TERMINAL_INTENT_TYPES).optional().default('AUTH_CAPTURE'),
  requestedAmount: positiveDecimalField,
  currencyCode: z.string().trim().length(3).toUpperCase().optional().default('USD'),
  idempotencyKey: z.string().trim().min(4).max(128).optional()
});

const cancelPaymentTerminalIntentSchema = z.object({
  reason: z.string().trim().min(2).max(500).optional().default('Cashier cancelled terminal prompt'),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const submitStoreDayCloseSchema = z.object({
  businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  companyId: uuidSchema.optional().nullable(),
  branchId: uuidSchema.optional().nullable(),
  warehouseId: uuidSchema.optional().nullable(),
  countedCashTotal: nonNegativeDecimalField,
  notes: z.string().trim().max(1000).optional().nullable(),
  allowWithZeroSessions: z.boolean().optional().default(false)
});

const reconcileStoreDayCloseSchema = z.object({
  reconciliationNotes: z.string().trim().max(1000).optional().nullable(),
  expectedVersion: z.coerce.number().int().min(1).optional()
});

const posHardwareListQuerySchema = z.object({
  registerId: uuidSchema.optional(),
  deviceType: z.enum(POS_HARDWARE_DEVICE_TYPES).optional(),
  status: z.string().trim().max(32).optional(),
  warehouseId: uuidSchema.optional(),
  businessDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0)
});

module.exports = {
  POS_HARDWARE_DEVICE_TYPES,
  POS_HARDWARE_DRIVER_PROTOCOLS,
  POS_SIMULATOR_MODES,
  POS_HARDWARE_DEVICE_STATUSES,
  POS_RECEIPT_PAPER_WIDTHS,
  POS_PRINTER_FALLBACK_MODES,
  POS_PRINT_DOCUMENT_TYPES,
  POS_PRINT_JOB_STATUSES,
  POS_DRAWER_TRIGGER_REASONS,
  POS_TERMINAL_INTENT_TYPES,
  POS_TERMINAL_INTENT_STATUSES,
  POS_STORE_DAY_CLOSE_STATUSES,
  createHardwareProfileSchema,
  updateHardwareProfileSchema,
  createHardwareDeviceSchema,
  updateHardwareDeviceSchema,
  runDeviceDiagnosticSchema,
  parseBarcodeScanSchema,
  dispatchPrintJobSchema,
  retryOrFallbackPrintJobSchema,
  kickCashDrawerSchema,
  createPaymentTerminalIntentSchema,
  cancelPaymentTerminalIntentSchema,
  submitStoreDayCloseSchema,
  reconcileStoreDayCloseSchema,
  posHardwareListQuerySchema
};
