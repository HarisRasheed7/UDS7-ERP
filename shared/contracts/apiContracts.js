'use strict';

const { z } = require('zod');

const API_BASE_PATH = '/api/v1';

const API_HEADERS = Object.freeze({
  REQUEST_ID: 'x-request-id',
  CORRELATION_ID: 'x-correlation-id',
  ORGANIZATION_ID: 'x-organization-id',
  IDEMPOTENCY_KEY: 'idempotency-key',
  IDEMPOTENCY_REPLAYED: 'x-idempotency-replayed',
  IF_MATCH: 'if-match',
  ETAG: 'etag'
});

const PAGINATION_DEFAULTS = Object.freeze({
  DEFAULT_PAGE: 1,
  DEFAULT_PAGE_SIZE: 25,
  MAX_PAGE_SIZE: 100
});

const SORT_TOKEN_RE = /^-?[a-zA-Z][a-zA-Z0-9_]*(?:,-?[a-zA-Z][a-zA-Z0-9_]*)*$/;
const ISO_DATE_OR_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

const uuidSchema = z.string().uuid('Must be a valid UUID.');

const uuidParamSchema = z.object({
  id: uuidSchema
});

const idempotencyKeySchema = z
  .string()
  .trim()
  .regex(
    IDEMPOTENCY_KEY_RE,
    'Idempotency-Key must be 8-128 characters using letters, numbers, dots, underscores, colons, or hyphens.'
  );

const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(PAGINATION_DEFAULTS.DEFAULT_PAGE),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGINATION_DEFAULTS.MAX_PAGE_SIZE)
    .default(PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE)
});

const cursorPaginationQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(512).optional(),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(PAGINATION_DEFAULTS.MAX_PAGE_SIZE)
    .default(PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE)
});

/**
 * Validates optional ISO calendar date or timestamp range boundaries.
 */
const dateRangeBaseShape = {
  from: z
    .string()
    .trim()
    .regex(ISO_DATE_OR_DATETIME_RE, 'Invalid ISO date or timestamp in "from".')
    .optional(),
  to: z
    .string()
    .trim()
    .regex(ISO_DATE_OR_DATETIME_RE, 'Invalid ISO date or timestamp in "to".')
    .optional()
};

/**
 * Builds a unified list query Zod schema with server-capped pagination,
 * whitelisted sort fields, date range check, search term, and extra filter fields.
 * Unknown query keys are stripped automatically to guard against injection/mass assignment.
 *
 * @param {{
 *   allowedSortFields?: string[],
 *   filtersShape?: Record<string, import('zod').ZodTypeAny>,
 *   maxPageSize?: number
 * }} [options]
 */
function createListQuerySchema(options = {}) {
  const {
    allowedSortFields = [],
    filtersShape = {},
    maxPageSize = PAGINATION_DEFAULTS.MAX_PAGE_SIZE
  } = options;

  const baseSchema = z.object({
    page: z.coerce.number().int().min(1).default(PAGINATION_DEFAULTS.DEFAULT_PAGE),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(maxPageSize)
      .default(Math.min(PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE, maxPageSize)),
    sort: z
      .string()
      .trim()
      .regex(SORT_TOKEN_RE, 'Sort must be comma-separated field names with optional "-" prefix.')
      .optional(),
    q: z.string().trim().min(1).max(120).optional(),
    ...dateRangeBaseShape,
    ...filtersShape
  });

  return baseSchema.superRefine((val, ctx) => {
    if (val.from && val.to && new Date(val.from).getTime() > new Date(val.to).getTime()) {
      ctx.addIssue({
        code: 'custom',
        path: ['from'],
        message: '"from" date must not be later than "to" date.'
      });
    }

    if (val.sort && allowedSortFields.length > 0) {
      const allowed = new Set(allowedSortFields);
      const tokens = val.sort.split(',');
      for (const token of tokens) {
        const cleanField = token.startsWith('-') ? token.slice(1) : token;
        if (!allowed.has(cleanField)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sort'],
            message: `Sort field "${cleanField}" is not allowed.`
          });
        }
      }
    }
  });
}

/**
 * Builds a canonical single-resource or collection JSON success envelope.
 * @param {any} data
 * @param {string} requestId
 * @param {object} [meta]
 */
function buildSuccessEnvelope(data, requestId, meta) {
  const body = {
    success: true,
    data
  };
  if (meta !== undefined) {
    body.meta = meta;
  }
  if (requestId) {
    body.requestId = requestId;
  }
  return body;
}

/**
 * Builds a canonical API error JSON envelope.
 * @param {{ code: string, message: string, details?: Array<object> }} errorInfo
 * @param {string} [requestId]
 */
function buildErrorEnvelope(errorInfo, requestId) {
  const body = {
    success: false,
    error: {
      code: errorInfo.code,
      message: errorInfo.message,
      details: Array.isArray(errorInfo.details) ? errorInfo.details : []
    }
  };
  if (requestId) {
    body.requestId = requestId;
  }
  return body;
}

module.exports = {
  API_BASE_PATH,
  API_HEADERS,
  PAGINATION_DEFAULTS,
  IDEMPOTENCY_KEY_RE,
  uuidSchema,
  uuidParamSchema,
  idempotencyKeySchema,
  paginationQuerySchema,
  cursorPaginationQuerySchema,
  createListQuerySchema,
  buildSuccessEnvelope,
  buildErrorEnvelope
};
