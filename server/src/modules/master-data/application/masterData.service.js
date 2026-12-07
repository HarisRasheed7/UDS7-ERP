'use strict';

const {
  AUDIT_OUTCOMES,
  DUPLICATE_ENTITY_TYPES,
  ERROR_CODES,
  IMPORT_ENTITY_TYPES,
  IMPORT_MODES,
  MASTER_DATA_STATUSES,
  PERMISSIONS,
  PERMISSION_SCOPES,
  createCustomerSchema,
  createProductSchema,
  createSupplierSchema,
  createTaxProfileSchema,
  createUomSchema,
  toDecimal
} = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const {
  assertAuthorized,
  evaluateAuthorization,
  getEffectivePermissions
} = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { assertOptimisticLock, formatEtag } = require('../../../utils/concurrency');
const { parsePaginationQuery, parseSortQuery } = require('../../../utils/query');
const {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
  ValidationError
} = require('../../../utils/errors');
const { customizationService } = require('../../customization');
const { searchProjection, syncEntityInTx } = require('../../search');
const domain = require('../domain/validation');
const repo = require('../infrastructure/repositories/masterData.repository');

const ALLOWED_MASTER_SORT_FIELDS = Object.freeze({
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  name: 'name',
  code: 'code',
  sku: 'sku',
  status: 'status'
});

const PRODUCT_SORT_FIELDS = Object.freeze({
  createdAt: 'p.created_at',
  updatedAt: 'p.updated_at',
  name: 'p.name',
  sku: 'p.sku',
  status: 'p.status'
});

const CUSTOMER_SORT_FIELDS = Object.freeze({
  createdAt: 'c.created_at',
  updatedAt: 'c.updated_at',
  name: 'c.name',
  code: 'c.customer_code',
  status: 'c.status'
});

const SUPPLIER_SORT_FIELDS = Object.freeze({
  createdAt: 's.created_at',
  updatedAt: 's.updated_at',
  name: 's.name',
  code: 's.supplier_code',
  status: 's.status'
});

function buildPaginationMeta(pagination, totalItems) {
  return {
    page: pagination.page,
    pageSize: pagination.pageSize,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / pagination.pageSize))
  };
}

async function emitMasterEventAndAudit(
  client,
  tenantContext,
  {
    action,
    entityType,
    entityId,
    summary,
    previousState = null,
    newState = null,
    metadata = {},
    outboxEventType = null,
    outboxPayload = {},
    context = {}
  }
) {
  await recordAuditEvent(client, tenantContext, {
    action,
    entityType,
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'master-data',
    summary,
    previousState,
    newState,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: entityType,
      aggregateId: entityId,
      payload: outboxPayload
    });
  }
}

async function canViewProductCost({ pool, tenantContext, tenantCache = null }) {
  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.PRODUCTS_COST_VIEW,
    scope: {
      companyId: tenantContext.companyId || undefined,
      branchId: tenantContext.branchId || undefined
    },
    tenantCache
  });
  return Boolean(decision?.allowed);
}

async function assertPermissionScoped({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null
}) {
  return assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined
    },
    tenantCache
  });
}

async function resolveVisibleAbacFilter({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode
}) {
  const effective = await getEffectivePermissions({
    pool,
    tenantContext,
    tenantCache
  });
  const grants = effective.grantsByPermission?.[permissionCode] || [];
  const hasOrgScope = grants.some((g) => g.scopeType === PERMISSION_SCOPES.ORGANIZATION);
  const allowedCompanies = new Set(
    grants
      .filter((g) => g.scopeType === PERMISSION_SCOPES.COMPANY && g.scopeId)
      .map((g) => g.scopeId)
  );
  const allowedBranches = new Set(
    grants
      .filter((g) => g.scopeType === PERMISSION_SCOPES.BRANCH && g.scopeId)
      .map((g) => g.scopeId)
  );

  return function isRowVisible(row) {
    if (hasOrgScope) return true;
    if (!row.company_id && !row.branch_id) return true;
    if (row.branch_id && allowedBranches.has(row.branch_id)) return true;
    if (row.company_id && allowedCompanies.has(row.company_id)) return true;
    return false;
  };
}

// ---------------------------------------------------------------------------
// Reference Data Service Methods
// ---------------------------------------------------------------------------

async function listCurrencies({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listCurrencies(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      currencies: rows.map(domain.serializeCurrency),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createCurrency({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findCurrencyByCode(
      client,
      tenantContext.organizationId,
      input.code
    );
    if (existing) {
      throw new ConflictError(
        `Currency ${input.code} already exists in organization.`,
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    }
    if (input.isBase) {
      await repo.clearBaseCurrencyFlag(client, tenantContext.organizationId);
    }
    const created = await repo.insertCurrency(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeCurrency(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CURRENCY_CREATED',
      entityType: 'currency',
      entityId: created.id,
      summary: `Created currency ${created.code}`,
      newState: serialized,
      context
    });
    return { currency: serialized, etag: formatEtag(created.version) };
  });
}

async function updateCurrency({ pool, tenantContext, id, input, ifMatch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findCurrencyById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Currency not found.');
    assertOptimisticLock(ifMatch, existing.version);
    if (input.isBase) {
      await repo.clearBaseCurrencyFlag(client, tenantContext.organizationId);
    }
    const updated = await repo.updateCurrency(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const prevSer = domain.serializeCurrency(existing);
    const nextSer = domain.serializeCurrency(updated);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CURRENCY_UPDATED',
      entityType: 'currency',
      entityId: updated.id,
      summary: `Updated currency ${updated.code}`,
      previousState: prevSer,
      newState: nextSer,
      context
    });
    return { currency: nextSer, etag: formatEtag(updated.version) };
  });
}

async function listTaxProfiles({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listTaxProfiles(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      taxProfiles: rows.map(domain.serializeTaxProfile),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createTaxProfile({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.TAX_PROFILE,
      code: input.code
    });
    if (dups.length > 0) {
      throw new ConflictError(
        `Tax profile code ${input.code} already exists.`,
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }
    const created = await repo.insertTaxProfile(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeTaxProfile(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'TAX_PROFILE_CREATED',
      entityType: 'tax_profile',
      entityId: created.id,
      summary: `Created tax profile ${created.code}`,
      newState: serialized,
      context
    });
    return { taxProfile: serialized, etag: formatEtag(created.version) };
  });
}

async function updateTaxProfile({ pool, tenantContext, id, input, ifMatch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findTaxProfileById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Tax profile not found.');
    assertOptimisticLock(ifMatch, existing.version);
    const updated = await repo.updateTaxProfile(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const nextSer = domain.serializeTaxProfile(updated);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'TAX_PROFILE_UPDATED',
      entityType: 'tax_profile',
      entityId: updated.id,
      summary: `Updated tax profile ${updated.code}`,
      previousState: domain.serializeTaxProfile(existing),
      newState: nextSer,
      context
    });
    return { taxProfile: nextSer, etag: formatEtag(updated.version) };
  });
}

async function listPaymentTerms({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listPaymentTerms(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      paymentTerms: rows.map(domain.serializePaymentTerm),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createPaymentTerm({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertPaymentTerm(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializePaymentTerm(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PAYMENT_TERM_CREATED',
      entityType: 'payment_term',
      entityId: created.id,
      summary: `Created payment term ${created.code}`,
      newState: serialized,
      context
    });
    return { paymentTerm: serialized, etag: formatEtag(created.version) };
  });
}

async function updatePaymentTerm({ pool, tenantContext, id, input, ifMatch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findPaymentTermById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Payment term not found.');
    assertOptimisticLock(ifMatch, existing.version);
    const updated = await repo.updatePaymentTerm(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const nextSer = domain.serializePaymentTerm(updated);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PAYMENT_TERM_UPDATED',
      entityType: 'payment_term',
      entityId: updated.id,
      summary: `Updated payment term ${updated.code}`,
      previousState: domain.serializePaymentTerm(existing),
      newState: nextSer,
      context
    });
    return { paymentTerm: nextSer, etag: formatEtag(updated.version) };
  });
}

async function listUoms({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const [{ rows, total }, conversions] = await Promise.all([
      repo.listUoms(client, tenantContext.organizationId, {
        query,
        limit: pagination.limit,
        offset: pagination.offset,
        sort
      }),
      repo.listUomConversions(client, tenantContext.organizationId)
    ]);
    return {
      uoms: rows.map(domain.serializeUom),
      conversions: conversions.map(domain.serializeUomConversion),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createUom({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.UOM,
      code: input.code
    });
    if (dups.length > 0) {
      throw new ConflictError(
        `Unit of measure code ${input.code} already exists.`,
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }
    const created = await repo.insertUom(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeUom(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'UOM_CREATED',
      entityType: 'unit_of_measure',
      entityId: created.id,
      summary: `Created unit of measure ${created.code}`,
      newState: serialized,
      context
    });
    return { uom: serialized, etag: formatEtag(created.version) };
  });
}

async function createUomConversion({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const [fromUom, toUom] = await Promise.all([
      repo.findUomById(client, tenantContext.organizationId, input.fromUomId),
      repo.findUomById(client, tenantContext.organizationId, input.toUomId)
    ]);
    if (!fromUom || !toUom) {
      throw new NotFoundError('Both source and target UOM records must exist in the organization.');
    }
    const saved = await repo.upsertUomConversion(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const hydrated = {
      ...saved,
      from_uom_code: fromUom.code,
      to_uom_code: toUom.code
    };
    const serialized = domain.serializeUomConversion(hydrated);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'UOM_CONVERSION_SAVED',
      entityType: 'uom_conversion',
      entityId: saved.id,
      summary: `Set conversion 1 ${fromUom.code} = ${saved.conversion_factor} ${toUom.code}`,
      newState: serialized,
      context
    });
    return { conversion: serialized };
  });
}

async function convertQuantityBetweenUoms({ pool, tenantContext, fromUomId, toUomId, quantity }) {
  if (fromUomId === toUomId) {
    return toDecimal(quantity).toFixed(4);
  }
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const direct = await repo.findUomConversion(
      client,
      tenantContext.organizationId,
      fromUomId,
      toUomId
    );
    if (direct) {
      return domain.convertUomQuantity(quantity, direct.conversion_factor);
    }
    const inverse = await repo.findUomConversion(
      client,
      tenantContext.organizationId,
      toUomId,
      fromUomId
    );
    if (inverse) {
      const invFactor = toDecimal(1).dividedBy(toDecimal(inverse.conversion_factor));
      return toDecimal(quantity).times(invFactor).toFixed(4);
    }
    throw new NotFoundError('No UOM conversion rule configured between the specified units.');
  });
}

async function listBrands({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listBrands(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      brands: rows.map(domain.serializeBrand),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createBrand({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertBrand(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeBrand(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'BRAND_CREATED',
      entityType: 'brand',
      entityId: created.id,
      summary: `Created brand ${created.code}`,
      newState: serialized,
      context
    });
    return { brand: serialized, etag: formatEtag(created.version) };
  });
}

async function listCategories({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listCategories(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      categories: rows.map(domain.serializeCategory),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createCategory({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    if (input.parentId) {
      const parent = await repo.findCategoryById(
        client,
        tenantContext.organizationId,
        input.parentId
      );
      if (!parent) throw new NotFoundError('Parent product category not found.');
    }
    const created = await repo.insertCategory(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeCategory(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CATEGORY_CREATED',
      entityType: 'product_category',
      entityId: created.id,
      summary: `Created category ${created.code}`,
      newState: serialized,
      context
    });
    return { category: serialized, etag: formatEtag(created.version) };
  });
}

async function updateCategory({ pool, tenantContext, id, input, ifMatch, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findCategoryById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Product category not found.');
    assertOptimisticLock(ifMatch, existing.version);

    if (input.parentId !== undefined) {
      if (input.parentId) {
        const parent = await repo.findCategoryById(
          client,
          tenantContext.organizationId,
          input.parentId
        );
        if (!parent) throw new NotFoundError('Parent product category not found.');
      }
      const allCats = await repo.listAllCategoriesMinimal(client, tenantContext.organizationId);
      domain.assertNoCategoryCycle({
        categoryId: id,
        parentId: input.parentId,
        categories: allCats
      });
    }

    const updated = await repo.updateCategory(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const nextSer = domain.serializeCategory(updated);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CATEGORY_UPDATED',
      entityType: 'product_category',
      entityId: updated.id,
      summary: `Updated category ${updated.code}`,
      previousState: domain.serializeCategory(existing),
      newState: nextSer,
      context
    });
    return { category: nextSer, etag: formatEtag(updated.version) };
  });
}

// ---------------------------------------------------------------------------
// Contacts & Addresses Service Methods
// ---------------------------------------------------------------------------

async function listContacts({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listContacts(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      contacts: rows.map(domain.serializeContact),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createContact({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertContact(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeContact(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CONTACT_CREATED',
      entityType: 'master_contact',
      entityId: created.id,
      summary: `Created reusable contact ${created.full_name}`,
      newState: serialized,
      context
    });
    return { contact: serialized, etag: formatEtag(created.version) };
  });
}

async function listAddresses({ pool, tenantContext, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, ALLOWED_MASTER_SORT_FIELDS);
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listAddresses(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      addresses: rows.map(domain.serializeAddress),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function createAddress({ pool, tenantContext, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const created = await repo.insertAddress(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const serialized = domain.serializeAddress(created);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'ADDRESS_CREATED',
      entityType: 'master_address',
      entityId: created.id,
      summary: `Created reusable ${created.address_type} address`,
      newState: serialized,
      context
    });
    return { address: serialized, etag: formatEtag(created.version) };
  });
}

// ---------------------------------------------------------------------------
// Products, Variants & Barcodes Service Methods (With Cost Separation & ABAC)
// ---------------------------------------------------------------------------

async function listProducts({ pool, tenantContext, tenantCache = null, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, PRODUCT_SORT_FIELDS);
  const [costAllowed, isVisible] = await Promise.all([
    canViewProductCost({ pool, tenantContext, tenantCache }),
    resolveVisibleAbacFilter({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_CATALOG_VIEW
    })
  ]);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listProducts(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    const scopedRows = rows.filter(isVisible);
    return {
      products: scopedRows.map((r) => domain.serializeProduct(r, { canViewCost: costAllowed })),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function getProduct({ pool, tenantContext, tenantCache = null, id }) {
  const [costAllowed, permissionSet] = await Promise.all([
    canViewProductCost({ pool, tenantContext, tenantCache }),
    customizationService.resolveCallerPermissionSet({ pool, tenantContext, tenantCache })
  ]);

  const row = await withTenantTransaction(pool, tenantContext, async (client) => {
    const product = await repo.findProductById(client, tenantContext.organizationId, id);
    if (!product) throw new NotFoundError('Product not found.');
    const variants = await repo.listProductVariants(
      client,
      tenantContext.organizationId,
      product.id
    );
    const barcodes = await repo.listProductBarcodes(
      client,
      tenantContext.organizationId,
      product.id
    );
    const custom = await customizationService.getEntityCustomFieldsInTx(client, tenantContext, {
      entityType: 'PRODUCT',
      entityId: product.id,
      permissionSet,
      companyId: product.company_id,
      branchId: product.branch_id,
      entityContextFields: {
        sellingPrice: Number(product.selling_price || 0),
        ...(costAllowed ? { standardCost: Number(product.standard_cost || 0) } : {})
      }
    });
    return { product, variants, barcodes, custom };
  });

  if (row.product.company_id || row.product.branch_id) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_CATALOG_VIEW,
      companyId: row.product.company_id,
      branchId: row.product.branch_id
    });
  }

  return {
    product: {
      ...domain.serializeProduct(row.product, {
        canViewCost: costAllowed,
        variants: row.variants,
        barcodes: row.barcodes
      }),
      customFields: row.custom.values
    },
    etag: formatEtag(row.product.version)
  };
}

async function createProduct({ pool, tenantContext, tenantCache = null, input, context = {} }) {
  if (input.companyId || input.branchId) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_CATALOG_CREATE,
      companyId: input.companyId,
      branchId: input.branchId
    });
  }

  const hasVariantCosts = (input.variants || []).some(
    (v) => v.costOverride !== undefined && v.costOverride !== null
  );
  if (input.standardCost !== undefined || hasVariantCosts) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_COST_EDIT,
      companyId: input.companyId,
      branchId: input.branchId
    });
  }

  const [costAllowed, permissionSet] = await Promise.all([
    canViewProductCost({ pool, tenantContext, tenantCache }),
    customizationService.resolveCallerPermissionSet({ pool, tenantContext, tenantCache })
  ]);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyHierarchyScopeExists(
      client,
      tenantContext.organizationId,
      input.companyId,
      input.branchId
    );

    const uom = await repo.findUomById(client, tenantContext.organizationId, input.defaultUomId);
    if (!uom) throw new NotFoundError('Default unit of measure not found in organization.');

    if (input.categoryId) {
      const cat = await repo.findCategoryById(
        client,
        tenantContext.organizationId,
        input.categoryId
      );
      if (!cat) throw new NotFoundError('Referenced product category not found.');
    }
    if (input.brandId) {
      const brand = await repo.findBrandById(client, tenantContext.organizationId, input.brandId);
      if (!brand) throw new NotFoundError('Referenced brand not found.');
    }
    if (input.taxProfileId) {
      const tax = await repo.findTaxProfileById(
        client,
        tenantContext.organizationId,
        input.taxProfileId
      );
      if (!tax) throw new NotFoundError('Referenced tax profile not found.');
    }

    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.PRODUCT,
      sku: input.sku,
      barcodeValue: input.barcodes?.[0]?.barcodeValue
    });
    if (dups.length > 0) {
      throw new ConflictError(
        'Duplicate product SKU or barcode detected.',
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }

    const created = await repo.insertProduct(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );

    const variants = [];
    for (const variantInput of input.variants || []) {
      variants.push(
        await repo.insertProductVariant(
          client,
          tenantContext.organizationId,
          created.id,
          tenantContext.userId,
          variantInput
        )
      );
    }

    const barcodes = [];
    for (const barcodeInput of input.barcodes || []) {
      barcodes.push(
        await repo.insertProductBarcode(
          client,
          tenantContext.organizationId,
          created.id,
          tenantContext.userId,
          barcodeInput
        )
      );
    }

    const hydrated = await repo.findProductById(client, tenantContext.organizationId, created.id);
    const customResult = await customizationService.persistRecordCustomFieldsInTx(
      client,
      tenantContext,
      {
        entityType: 'PRODUCT',
        entityId: created.id,
        submittedValues: input.customFields,
        entityStatus: hydrated.status,
        validateRequired: true,
        permissionSet,
        companyId: input.companyId,
        branchId: input.branchId,
        context
      }
    );
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: created.id,
      summary: `Created product ${created.sku} (${created.name})`,
      newState: domain.serializeProduct(hydrated, { canViewCost: true, variants, barcodes }),
      outboxEventType: 'ProductCreated',
      outboxPayload: { productId: created.id, sku: created.sku, name: created.name },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildProductProjection(hydrated)
    );

    return {
      product: {
        ...domain.serializeProduct(hydrated, { canViewCost: costAllowed, variants, barcodes }),
        customFields: customResult.values
      },
      etag: formatEtag(hydrated.version)
    };
  });
}

const CATALOG_CORE_UPDATE_FIELDS = new Set([
  'companyId',
  'branchId',
  'name',
  'description',
  'productType',
  'trackingType',
  'categoryId',
  'brandId',
  'defaultUomId',
  'taxProfileId',
  'currencyCode',
  'attributes',
  'inventoryConfig',
  'attachmentRefs',
  'status'
]);

async function updateProduct({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  input,
  ifMatch,
  context = {}
}) {
  const inputKeys = Object.keys(input || {});
  const touchesCost = input.standardCost !== undefined;
  const touchesPrice = input.sellingPrice !== undefined || input.pricingConfig !== undefined;
  const touchesCatalogCore = inputKeys.some((k) => CATALOG_CORE_UPDATE_FIELDS.has(k));

  if (touchesCatalogCore || (!touchesCost && !touchesPrice)) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_CATALOG_EDIT
    });
  }

  if (touchesCost) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_COST_EDIT
    });
  }

  if (touchesPrice) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_PRICE_MANAGE
    });
  }

  const [costAllowed, permissionSet] = await Promise.all([
    canViewProductCost({ pool, tenantContext, tenantCache }),
    customizationService.resolveCallerPermissionSet({ pool, tenantContext, tenantCache })
  ]);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findProductById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Product not found.');

    if (existing.company_id || existing.branch_id) {
      const scopePerm =
        touchesCatalogCore || (!touchesCost && !touchesPrice)
          ? PERMISSIONS.PRODUCTS_CATALOG_EDIT
          : touchesCost
            ? PERMISSIONS.PRODUCTS_COST_EDIT
            : PERMISSIONS.PRODUCTS_PRICE_MANAGE;
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: scopePerm,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }

    assertOptimisticLock(ifMatch, existing.version);

    if (input.companyId !== undefined || input.branchId !== undefined) {
      await repo.verifyHierarchyScopeExists(
        client,
        tenantContext.organizationId,
        input.companyId ?? existing.company_id,
        input.branchId ?? existing.branch_id
      );
    }

    const updated = await repo.updateProduct(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const hydrated = await repo.findProductById(client, tenantContext.organizationId, updated.id);
    const customResult = await customizationService.persistRecordCustomFieldsInTx(
      client,
      tenantContext,
      {
        entityType: 'PRODUCT',
        entityId: updated.id,
        submittedValues: input.customFields,
        entityStatus: hydrated.status,
        validateRequired: input.customFields !== undefined,
        permissionSet,
        companyId: hydrated.company_id,
        branchId: hydrated.branch_id,
        context
      }
    );
    const prevSer = domain.serializeProduct(existing, { canViewCost: true });
    const auditNextSer = domain.serializeProduct(hydrated, { canViewCost: true });

    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: updated.id,
      summary: `Updated product ${hydrated.sku}`,
      previousState: prevSer,
      newState: auditNextSer,
      outboxEventType: input.sellingPrice !== undefined ? 'PriceChanged' : 'ProductUpdated',
      outboxPayload: { productId: updated.id, sku: hydrated.sku, version: hydrated.version },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildProductProjection(hydrated)
    );

    return {
      product: {
        ...domain.serializeProduct(hydrated, { canViewCost: costAllowed }),
        customFields: customResult.values
      },
      etag: formatEtag(hydrated.version)
    };
  });
}

async function setProductArchiveState({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  targetStatus,
  ifMatch,
  context = {}
}) {
  const costAllowed = await canViewProductCost({ pool, tenantContext, tenantCache });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findProductById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Product not found.');
    if (existing.company_id || existing.branch_id) {
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.PRODUCTS_CATALOG_ARCHIVE,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }
    assertOptimisticLock(ifMatch, existing.version);
    domain.assertLifecycleTransition({ currentStatus: existing.status, targetStatus });

    const updated = await repo.updateProduct(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      { status: targetStatus }
    );
    const hydrated = await repo.findProductById(client, tenantContext.organizationId, updated.id);
    await emitMasterEventAndAudit(client, tenantContext, {
      action:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'PRODUCT_ARCHIVED' : 'PRODUCT_RESTORED',
      entityType: 'product',
      entityId: hydrated.id,
      summary: `${targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'Archived' : 'Restored'} product ${hydrated.sku}`,
      previousState: { status: existing.status },
      newState: { status: hydrated.status },
      outboxEventType:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'ProductArchived' : 'ProductRestored',
      outboxPayload: { productId: hydrated.id, status: hydrated.status },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildProductProjection(hydrated)
    );
    return {
      product: domain.serializeProduct(hydrated, { canViewCost: costAllowed }),
      etag: formatEtag(hydrated.version)
    };
  });
}

async function addProductVariant({
  pool,
  tenantContext,
  tenantCache = null,
  productId,
  input,
  context = {}
}) {
  if (input.costOverride !== undefined && input.costOverride !== null) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_COST_EDIT
    });
  }
  if (input.sellingPriceOverride !== undefined && input.sellingPriceOverride !== null) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_PRICE_MANAGE
    });
  }
  const costAllowed = await canViewProductCost({ pool, tenantContext, tenantCache });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const product = await repo.findProductById(client, tenantContext.organizationId, productId);
    if (!product) throw new NotFoundError('Product not found.');
    const variant = await repo.insertProductVariant(
      client,
      tenantContext.organizationId,
      productId,
      tenantContext.userId,
      input
    );
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PRODUCT_VARIANT_ADDED',
      entityType: 'product_variant',
      entityId: variant.id,
      summary: `Added variant ${variant.variant_sku} to product ${product.sku}`,
      newState: domain.serializeVariant(variant, { canViewCost: true }),
      context
    });
    return { variant: domain.serializeVariant(variant, { canViewCost: costAllowed }) };
  });
}

async function addProductBarcode({ pool, tenantContext, productId, input, context = {} }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const product = await repo.findProductById(client, tenantContext.organizationId, productId);
    if (!product) throw new NotFoundError('Product not found.');
    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.PRODUCT,
      barcodeValue: input.barcodeValue
    });
    if (dups.length > 0) {
      throw new ConflictError(
        `Barcode ${input.barcodeValue} is already assigned to another product.`,
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }
    const barcode = await repo.insertProductBarcode(
      client,
      tenantContext.organizationId,
      productId,
      tenantContext.userId,
      input
    );
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'PRODUCT_BARCODE_ADDED',
      entityType: 'product_barcode',
      entityId: barcode.id,
      summary: `Attached ${barcode.barcode_type} barcode to ${product.sku}`,
      newState: domain.serializeBarcode(barcode),
      context
    });
    return { barcode: domain.serializeBarcode(barcode) };
  });
}

// ---------------------------------------------------------------------------
// Customer & Supplier Service Methods (With Reusable Contacts/Addresses & ABAC)
// ---------------------------------------------------------------------------

async function resolvePartyInlineContactsAndAddresses(client, organizationId, userId, input) {
  let primaryContactId = input.primaryContactId || null;
  let billingAddressId = input.billingAddressId || null;
  let shippingAddressId = input.shippingAddressId || null;

  if (!primaryContactId && input.primaryContact) {
    const c = await repo.insertContact(client, organizationId, userId, input.primaryContact);
    primaryContactId = c.id;
  }
  if (!billingAddressId && input.billingAddress) {
    const b = await repo.insertAddress(client, organizationId, userId, input.billingAddress);
    billingAddressId = b.id;
  }
  if (!shippingAddressId && input.shippingAddress) {
    const s = await repo.insertAddress(client, organizationId, userId, input.shippingAddress);
    shippingAddressId = s.id;
  }

  return { primaryContactId, billingAddressId, shippingAddressId };
}

async function attachPartyLinks(
  client,
  organizationId,
  partyType,
  partyId,
  { primaryContactId, billingAddressId, shippingAddressId }
) {
  if (primaryContactId) {
    await repo.linkPartyContact(client, organizationId, partyType, partyId, primaryContactId, {
      isPrimary: true
    });
  }
  if (billingAddressId) {
    await repo.linkPartyAddress(client, organizationId, partyType, partyId, billingAddressId, {
      isDefaultBilling: true,
      isDefaultShipping: billingAddressId === shippingAddressId
    });
  }
  if (shippingAddressId && shippingAddressId !== billingAddressId) {
    await repo.linkPartyAddress(client, organizationId, partyType, partyId, shippingAddressId, {
      isDefaultBilling: false,
      isDefaultShipping: true
    });
  }
}

async function listCustomers({ pool, tenantContext, tenantCache = null, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, CUSTOMER_SORT_FIELDS);
  const isVisible = await resolveVisibleAbacFilter({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.CUSTOMERS_PROFILE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listCustomers(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      customers: rows.filter(isVisible).map((r) => domain.serializeCustomer(r)),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function getCustomer({ pool, tenantContext, tenantCache = null, id }) {
  const permissionSet = await customizationService.resolveCallerPermissionSet({
    pool,
    tenantContext,
    tenantCache
  });
  const details = await withTenantTransaction(pool, tenantContext, async (client) => {
    const customer = await repo.findCustomerById(client, tenantContext.organizationId, id);
    if (!customer) throw new NotFoundError('Customer not found.');
    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'CUSTOMER',
      customer.id
    );
    const custom = await customizationService.getEntityCustomFieldsInTx(client, tenantContext, {
      entityType: 'CUSTOMER',
      entityId: customer.id,
      permissionSet,
      companyId: customer.company_id,
      branchId: customer.branch_id,
      entityContextFields: { creditLimit: Number(customer.credit_limit || 0) }
    });
    return { customer, ...links, custom };
  });

  if (details.customer.company_id || details.customer.branch_id) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
      companyId: details.customer.company_id,
      branchId: details.customer.branch_id
    });
  }

  return {
    customer: {
      ...domain.serializeCustomer(details.customer, {
        contacts: details.contacts,
        addresses: details.addresses
      }),
      customFields: details.custom.values
    },
    etag: formatEtag(details.customer.version)
  };
}

async function createCustomer({ pool, tenantContext, tenantCache = null, input, context = {} }) {
  if (input.companyId || input.branchId) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.CUSTOMERS_PROFILE_CREATE,
      companyId: input.companyId,
      branchId: input.branchId
    });
  }
  const permissionSet = await customizationService.resolveCallerPermissionSet({
    pool,
    tenantContext,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyHierarchyScopeExists(
      client,
      tenantContext.organizationId,
      input.companyId,
      input.branchId
    );
    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.CUSTOMER,
      code: input.customerCode,
      taxNumber: input.taxNumber
    });
    if (dups.length > 0) {
      throw new ConflictError(
        'Duplicate customer code or tax registration number detected.',
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }

    const resolvedRefs = await resolvePartyInlineContactsAndAddresses(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const created = await repo.insertCustomer(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      { ...input, ...resolvedRefs }
    );
    await attachPartyLinks(
      client,
      tenantContext.organizationId,
      'CUSTOMER',
      created.id,
      resolvedRefs
    );

    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'CUSTOMER',
      created.id
    );
    const customResult = await customizationService.persistRecordCustomFieldsInTx(
      client,
      tenantContext,
      {
        entityType: 'CUSTOMER',
        entityId: created.id,
        submittedValues: input.customFields,
        entityStatus: created.status,
        validateRequired: true,
        permissionSet,
        companyId: input.companyId,
        branchId: input.branchId,
        context
      }
    );
    const serialized = domain.serializeCustomer(created, links);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CUSTOMER_CREATED',
      entityType: 'customer',
      entityId: created.id,
      summary: `Created customer ${created.customer_code} (${created.name})`,
      newState: serialized,
      outboxEventType: 'CustomerCreated',
      outboxPayload: { customerId: created.id, customerCode: created.customer_code },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildCustomerProjection(created)
    );
    return {
      customer: { ...serialized, customFields: customResult.values },
      etag: formatEtag(created.version)
    };
  });
}

async function updateCustomer({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  input,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findCustomerById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Customer not found.');
    if (existing.company_id || existing.branch_id) {
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.CUSTOMERS_PROFILE_EDIT,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }
    assertOptimisticLock(ifMatch, existing.version);

    const updated = await repo.updateCustomer(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'CUSTOMER',
      updated.id
    );
    const nextSer = domain.serializeCustomer(updated, links);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'CUSTOMER_UPDATED',
      entityType: 'customer',
      entityId: updated.id,
      summary: `Updated customer ${updated.customer_code}`,
      previousState: domain.serializeCustomer(existing),
      newState: nextSer,
      outboxEventType: 'CustomerUpdated',
      outboxPayload: { customerId: updated.id, customerCode: updated.customer_code },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildCustomerProjection(updated)
    );
    return { customer: nextSer, etag: formatEtag(updated.version) };
  });
}

async function setCustomerArchiveState({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  targetStatus,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findCustomerById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Customer not found.');
    if (existing.company_id || existing.branch_id) {
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }
    assertOptimisticLock(ifMatch, existing.version);
    domain.assertLifecycleTransition({ currentStatus: existing.status, targetStatus });

    const updated = await repo.updateCustomer(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      { status: targetStatus }
    );
    await emitMasterEventAndAudit(client, tenantContext, {
      action:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'CUSTOMER_ARCHIVED' : 'CUSTOMER_RESTORED',
      entityType: 'customer',
      entityId: updated.id,
      summary: `${targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'Archived' : 'Restored'} customer ${updated.customer_code}`,
      previousState: { status: existing.status },
      newState: { status: updated.status },
      outboxEventType:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'CustomerArchived' : 'CustomerRestored',
      outboxPayload: { customerId: updated.id, status: updated.status },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildCustomerProjection(updated)
    );
    return { customer: domain.serializeCustomer(updated), etag: formatEtag(updated.version) };
  });
}

async function listSuppliers({ pool, tenantContext, tenantCache = null, query = {} }) {
  const pagination = parsePaginationQuery(query);
  const sort = parseSortQuery(query.sort, SUPPLIER_SORT_FIELDS);
  const isVisible = await resolveVisibleAbacFilter({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { rows, total } = await repo.listSuppliers(client, tenantContext.organizationId, {
      query,
      limit: pagination.limit,
      offset: pagination.offset,
      sort
    });
    return {
      suppliers: rows.filter(isVisible).map((r) => domain.serializeSupplier(r)),
      pagination: buildPaginationMeta(pagination, total)
    };
  });
}

async function getSupplier({ pool, tenantContext, tenantCache = null, id }) {
  const permissionSet = await customizationService.resolveCallerPermissionSet({
    pool,
    tenantContext,
    tenantCache
  });
  const details = await withTenantTransaction(pool, tenantContext, async (client) => {
    const supplier = await repo.findSupplierById(client, tenantContext.organizationId, id);
    if (!supplier) throw new NotFoundError('Supplier not found.');
    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'SUPPLIER',
      supplier.id
    );
    const custom = await customizationService.getEntityCustomFieldsInTx(client, tenantContext, {
      entityType: 'SUPPLIER',
      entityId: supplier.id,
      permissionSet,
      companyId: supplier.company_id,
      branchId: supplier.branch_id,
      entityContextFields: { leadTimeDays: Number(supplier.lead_time_days || 0) }
    });
    return { supplier, ...links, custom };
  });

  if (details.supplier.company_id || details.supplier.branch_id) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
      companyId: details.supplier.company_id,
      branchId: details.supplier.branch_id
    });
  }

  return {
    supplier: {
      ...domain.serializeSupplier(details.supplier, {
        contacts: details.contacts,
        addresses: details.addresses
      }),
      customFields: details.custom.values
    },
    etag: formatEtag(details.supplier.version)
  };
}

async function createSupplier({ pool, tenantContext, tenantCache = null, input, context = {} }) {
  if (input.companyId || input.branchId) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
      companyId: input.companyId,
      branchId: input.branchId
    });
  }
  const permissionSet = await customizationService.resolveCallerPermissionSet({
    pool,
    tenantContext,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    await repo.verifyHierarchyScopeExists(
      client,
      tenantContext.organizationId,
      input.companyId,
      input.branchId
    );
    const dups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
      entityType: DUPLICATE_ENTITY_TYPES.SUPPLIER,
      code: input.supplierCode,
      taxNumber: input.taxNumber
    });
    if (dups.length > 0) {
      throw new ConflictError(
        'Duplicate supplier code or tax registration number detected.',
        ERROR_CODES.DUPLICATE_RESOURCE,
        dups
      );
    }

    const resolvedRefs = await resolvePartyInlineContactsAndAddresses(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      input
    );
    const created = await repo.insertSupplier(
      client,
      tenantContext.organizationId,
      tenantContext.userId,
      { ...input, ...resolvedRefs }
    );
    await attachPartyLinks(
      client,
      tenantContext.organizationId,
      'SUPPLIER',
      created.id,
      resolvedRefs
    );

    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'SUPPLIER',
      created.id
    );
    const customResult = await customizationService.persistRecordCustomFieldsInTx(
      client,
      tenantContext,
      {
        entityType: 'SUPPLIER',
        entityId: created.id,
        submittedValues: input.customFields,
        entityStatus: created.status,
        validateRequired: true,
        permissionSet,
        companyId: input.companyId,
        branchId: input.branchId,
        context
      }
    );
    const serialized = domain.serializeSupplier(created, links);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'SUPPLIER_CREATED',
      entityType: 'supplier',
      entityId: created.id,
      summary: `Created supplier ${created.supplier_code} (${created.name})`,
      newState: serialized,
      outboxEventType: 'SupplierCreated',
      outboxPayload: { supplierId: created.id, supplierCode: created.supplier_code },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildSupplierProjection(created)
    );
    return {
      supplier: { ...serialized, customFields: customResult.values },
      etag: formatEtag(created.version)
    };
  });
}

async function updateSupplier({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  input,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findSupplierById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Supplier not found.');
    if (existing.company_id || existing.branch_id) {
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }
    assertOptimisticLock(ifMatch, existing.version);

    const updated = await repo.updateSupplier(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      input
    );
    const links = await repo.listPartyDetails(
      client,
      tenantContext.organizationId,
      'SUPPLIER',
      updated.id
    );
    const nextSer = domain.serializeSupplier(updated, links);
    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'SUPPLIER_UPDATED',
      entityType: 'supplier',
      entityId: updated.id,
      summary: `Updated supplier ${updated.supplier_code}`,
      previousState: domain.serializeSupplier(existing),
      newState: nextSer,
      outboxEventType: 'SupplierUpdated',
      outboxPayload: { supplierId: updated.id, supplierCode: updated.supplier_code },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildSupplierProjection(updated)
    );
    return { supplier: nextSer, etag: formatEtag(updated.version) };
  });
}

async function setSupplierArchiveState({
  pool,
  tenantContext,
  tenantCache = null,
  id,
  targetStatus,
  ifMatch,
  context = {}
}) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findSupplierById(client, tenantContext.organizationId, id);
    if (!existing) throw new NotFoundError('Supplier not found.');
    if (existing.company_id || existing.branch_id) {
      await assertPermissionScoped({
        pool,
        tenantContext,
        tenantCache,
        permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_ARCHIVE,
        companyId: existing.company_id,
        branchId: existing.branch_id
      });
    }
    assertOptimisticLock(ifMatch, existing.version);
    domain.assertLifecycleTransition({ currentStatus: existing.status, targetStatus });

    const updated = await repo.updateSupplier(
      client,
      tenantContext.organizationId,
      id,
      tenantContext.userId,
      { status: targetStatus }
    );
    await emitMasterEventAndAudit(client, tenantContext, {
      action:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'SUPPLIER_ARCHIVED' : 'SUPPLIER_RESTORED',
      entityType: 'supplier',
      entityId: updated.id,
      summary: `${targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'Archived' : 'Restored'} supplier ${updated.supplier_code}`,
      previousState: { status: existing.status },
      newState: { status: updated.status },
      outboxEventType:
        targetStatus === MASTER_DATA_STATUSES.ARCHIVED ? 'SupplierArchived' : 'SupplierRestored',
      outboxPayload: { supplierId: updated.id, status: updated.status },
      context
    });
    await syncEntityInTx(
      client,
      tenantContext.organizationId,
      searchProjection.buildSupplierProjection(updated)
    );
    return { supplier: domain.serializeSupplier(updated), etag: formatEtag(updated.version) };
  });
}

// ---------------------------------------------------------------------------
// Duplicate Detection & Atomic Import Validation Service Methods
// ---------------------------------------------------------------------------

async function checkDuplicates({ pool, tenantContext, input }) {
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const matches = await repo.findDuplicateCandidates(client, tenantContext.organizationId, input);
    return {
      hasDuplicates: matches.length > 0,
      matches
    };
  });
}

const IMPORT_CONFIG_MAP = Object.freeze({
  [IMPORT_ENTITY_TYPES.PRODUCTS]: {
    permission: PERMISSIONS.PRODUCTS_CATALOG_IMPORT,
    schema: createProductSchema,
    duplicateType: DUPLICATE_ENTITY_TYPES.PRODUCT,
    codeField: 'sku'
  },
  [IMPORT_ENTITY_TYPES.CUSTOMERS]: {
    permission: PERMISSIONS.CUSTOMERS_PROFILE_IMPORT,
    schema: createCustomerSchema,
    duplicateType: DUPLICATE_ENTITY_TYPES.CUSTOMER,
    codeField: 'customerCode'
  },
  [IMPORT_ENTITY_TYPES.SUPPLIERS]: {
    permission: PERMISSIONS.SUPPLIERS_PROFILE_IMPORT,
    schema: createSupplierSchema,
    duplicateType: DUPLICATE_ENTITY_TYPES.SUPPLIER,
    codeField: 'supplierCode'
  },
  [IMPORT_ENTITY_TYPES.TAX_PROFILES]: {
    permission: PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
    schema: createTaxProfileSchema,
    duplicateType: DUPLICATE_ENTITY_TYPES.TAX_PROFILE,
    codeField: 'code'
  },
  [IMPORT_ENTITY_TYPES.UOMS]: {
    permission: PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
    schema: createUomSchema,
    duplicateType: DUPLICATE_ENTITY_TYPES.UOM,
    codeField: 'code'
  }
});

async function processImportBatch({
  pool,
  tenantContext,
  tenantCache = null,
  input,
  context = {}
}) {
  const cfg = IMPORT_CONFIG_MAP[input.entityType];
  if (!cfg) {
    throw new ValidationError('Unsupported import entityType.');
  }

  await assertPermissionScoped({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: cfg.permission
  });

  if (
    input.entityType === IMPORT_ENTITY_TYPES.PRODUCTS &&
    input.rows.some((r) => r && r.standardCost !== undefined)
  ) {
    await assertPermissionScoped({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.PRODUCTS_COST_EDIT
    });
  }

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const seenBatchCodes = new Set();
    const rowResults = [];
    const parsedPayloads = [];

    for (let i = 0; i < input.rows.length; i++) {
      const parsed = cfg.schema.safeParse(input.rows[i]);
      if (!parsed.success) {
        rowResults.push({
          rowIndex: i + 1,
          valid: false,
          errors: parsed.error.issues.map((issue) => ({
            field: issue.path.join('.'),
            message: issue.message
          })),
          duplicateMatches: []
        });
        continue;
      }

      const data = parsed.data;
      const codeVal = domain.normalizeCode(data[cfg.codeField]);
      const batchDup = seenBatchCodes.has(codeVal);
      seenBatchCodes.add(codeVal);

      const dbDups = await repo.findDuplicateCandidates(client, tenantContext.organizationId, {
        entityType: cfg.duplicateType,
        code: data[cfg.codeField],
        sku: data.sku,
        taxNumber: data.taxNumber
      });

      const errors = batchDup
        ? [
            {
              field: cfg.codeField,
              message: `Duplicate identifier ${codeVal} within import batch.`
            }
          ]
        : [];
      const valid = !batchDup && dbDups.length === 0;

      rowResults.push({
        rowIndex: i + 1,
        identifier: codeVal,
        valid,
        errors,
        duplicateMatches: dbDups
      });

      if (valid) {
        parsedPayloads.push(data);
      }
    }

    const invalidRows = rowResults.filter((r) => !r.valid);
    const summary = {
      entityType: input.entityType,
      mode: input.mode,
      totalRows: input.rows.length,
      validCount: parsedPayloads.length,
      invalidCount: invalidRows.length,
      committedCount: 0,
      results: rowResults
    };

    if (input.mode === IMPORT_MODES.VALIDATE_ONLY) {
      return summary;
    }

    if (invalidRows.length > 0) {
      throw new BusinessRuleError(
        `Import aborted: ${invalidRows.length} row(s) failed validation or duplicate checks.`,
        ERROR_CODES.BUSINESS_RULE_VIOLATION,
        invalidRows
      );
    }

    const createdIds = [];
    for (const payload of parsedPayloads) {
      if (input.entityType === IMPORT_ENTITY_TYPES.PRODUCTS) {
        const uom = await repo.findUomById(
          client,
          tenantContext.organizationId,
          payload.defaultUomId
        );
        if (!uom) {
          throw new NotFoundError(`Import aborted: UOM ${payload.defaultUomId} not found.`);
        }
        const row = await repo.insertProduct(
          client,
          tenantContext.organizationId,
          tenantContext.userId,
          payload
        );
        await syncEntityInTx(
          client,
          tenantContext.organizationId,
          searchProjection.buildProductProjection(row)
        );
        createdIds.push(row.id);
      } else if (input.entityType === IMPORT_ENTITY_TYPES.CUSTOMERS) {
        const row = await repo.insertCustomer(
          client,
          tenantContext.organizationId,
          tenantContext.userId,
          payload
        );
        await syncEntityInTx(
          client,
          tenantContext.organizationId,
          searchProjection.buildCustomerProjection(row)
        );
        createdIds.push(row.id);
      } else if (input.entityType === IMPORT_ENTITY_TYPES.SUPPLIERS) {
        const row = await repo.insertSupplier(
          client,
          tenantContext.organizationId,
          tenantContext.userId,
          payload
        );
        await syncEntityInTx(
          client,
          tenantContext.organizationId,
          searchProjection.buildSupplierProjection(row)
        );
        createdIds.push(row.id);
      } else if (input.entityType === IMPORT_ENTITY_TYPES.TAX_PROFILES) {
        const row = await repo.insertTaxProfile(
          client,
          tenantContext.organizationId,
          tenantContext.userId,
          payload
        );
        createdIds.push(row.id);
      } else if (input.entityType === IMPORT_ENTITY_TYPES.UOMS) {
        const row = await repo.insertUom(
          client,
          tenantContext.organizationId,
          tenantContext.userId,
          payload
        );
        createdIds.push(row.id);
      }
    }

    await emitMasterEventAndAudit(client, tenantContext, {
      action: 'MASTER_DATA_IMPORTED',
      entityType: input.entityType.toLowerCase(),
      entityId: createdIds[0] || null,
      summary: `Committed bulk import of ${createdIds.length} ${input.entityType} record(s)`,
      metadata: { entityType: input.entityType, committedCount: createdIds.length, createdIds },
      outboxEventType: 'MasterDataImported',
      outboxPayload: { entityType: input.entityType, committedCount: createdIds.length },
      context
    });

    summary.committedCount = createdIds.length;
    summary.createdIds = createdIds;
    return summary;
  });
}

module.exports = {
  listCurrencies,
  createCurrency,
  updateCurrency,
  listTaxProfiles,
  createTaxProfile,
  updateTaxProfile,
  listPaymentTerms,
  createPaymentTerm,
  updatePaymentTerm,
  listUoms,
  createUom,
  createUomConversion,
  convertQuantityBetweenUoms,
  listBrands,
  createBrand,
  listCategories,
  createCategory,
  updateCategory,
  listContacts,
  createContact,
  listAddresses,
  createAddress,
  listProducts,
  getProduct,
  createProduct,
  updateProduct,
  setProductArchiveState,
  addProductVariant,
  addProductBarcode,
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  setCustomerArchiveState,
  listSuppliers,
  getSupplier,
  createSupplier,
  updateSupplier,
  setSupplierArchiveState,
  checkDuplicates,
  processImportBatch
};
