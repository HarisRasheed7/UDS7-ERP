'use strict';

const { z } = require('zod');
const { toDecimal } = require('../utils/money');
const { createListQuerySchema, uuidSchema } = require('./apiContracts');

const MASTER_DATA_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
  ARCHIVED: 'ARCHIVED'
});

const UOM_CATEGORIES = Object.freeze({
  COUNT: 'COUNT',
  WEIGHT: 'WEIGHT',
  VOLUME: 'VOLUME',
  LENGTH: 'LENGTH',
  TIME: 'TIME',
  PACKAGING: 'PACKAGING',
  OTHER: 'OTHER'
});

const TAX_TYPES = Object.freeze({
  SALES: 'SALES',
  PURCHASE: 'PURCHASE',
  BOTH: 'BOTH',
  EXEMPT: 'EXEMPT'
});

const PRODUCT_TYPES = Object.freeze({
  STOCK_ITEM: 'STOCK_ITEM',
  NON_STOCK_ITEM: 'NON_STOCK_ITEM',
  SERVICE: 'SERVICE',
  BUNDLE: 'BUNDLE',
  KIT: 'KIT',
  RAW_MATERIAL: 'RAW_MATERIAL',
  FINISHED_GOOD: 'FINISHED_GOOD',
  ASSET: 'ASSET',
  DIGITAL: 'DIGITAL'
});

const TRACKING_TYPES = Object.freeze({
  NONE: 'NONE',
  BATCH: 'BATCH',
  SERIAL: 'SERIAL',
  BOTH: 'BOTH'
});

const BARCODE_TYPES = Object.freeze({
  EAN13: 'EAN13',
  UPCA: 'UPCA',
  CODE128: 'CODE128',
  QR: 'QR',
  INTERNAL: 'INTERNAL',
  OTHER: 'OTHER'
});

const PARTY_TYPES = Object.freeze({
  INDIVIDUAL: 'INDIVIDUAL',
  COMPANY: 'COMPANY',
  ORGANIZATION: 'ORGANIZATION',
  GROUP: 'GROUP'
});

const ADDRESS_TYPES = Object.freeze({
  BILLING: 'BILLING',
  SHIPPING: 'SHIPPING',
  OFFICE: 'OFFICE',
  HOME: 'HOME',
  WAREHOUSE: 'WAREHOUSE',
  BRANCH: 'BRANCH',
  DELIVERY: 'DELIVERY'
});

const DUPLICATE_ENTITY_TYPES = Object.freeze({
  PRODUCT: 'PRODUCT',
  CUSTOMER: 'CUSTOMER',
  SUPPLIER: 'SUPPLIER',
  TAX_PROFILE: 'TAX_PROFILE',
  UOM: 'UOM'
});

const IMPORT_ENTITY_TYPES = Object.freeze({
  PRODUCTS: 'PRODUCTS',
  CUSTOMERS: 'CUSTOMERS',
  SUPPLIERS: 'SUPPLIERS',
  TAX_PROFILES: 'TAX_PROFILES',
  UOMS: 'UOMS'
});

const IMPORT_MODES = Object.freeze({
  VALIDATE_ONLY: 'VALIDATE_ONLY',
  COMMIT: 'COMMIT'
});

const MASTER_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;
const COUNTRY_CODE_RE = /^[A-Z]{2}$/;
const DECIMAL_INPUT_RE = /^-?\d{1,16}(?:\.\d{1,6})?$/;

function createDecimalStringSchema({
  scale = 4,
  allowNegative = false,
  allowZero = true,
  maxPercent = null
} = {}) {
  return z.union([z.string().trim(), z.number().finite()]).transform((raw, ctx) => {
    const normalized = typeof raw === 'number' ? String(raw) : raw;
    if (!DECIMAL_INPUT_RE.test(normalized)) {
      ctx.addIssue({
        code: 'custom',
        message: `Must be a valid decimal value with up to ${scale} decimal places.`
      });
      return z.NEVER;
    }
    try {
      const d = toDecimal(normalized);
      if (!allowNegative && d.isNegative()) {
        ctx.addIssue({ code: 'custom', message: 'Decimal value cannot be negative.' });
        return z.NEVER;
      }
      if (!allowZero && d.isZero()) {
        ctx.addIssue({ code: 'custom', message: 'Decimal value must be greater than zero.' });
        return z.NEVER;
      }
      if (maxPercent !== null && d.greaterThan(maxPercent)) {
        ctx.addIssue({
          code: 'custom',
          message: `Decimal percentage must not exceed ${maxPercent}.`
        });
        return z.NEVER;
      }
      return d.toFixed(scale);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: err.message });
      return z.NEVER;
    }
  });
}

const moneyStringSchema = createDecimalStringSchema({ scale: 4, allowNegative: false });
const rateStringSchema = createDecimalStringSchema({
  scale: 6,
  allowNegative: false,
  allowZero: false
});
const taxPercentSchema = createDecimalStringSchema({
  scale: 6,
  allowNegative: false,
  allowZero: true,
  maxPercent: 100
});
const statusEnumSchema = z.enum(Object.values(MASTER_DATA_STATUSES));

const attachmentRefSchema = z.object({
  refId: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(200),
  category: z.string().trim().max(64).optional(),
  externalUrl: z.string().trim().max(500).optional()
});

// ---------------------------------------------------------------------------
// Reference Data Schemas
// ---------------------------------------------------------------------------

const createCurrencySchema = z.object({
  code: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE, 'Use 3-letter ISO currency code.'),
  name: z.string().trim().min(2).max(120),
  symbol: z.string().trim().min(1).max(12),
  decimalPlaces: z.coerce.number().int().min(0).max(4).default(2),
  exchangeRate: rateStringSchema.default('1.000000'),
  isBase: z.boolean().default(false)
});

const updateCurrencySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    symbol: z.string().trim().min(1).max(12).optional(),
    decimalPlaces: z.coerce.number().int().min(0).max(4).optional(),
    exchangeRate: rateStringSchema.optional(),
    isBase: z.boolean().optional(),
    status: statusEnumSchema.optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

const createTaxProfileSchema = z.object({
  code: z.string().trim().toUpperCase().regex(MASTER_CODE_RE, 'Invalid tax code format.'),
  name: z.string().trim().min(2).max(120),
  taxType: z.enum(Object.values(TAX_TYPES)).default(TAX_TYPES.BOTH),
  ratePercent: taxPercentSchema,
  isInclusive: z.boolean().default(false),
  isDefault: z.boolean().default(false),
  description: z.string().trim().max(500).optional()
});

const updateTaxProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    taxType: z.enum(Object.values(TAX_TYPES)).optional(),
    ratePercent: taxPercentSchema.optional(),
    isInclusive: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    status: statusEnumSchema.optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

const createPaymentTermSchema = z.object({
  code: z.string().trim().toUpperCase().regex(MASTER_CODE_RE, 'Invalid payment term code.'),
  name: z.string().trim().min(2).max(120),
  dueDays: z.coerce.number().int().min(0).max(3650).default(0),
  discountDays: z.coerce.number().int().min(0).max(3650).nullable().optional(),
  discountPercent: taxPercentSchema.nullable().optional(),
  isDefault: z.boolean().default(false),
  description: z.string().trim().max(500).optional()
});

const updatePaymentTermSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    dueDays: z.coerce.number().int().min(0).max(3650).optional(),
    discountDays: z.coerce.number().int().min(0).max(3650).nullable().optional(),
    discountPercent: taxPercentSchema.nullable().optional(),
    isDefault: z.boolean().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    status: statusEnumSchema.optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

const createUomSchema = z.object({
  code: z.string().trim().toUpperCase().regex(MASTER_CODE_RE, 'Invalid UOM code format.'),
  name: z.string().trim().min(1).max(100),
  uomCategory: z.enum(Object.values(UOM_CATEGORIES)).default(UOM_CATEGORIES.COUNT),
  isBase: z.boolean().default(false)
});

const updateUomSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    uomCategory: z.enum(Object.values(UOM_CATEGORIES)).optional(),
    isBase: z.boolean().optional(),
    status: statusEnumSchema.optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

const createUomConversionSchema = z
  .object({
    fromUomId: uuidSchema,
    toUomId: uuidSchema,
    conversionFactor: rateStringSchema
  })
  .refine((val) => val.fromUomId !== val.toUomId, {
    message: 'fromUomId and toUomId must be distinct units of measure.',
    path: ['toUomId']
  });

const createBrandSchema = z.object({
  code: z.string().trim().toUpperCase().regex(MASTER_CODE_RE, 'Invalid brand code format.'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional()
});

const createCategorySchema = z.object({
  parentId: uuidSchema.nullable().optional(),
  code: z.string().trim().toUpperCase().regex(MASTER_CODE_RE, 'Invalid category code format.'),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional()
});

const updateCategorySchema = z
  .object({
    parentId: uuidSchema.nullable().optional(),
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    status: statusEnumSchema.optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

// ---------------------------------------------------------------------------
// Reusable Contacts & Addresses Schemas
// ---------------------------------------------------------------------------

const createContactSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).optional(),
  jobTitle: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(255).optional(),
  phone: z.string().trim().max(50).optional(),
  mobile: z.string().trim().max(50).optional()
});

const createAddressSchema = z.object({
  addressType: z.enum(Object.values(ADDRESS_TYPES)).default(ADDRESS_TYPES.BILLING),
  label: z.string().trim().max(120).optional(),
  line1: z.string().trim().min(2).max(255),
  line2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(1).max(120),
  stateProvince: z.string().trim().max(120).optional(),
  postalCode: z.string().trim().max(32).optional(),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(COUNTRY_CODE_RE, 'Use 2-letter ISO country code.')
});

// ---------------------------------------------------------------------------
// Product & Service Catalog Schemas
// ---------------------------------------------------------------------------

const createProductVariantInputSchema = z.object({
  variantSku: z.string().trim().regex(MASTER_CODE_RE, 'Invalid variant SKU format.'),
  name: z.string().trim().min(1).max(200),
  attributeValues: z.record(z.string(), z.string().trim().max(120)).default({}),
  sellingPriceOverride: moneyStringSchema.nullable().optional(),
  costOverride: moneyStringSchema.nullable().optional()
});

const createProductBarcodeInputSchema = z.object({
  variantId: uuidSchema.nullable().optional(),
  barcodeType: z.enum(Object.values(BARCODE_TYPES)).default(BARCODE_TYPES.CODE128),
  barcodeValue: z.string().trim().min(3).max(128),
  isPrimary: z.boolean().default(false)
});

const createProductSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  sku: z.string().trim().regex(MASTER_CODE_RE, 'SKU must be 2-64 valid characters.'),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional(),
  productType: z.enum(Object.values(PRODUCT_TYPES)).default(PRODUCT_TYPES.STOCK_ITEM),
  trackingType: z.enum(Object.values(TRACKING_TYPES)).default(TRACKING_TYPES.NONE),
  categoryId: uuidSchema.nullable().optional(),
  brandId: uuidSchema.nullable().optional(),
  defaultUomId: uuidSchema,
  taxProfileId: uuidSchema.nullable().optional(),
  currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).default('USD'),
  sellingPrice: moneyStringSchema.default('0.0000'),
  standardCost: moneyStringSchema.optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  pricingConfig: z.record(z.string(), z.unknown()).default({}),
  inventoryConfig: z.record(z.string(), z.unknown()).default({}),
  attachmentRefs: z.array(attachmentRefSchema).max(25).default([]),
  variants: z.array(createProductVariantInputSchema).max(100).default([]),
  barcodes: z.array(createProductBarcodeInputSchema).max(20).default([]),
  customFields: z.record(z.string(), z.unknown()).optional()
});

const updateProductSchema = z
  .object({
    companyId: uuidSchema.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    name: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    productType: z.enum(Object.values(PRODUCT_TYPES)).optional(),
    trackingType: z.enum(Object.values(TRACKING_TYPES)).optional(),
    categoryId: uuidSchema.nullable().optional(),
    brandId: uuidSchema.nullable().optional(),
    defaultUomId: uuidSchema.optional(),
    taxProfileId: uuidSchema.nullable().optional(),
    currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).optional(),
    sellingPrice: moneyStringSchema.optional(),
    standardCost: moneyStringSchema.optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
    pricingConfig: z.record(z.string(), z.unknown()).optional(),
    inventoryConfig: z.record(z.string(), z.unknown()).optional(),
    attachmentRefs: z.array(attachmentRefSchema).max(25).optional(),
    status: statusEnumSchema.optional(),
    customFields: z.record(z.string(), z.unknown()).optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

// ---------------------------------------------------------------------------
// Customer & Supplier Schemas
// ---------------------------------------------------------------------------

const createCustomerSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  customerCode: z.string().trim().regex(MASTER_CODE_RE, 'Invalid customer code format.'),
  name: z.string().trim().min(2).max(200),
  customerType: z.enum(Object.values(PARTY_TYPES)).default(PARTY_TYPES.COMPANY),
  customerGroup: z.string().trim().max(80).optional(),
  email: z.string().trim().email().max(255).optional(),
  phone: z.string().trim().max(50).optional(),
  taxNumber: z.string().trim().max(100).optional(),
  currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).default('USD'),
  paymentTermId: uuidSchema.nullable().optional(),
  creditLimit: moneyStringSchema.default('0.0000'),
  primaryContactId: uuidSchema.nullable().optional(),
  billingAddressId: uuidSchema.nullable().optional(),
  shippingAddressId: uuidSchema.nullable().optional(),
  primaryContact: createContactSchema.optional(),
  billingAddress: createAddressSchema.optional(),
  shippingAddress: createAddressSchema.optional(),
  attachmentRefs: z.array(attachmentRefSchema).max(25).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  customFields: z.record(z.string(), z.unknown()).optional()
});

const updateCustomerSchema = z
  .object({
    companyId: uuidSchema.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    name: z.string().trim().min(2).max(200).optional(),
    customerType: z.enum(Object.values(PARTY_TYPES)).optional(),
    customerGroup: z.string().trim().max(80).nullable().optional(),
    email: z.string().trim().email().max(255).nullable().optional(),
    phone: z.string().trim().max(50).nullable().optional(),
    taxNumber: z.string().trim().max(100).nullable().optional(),
    currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).optional(),
    paymentTermId: uuidSchema.nullable().optional(),
    creditLimit: moneyStringSchema.optional(),
    primaryContactId: uuidSchema.nullable().optional(),
    billingAddressId: uuidSchema.nullable().optional(),
    shippingAddressId: uuidSchema.nullable().optional(),
    attachmentRefs: z.array(attachmentRefSchema).max(25).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    status: statusEnumSchema.optional(),
    customFields: z.record(z.string(), z.unknown()).optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

const createSupplierSchema = z.object({
  companyId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  supplierCode: z.string().trim().regex(MASTER_CODE_RE, 'Invalid supplier code format.'),
  name: z.string().trim().min(2).max(200),
  supplierType: z.enum(Object.values(PARTY_TYPES)).default(PARTY_TYPES.COMPANY),
  supplierCategory: z.string().trim().max(80).optional(),
  email: z.string().trim().email().max(255).optional(),
  phone: z.string().trim().max(50).optional(),
  taxNumber: z.string().trim().max(100).optional(),
  currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).default('USD'),
  paymentTermId: uuidSchema.nullable().optional(),
  leadTimeDays: z.coerce.number().int().min(0).max(3650).default(0),
  rating: z.coerce.number().int().min(1).max(5).nullable().optional(),
  primaryContactId: uuidSchema.nullable().optional(),
  billingAddressId: uuidSchema.nullable().optional(),
  shippingAddressId: uuidSchema.nullable().optional(),
  primaryContact: createContactSchema.optional(),
  billingAddress: createAddressSchema.optional(),
  shippingAddress: createAddressSchema.optional(),
  attachmentRefs: z.array(attachmentRefSchema).max(25).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  customFields: z.record(z.string(), z.unknown()).optional()
});

const updateSupplierSchema = z
  .object({
    companyId: uuidSchema.nullable().optional(),
    branchId: uuidSchema.nullable().optional(),
    name: z.string().trim().min(2).max(200).optional(),
    supplierType: z.enum(Object.values(PARTY_TYPES)).optional(),
    supplierCategory: z.string().trim().max(80).nullable().optional(),
    email: z.string().trim().email().max(255).nullable().optional(),
    phone: z.string().trim().max(50).nullable().optional(),
    taxNumber: z.string().trim().max(100).nullable().optional(),
    currencyCode: z.string().trim().toUpperCase().regex(CURRENCY_CODE_RE).optional(),
    paymentTermId: uuidSchema.nullable().optional(),
    leadTimeDays: z.coerce.number().int().min(0).max(3650).optional(),
    rating: z.coerce.number().int().min(1).max(5).nullable().optional(),
    primaryContactId: uuidSchema.nullable().optional(),
    billingAddressId: uuidSchema.nullable().optional(),
    shippingAddressId: uuidSchema.nullable().optional(),
    attachmentRefs: z.array(attachmentRefSchema).max(25).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    status: statusEnumSchema.optional(),
    customFields: z.record(z.string(), z.unknown()).optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided.'
  });

// ---------------------------------------------------------------------------
// Queries, Duplicate Check & Bulk Import Schemas
// ---------------------------------------------------------------------------

const masterDataListQuerySchema = createListQuerySchema({
  allowedSortFields: ['createdAt', 'updatedAt', 'name', 'code', 'sku', 'status'],
  filtersShape: {
    status: statusEnumSchema.optional(),
    includeArchived: z.enum(['true', 'false']).optional(),
    companyId: uuidSchema.optional(),
    branchId: uuidSchema.optional(),
    categoryId: uuidSchema.optional(),
    brandId: uuidSchema.optional(),
    productType: z.enum(Object.values(PRODUCT_TYPES)).optional(),
    partyType: z.enum(Object.values(PARTY_TYPES)).optional()
  }
});

const duplicateCheckSchema = z.object({
  entityType: z.enum(Object.values(DUPLICATE_ENTITY_TYPES)),
  excludeId: uuidSchema.optional(),
  code: z.string().trim().max(64).optional(),
  sku: z.string().trim().max(64).optional(),
  barcodeValue: z.string().trim().max(128).optional(),
  name: z.string().trim().max(200).optional(),
  taxNumber: z.string().trim().max(100).optional(),
  email: z.string().trim().max(255).optional()
});

const masterDataImportSchema = z.object({
  entityType: z.enum(Object.values(IMPORT_ENTITY_TYPES)),
  mode: z.enum(Object.values(IMPORT_MODES)).default(IMPORT_MODES.VALIDATE_ONLY),
  rows: z.array(z.record(z.string(), z.unknown())).min(1).max(250)
});

module.exports = {
  MASTER_DATA_STATUSES,
  UOM_CATEGORIES,
  TAX_TYPES,
  PRODUCT_TYPES,
  TRACKING_TYPES,
  BARCODE_TYPES,
  PARTY_TYPES,
  ADDRESS_TYPES,
  DUPLICATE_ENTITY_TYPES,
  IMPORT_ENTITY_TYPES,
  IMPORT_MODES,
  createCurrencySchema,
  updateCurrencySchema,
  createTaxProfileSchema,
  updateTaxProfileSchema,
  createPaymentTermSchema,
  updatePaymentTermSchema,
  createUomSchema,
  updateUomSchema,
  createUomConversionSchema,
  createBrandSchema,
  createCategorySchema,
  updateCategorySchema,
  createContactSchema,
  createAddressSchema,
  createProductVariantInputSchema,
  createProductBarcodeInputSchema,
  createProductSchema,
  updateProductSchema,
  createCustomerSchema,
  updateCustomerSchema,
  createSupplierSchema,
  updateSupplierSchema,
  masterDataListQuerySchema,
  duplicateCheckSchema,
  masterDataImportSchema
};
