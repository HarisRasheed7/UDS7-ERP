'use strict';

const { ERROR_CODES, MASTER_DATA_STATUSES, toDecimal, formatMoney } = require('@platform/shared');
const { BusinessRuleError } = require('../../../utils/errors');

const MULTIPLIER_SCALE = 6;

/**
 * Normalizes a business identifier code for case-insensitive duplicate matching.
 * @param {string | null | undefined} value
 * @returns {string}
 */
function normalizeCode(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase();
}

/**
 * Normalizes human-readable names/emails for fuzzy duplicate detection.
 * Collapses repeated whitespace cleanly.
 * @param {string | null | undefined} value
 * @returns {string}
 */
function normalizeLookupText(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Formats 6-decimal numeric multipliers/rates without floating-point drift.
 * @param {string | number} value
 * @returns {string}
 */
function formatMultiplier(value) {
  return toDecimal(value).toFixed(MULTIPLIER_SCALE);
}

/**
 * Converts a quantity cleanly between UOMs using arbitrary-precision Decimal arithmetic.
 * @param {string | number} quantity
 * @param {string | number} conversionFactor
 * @param {number} [scale]
 * @returns {string}
 */
function convertUomQuantity(quantity, conversionFactor, scale = 4) {
  const factor = toDecimal(conversionFactor);
  if (factor.lte(0)) {
    throw new BusinessRuleError(
      'UOM conversion factor must be greater than zero.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }
  return toDecimal(quantity).times(factor).toFixed(scale);
}

/**
 * Guards hierarchical product categories against self-parenting or ancestor cycles.
 * @param {{ categoryId?: string | null, parentId?: string | null, categories: Array<{ id: string, parent_id: string | null }> }} input
 */
function assertNoCategoryCycle({ categoryId = null, parentId = null, categories = [] }) {
  if (!parentId) return;
  if (categoryId && categoryId === parentId) {
    throw new BusinessRuleError(
      'A category cannot be assigned as its own parent.',
      ERROR_CODES.BUSINESS_RULE_VIOLATION
    );
  }

  const parentMap = new Map(categories.map((c) => [c.id, c.parent_id || null]));
  const visited = new Set();
  let cursor = parentId;

  while (cursor) {
    if (categoryId && cursor === categoryId) {
      throw new BusinessRuleError(
        'Circular parent category hierarchy is not allowed.',
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    if (visited.has(cursor)) {
      throw new BusinessRuleError(
        'Detected pre-existing cycle in category hierarchy.',
        ERROR_CODES.BUSINESS_RULE_VIOLATION
      );
    }
    visited.add(cursor);
    cursor = parentMap.get(cursor) || null;
  }
}

/**
 * Transitions archive status timestamps and enforces valid lifecycle state changes.
 * @param {{ currentStatus: string, targetStatus: string }} params
 */
function assertLifecycleTransition({ currentStatus, targetStatus }) {
  if (
    targetStatus === MASTER_DATA_STATUSES.ARCHIVED &&
    currentStatus === MASTER_DATA_STATUSES.ARCHIVED
  ) {
    throw new BusinessRuleError('Record is already archived.', ERROR_CODES.INVALID_STATE);
  }
  if (
    targetStatus === MASTER_DATA_STATUSES.ACTIVE &&
    currentStatus === MASTER_DATA_STATUSES.ACTIVE
  ) {
    throw new BusinessRuleError('Record is already active.', ERROR_CODES.INVALID_STATE);
  }
}

function serializeCurrency(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    symbol: row.symbol,
    decimalPlaces: Number(row.decimal_places),
    exchangeRate: formatMultiplier(row.exchange_rate),
    isBase: Boolean(row.is_base),
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeTaxProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    taxType: row.tax_type,
    ratePercent: formatMultiplier(row.rate_percent),
    isInclusive: Boolean(row.is_inclusive),
    isDefault: Boolean(row.is_default),
    description: row.description || null,
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializePaymentTerm(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    dueDays: Number(row.due_days),
    discountDays:
      row.discount_days !== null && row.discount_days !== undefined
        ? Number(row.discount_days)
        : null,
    discountPercent:
      row.discount_percent !== null && row.discount_percent !== undefined
        ? formatMultiplier(row.discount_percent)
        : null,
    isDefault: Boolean(row.is_default),
    description: row.description || null,
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeUom(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    uomCategory: row.uom_category,
    isBase: Boolean(row.is_base),
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeUomConversion(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    fromUomId: row.from_uom_id,
    fromUomCode: row.from_uom_code || null,
    toUomId: row.to_uom_id,
    toUomCode: row.to_uom_code || null,
    conversionFactor: formatMultiplier(row.conversion_factor),
    status: row.status,
    updatedAt: row.updated_at
  };
}

function serializeBrand(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    description: row.description || null,
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeCategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    parentId: row.parent_id || null,
    code: row.code,
    name: row.name,
    description: row.description || null,
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeContact(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    firstName: row.first_name,
    lastName: row.last_name || null,
    fullName: row.full_name,
    jobTitle: row.job_title || null,
    email: row.email || null,
    phone: row.phone || null,
    mobile: row.mobile || null,
    status: row.status,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeAddress(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    addressType: row.address_type,
    label: row.label || null,
    line1: row.line1,
    line2: row.line2 || null,
    city: row.city,
    stateProvince: row.state_province || null,
    postalCode: row.postal_code || null,
    countryCode: row.country_code,
    status: row.status,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeVariant(row, { canViewCost = false } = {}) {
  if (!row) return null;
  const serialized = {
    id: row.id,
    organizationId: row.organization_id,
    productId: row.product_id,
    variantSku: row.variant_sku,
    name: row.name,
    attributeValues: row.attribute_values || {},
    sellingPriceOverride:
      row.selling_price_override !== null && row.selling_price_override !== undefined
        ? formatMoney(row.selling_price_override)
        : null,
    status: row.status,
    version: row.version,
    updatedAt: row.updated_at
  };
  if (canViewCost) {
    serialized.costOverride =
      row.cost_override !== null && row.cost_override !== undefined
        ? formatMoney(row.cost_override)
        : null;
  }
  return serialized;
}

function serializeBarcode(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    productId: row.product_id,
    variantId: row.variant_id || null,
    barcodeType: row.barcode_type,
    barcodeValue: row.barcode_value,
    isPrimary: Boolean(row.is_primary),
    createdAt: row.created_at
  };
}

/**
 * Serializes product master records while stripping cost and margin details
 * whenever the caller lacks explicit `products.cost.view` authorization.
 */
function serializeProduct(row, { canViewCost = false, variants = null, barcodes = null } = {}) {
  if (!row) return null;
  const sellingPrice = formatMoney(row.selling_price);
  const serialized = {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    sku: row.sku,
    name: row.name,
    description: row.description || null,
    productType: row.product_type,
    trackingType: row.tracking_type,
    categoryId: row.category_id || null,
    categoryName: row.category_name || null,
    brandId: row.brand_id || null,
    brandName: row.brand_name || null,
    defaultUomId: row.default_uom_id,
    defaultUomCode: row.default_uom_code || null,
    taxProfileId: row.tax_profile_id || null,
    taxProfileCode: row.tax_profile_code || null,
    currencyCode: row.currency_code,
    sellingPrice,
    costVisible: Boolean(canViewCost),
    attributes: row.attributes || {},
    pricingConfig: row.pricing_config || {},
    inventoryConfig: row.inventory_config || {},
    attachmentRefs: Array.isArray(row.attachment_refs) ? row.attachment_refs : [],
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };

  if (canViewCost) {
    const standardCost = formatMoney(row.standard_cost);
    serialized.standardCost = standardCost;
    serialized.unitMargin = toDecimal(sellingPrice).minus(toDecimal(standardCost)).toFixed(4);
  }

  if (Array.isArray(variants)) {
    serialized.variants = variants.map((v) => serializeVariant(v, { canViewCost }));
  }
  if (Array.isArray(barcodes)) {
    serialized.barcodes = barcodes.map(serializeBarcode);
  }

  return serialized;
}

function serializeCustomer(row, { contacts = null, addresses = null } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    customerCode: row.customer_code,
    name: row.name,
    customerType: row.customer_type,
    customerGroup: row.customer_group || null,
    email: row.email || null,
    phone: row.phone || null,
    taxNumber: row.tax_number || null,
    currencyCode: row.currency_code,
    paymentTermId: row.payment_term_id || null,
    paymentTermCode: row.payment_term_code || null,
    creditLimit: formatMoney(row.credit_limit),
    primaryContactId: row.primary_contact_id || null,
    billingAddressId: row.billing_address_id || null,
    shippingAddressId: row.shipping_address_id || null,
    attachmentRefs: Array.isArray(row.attachment_refs) ? row.attachment_refs : [],
    metadata: row.metadata || {},
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (Array.isArray(contacts)) out.contacts = contacts.map(serializeContact);
  if (Array.isArray(addresses)) out.addresses = addresses.map(serializeAddress);
  return out;
}

function serializeSupplier(row, { contacts = null, addresses = null } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    supplierCode: row.supplier_code,
    name: row.name,
    supplierType: row.supplier_type,
    supplierCategory: row.supplier_category || null,
    email: row.email || null,
    phone: row.phone || null,
    taxNumber: row.tax_number || null,
    currencyCode: row.currency_code,
    paymentTermId: row.payment_term_id || null,
    paymentTermCode: row.payment_term_code || null,
    leadTimeDays: Number(row.lead_time_days),
    rating: row.rating !== null && row.rating !== undefined ? Number(row.rating) : null,
    primaryContactId: row.primary_contact_id || null,
    billingAddressId: row.billing_address_id || null,
    shippingAddressId: row.shipping_address_id || null,
    attachmentRefs: Array.isArray(row.attachment_refs) ? row.attachment_refs : [],
    metadata: row.metadata || {},
    status: row.status,
    archivedAt: row.archived_at || null,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (Array.isArray(contacts)) out.contacts = contacts.map(serializeContact);
  if (Array.isArray(addresses)) out.addresses = addresses.map(serializeAddress);
  return out;
}

module.exports = {
  MULTIPLIER_SCALE,
  normalizeCode,
  normalizeLookupText,
  formatMultiplier,
  convertUomQuantity,
  assertNoCategoryCycle,
  assertLifecycleTransition,
  serializeCurrency,
  serializeTaxProfile,
  serializePaymentTerm,
  serializeUom,
  serializeUomConversion,
  serializeBrand,
  serializeCategory,
  serializeContact,
  serializeAddress,
  serializeVariant,
  serializeBarcode,
  serializeProduct,
  serializeCustomer,
  serializeSupplier
};
