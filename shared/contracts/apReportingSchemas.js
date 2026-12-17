'use strict';

const { z } = require('zod');

const uuidSchema = z.string().uuid();
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const apAgingQuerySchema = z.object({
  supplierId: uuidSchema.optional(),
  asOfDate: isoDateSchema.optional()
});

const apStatementQuerySchema = z.object({
  fromDate: isoDateSchema.optional(),
  toDate: isoDateSchema.optional()
});

const apReconciliationQuerySchema = z.object({
  asOfDate: isoDateSchema.optional()
});

module.exports = {
  apAgingQuerySchema,
  apStatementQuerySchema,
  apReconciliationQuerySchema
};
