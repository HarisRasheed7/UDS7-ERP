'use strict';

const { z } = require('zod');

const SEARCH_ENTITY_TYPES = Object.freeze([
  'PRODUCT',
  'CUSTOMER',
  'SUPPLIER',
  'DOCUMENT',
  'WORKFLOW_DEFINITION',
  'WORKFLOW_INSTANCE',
  'COMPANY',
  'BRANCH',
  'DEPARTMENT',
  'BACKGROUND_JOB'
]);

const FAVORITE_ITEM_TYPES = Object.freeze(['PAGE', 'RECORD', 'REPORT', 'DASHBOARD', 'WORKFLOW']);

const RECENT_ITEM_TYPES = Object.freeze(['PAGE', 'RECORD', 'SEARCH_QUERY', 'ACTION', 'REPORT']);

const searchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  entityType: z.enum(SEARCH_ENTITY_TYPES).optional(),
  status: z.string().trim().toUpperCase().max(32).optional(),
  branchId: z.string().uuid().optional(),
  category: z.string().trim().max(80).optional(),
  ownerUserId: z.string().uuid().optional(),
  dateFrom: z.string().datetime().optional(),
  dateTo: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20)
});

const searchSuggestQuerySchema = z.object({
  q: z.string().trim().min(1).max(120),
  limit: z.coerce.number().int().min(1).max(20).default(8)
});

const createFavoriteSchema = z
  .object({
    itemType: z.enum(FAVORITE_ITEM_TYPES).default('RECORD'),
    entityType: z.enum(SEARCH_ENTITY_TYPES).nullable().optional(),
    entityId: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    subtitle: z.string().trim().max(255).nullable().optional(),
    actionUrl: z.string().trim().min(1).max(300),
    requiredPermission: z.string().trim().max(120).nullable().optional(),
    companyId: z.string().uuid().nullable().optional(),
    branchId: z.string().uuid().nullable().optional(),
    pinnedOrder: z.coerce.number().int().min(0).max(10000).default(0)
  })
  .superRefine((data, ctx) => {
    if (!data.actionUrl.startsWith('/') || data.actionUrl.startsWith('//')) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionUrl'],
        message: 'Favorite actionUrl must be a safe internal application path starting with /.'
      });
    }
    if (data.itemType === 'RECORD' && (!data.entityType || !data.entityId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['entityId'],
        message: 'Record favorites require entityType and entityId.'
      });
    }
  });

const recordRecentItemSchema = z
  .object({
    itemType: z.enum(RECENT_ITEM_TYPES),
    entityType: z.enum(SEARCH_ENTITY_TYPES).nullable().optional(),
    entityId: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(1).max(200),
    subtitle: z.string().trim().max(255).nullable().optional(),
    actionUrl: z.string().trim().max(300).nullable().optional(),
    searchQuery: z.string().trim().max(200).nullable().optional(),
    requiredPermission: z.string().trim().max(120).nullable().optional(),
    companyId: z.string().uuid().nullable().optional(),
    branchId: z.string().uuid().nullable().optional()
  })
  .superRefine((data, ctx) => {
    if (data.actionUrl && (!data.actionUrl.startsWith('/') || data.actionUrl.startsWith('//'))) {
      ctx.addIssue({
        code: 'custom',
        path: ['actionUrl'],
        message: 'Recent actionUrl must be a safe internal application path starting with /.'
      });
    }
  });

const syncSearchIndexSchema = z
  .object({
    mode: z.enum(['INCREMENTAL', 'REBUILD']).default('INCREMENTAL'),
    simulateFailure: z.boolean().default(false)
  })
  .default({ mode: 'INCREMENTAL', simulateFailure: false });

module.exports = {
  SEARCH_ENTITY_TYPES,
  FAVORITE_ITEM_TYPES,
  RECENT_ITEM_TYPES,
  searchQuerySchema,
  searchSuggestQuerySchema,
  createFavoriteSchema,
  recordRecentItemSchema,
  syncSearchIndexSchema
};
