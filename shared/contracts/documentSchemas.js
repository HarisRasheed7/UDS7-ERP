'use strict';

const { z } = require('zod');

const DOCUMENT_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  ARCHIVED: 'ARCHIVED'
});

const DOCUMENT_SCAN_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  CLEAN: 'CLEAN',
  QUARANTINED: 'QUARANTINED'
});

const DOCUMENT_VISIBILITY_SCOPES = Object.freeze({
  ORGANIZATION: 'ORGANIZATION',
  RESTRICTED: 'RESTRICTED'
});

const DOCUMENT_CATEGORIES = Object.freeze([
  'GENERAL',
  'CONTRACT',
  'INVOICE',
  'CERTIFICATE',
  'SPECIFICATION',
  'IDENTITY',
  'COMPLIANCE',
  'IMAGE',
  'REPORT',
  'OTHER'
]);

const DOCUMENT_ENTITY_TYPES = Object.freeze([
  'ORGANIZATION',
  'COMPANY',
  'BRANCH',
  'PRODUCT',
  'CUSTOMER',
  'SUPPLIER',
  'EMPLOYEE',
  'INVOICE',
  'CONTRACT',
  'PROJECT',
  'ASSET',
  'TICKET'
]);

const DOCUMENT_LINK_ROLES = Object.freeze([
  'ATTACHMENT',
  'CONTRACT',
  'CERTIFICATE',
  'SPEC_SHEET',
  'INVOICE_COPY',
  'PRIMARY_IMAGE',
  'COMPLIANCE_DOC',
  'OTHER'
]);

const ALLOWED_DOCUMENT_EXTENSION_MIMES = Object.freeze({
  '.pdf': Object.freeze(['application/pdf']),
  '.png': Object.freeze(['image/png']),
  '.jpg': Object.freeze(['image/jpeg']),
  '.jpeg': Object.freeze(['image/jpeg']),
  '.webp': Object.freeze(['image/webp']),
  '.txt': Object.freeze(['text/plain']),
  '.csv': Object.freeze(['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel']),
  '.json': Object.freeze(['application/json', 'text/plain']),
  '.xlsx': Object.freeze([
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip'
  ]),
  '.docx': Object.freeze([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip'
  ])
});

const DEFAULT_MAX_DOCUMENT_BYTES = 524288; // 512 KiB binary default (~700 KB JSON-encoded)

const uuidOptionalNullable = z.string().uuid().nullable().optional();

const tagsSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(15)
  .default([])
  .transform((list) => Array.from(new Set(list.map((item) => item.toLowerCase()))));

const createDocumentFolderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required.').max(120),
  description: z.string().trim().max(500).nullable().optional(),
  parentFolderId: uuidOptionalNullable,
  companyId: uuidOptionalNullable,
  branchId: uuidOptionalNullable
});

const updateDocumentFolderSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    parentFolderId: uuidOptionalNullable
  })
  .refine(
    (payload) => Object.keys(payload).length > 0,
    'At least one folder field must be provided.'
  );

const uploadDocumentSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    filename: z.string().trim().min(1, 'Filename is required.').max(240),
    mimeType: z.string().trim().min(3, 'MIME type is required.').max(140),
    contentBase64: z
      .string()
      .min(1, 'Encoded file content is required.')
      .max(1200000, 'Uploaded payload exceeds maximum allowed transfer limit.'),
    category: z.enum(DOCUMENT_CATEGORIES).default('GENERAL'),
    description: z.string().trim().max(2000).nullable().optional(),
    tags: tagsSchema.optional().default([]),
    folderId: uuidOptionalNullable,
    companyId: uuidOptionalNullable,
    branchId: uuidOptionalNullable,
    visibilityScope: z.enum(['ORGANIZATION', 'RESTRICTED']).default('ORGANIZATION'),
    retentionDays: z.coerce.number().int().min(1).max(36500).nullable().optional(),
    entityType: z.enum(DOCUMENT_ENTITY_TYPES).optional(),
    entityId: z.string().uuid().optional(),
    linkRole: z.enum(DOCUMENT_LINK_ROLES).default('ATTACHMENT')
  })
  .superRefine((data, ctx) => {
    if ((data.entityType && !data.entityId) || (!data.entityType && data.entityId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['entityId'],
        message: 'entityType and entityId must both be provided when attaching during upload.'
      });
    }
  });

const uploadDocumentVersionSchema = z.object({
  filename: z.string().trim().min(1, 'Filename is required.').max(240),
  mimeType: z.string().trim().min(3, 'MIME type is required.').max(140),
  contentBase64: z
    .string()
    .min(1, 'Encoded file content is required.')
    .max(1200000, 'Uploaded payload exceeds maximum allowed transfer limit.'),
  changeNote: z.string().trim().max(500).nullable().optional()
});

const updateDocumentMetadataSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    category: z.enum(DOCUMENT_CATEGORIES).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    tags: tagsSchema.optional(),
    folderId: uuidOptionalNullable,
    visibilityScope: z.enum(['ORGANIZATION', 'RESTRICTED']).optional(),
    retentionDays: z.coerce.number().int().min(1).max(36500).nullable().optional()
  })
  .refine(
    (payload) => Object.keys(payload).length > 0,
    'At least one document metadata field must be updated.'
  );

const attachDocumentLinkSchema = z.object({
  entityType: z.enum(DOCUMENT_ENTITY_TYPES),
  entityId: z.string().uuid('Valid entityId UUID is required.'),
  linkRole: z.enum(DOCUMENT_LINK_ROLES).default('ATTACHMENT')
});

const createSignedDownloadSchema = z.object({
  versionNumber: z.coerce.number().int().min(1).max(10000).optional(),
  ttlSeconds: z.coerce.number().int().min(10).max(300).default(60)
});

module.exports = {
  DOCUMENT_STATUSES,
  DOCUMENT_SCAN_STATUSES,
  DOCUMENT_VISIBILITY_SCOPES,
  DOCUMENT_CATEGORIES,
  DOCUMENT_ENTITY_TYPES,
  DOCUMENT_LINK_ROLES,
  ALLOWED_DOCUMENT_EXTENSION_MIMES,
  DEFAULT_MAX_DOCUMENT_BYTES,
  createDocumentFolderSchema,
  updateDocumentFolderSchema,
  uploadDocumentSchema,
  uploadDocumentVersionSchema,
  updateDocumentMetadataSchema,
  attachDocumentLinkSchema,
  createSignedDownloadSchema
};
