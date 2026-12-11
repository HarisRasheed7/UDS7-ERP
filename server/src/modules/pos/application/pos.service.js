'use strict';

const crypto = require('crypto');
const {
  AUDIT_OUTCOMES,
  ERROR_CODES,
  PERMISSIONS
} = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { assertAuthorized, evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/pos.repository');

const NON_STOCK_PRODUCT_TYPES = new Set(['SERVICE', 'NON_STOCK_ITEM', 'DIGITAL']);

function isStockTrackedProductType(productType) {
  return !NON_STOCK_PRODUCT_TYPES.has(productType);
}

function assertOptionalVersionLock(currentVersion, expectedVersion, resourceName = 'record') {
  if (expectedVersion !== undefined && expectedVersion !== null) {
    if (Number(expectedVersion) !== Number(currentVersion)) {
      throw new ConflictError(
        `The ${resourceName} was modified by another request. Refresh and retry.`,
        ERROR_CODES.STALE_VERSION,
        [{ expectedVersion: Number(expectedVersion), currentVersion: Number(currentVersion) }]
      );
    }
  }
}

function stableStringify(value) {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeRequestHash(payload) {
  const sanitized = { ...(payload || {}) };
  delete sanitized.idempotencyKey;
  return crypto.createHash('sha256').update(stableStringify(sanitized)).digest('hex');
}

async function runWithPosIdempotency(
  client,
  orgId,
  operationScope,
  idempotencyKey,
  payload,
  executor
) {
  const cleanKey = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (!cleanKey) {
    return { replayed: false, ...(await executor(null, null)) };
  }

  const reqHash = computeRequestHash(payload);
  const existing = await repo.findIdempotencyRecord(client, orgId, operationScope, cleanKey);
  if (existing) {
    if (existing.request_hash !== reqHash) {
      throw new ConflictError(
        `Idempotency-Key "${cleanKey}" was already used with a different ${operationScope} payload.`,
        ERROR_CODES.IDEMPOTENCY_CONFLICT
      );
    }
    return {
      replayed: true,
      status: existing.response_status,
      body: { ...existing.response_body, idempotentReplay: true }
    };
  }

  const result = await executor(cleanKey, reqHash);
  await repo.insertIdempotencyRecord(client, {
    organizationId: orgId,
    operationScope,
    idempotencyKey: cleanKey,
    requestHash: reqHash,
    responseStatus: result.status || 201,
    responseBody: result.body
  });
  return { replayed: false, ...result };
}

async function emitPosAuditAndOutbox(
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
    module: 'pos',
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
      payload: {
        ...outboxPayload,
        correlationId: context.correlationId || null
      }
    });
  }
}

async function assertPosPermission({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null,
  warehouseId = null,
  locationId = null
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined,
      warehouseId: warehouseId || undefined,
      locationId: locationId || undefined
    },
    tenantCache
  });
}

async function hasPosPermission({
  pool,
  tenantContext,
  tenantCache = null,
  permissionCode,
  companyId = null,
  branchId = null,
  locationId = null
}) {
  const decision = await evaluateAuthorization({
    pool,
    tenantContext,
    permissionCode,
    scope: {
      companyId: companyId || tenantContext.companyId || undefined,
      branchId: branchId || tenantContext.branchId || undefined,
      locationId: locationId || undefined
    },
    tenantCache
  });
  return Boolean(decision?.allowed);
}

async function resolveRegisterLocationAndWarehouse(client, orgId, { locationId, warehouseId }) {
  const loc = await repo.findLocationById(client, orgId, locationId);
  if (!loc) throw new NotFoundError('Register location was not found.');
  if (loc.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Location "${loc.code}" is ${loc.status}.`);
  }

  let warehouse = null;
  if (warehouseId) {
    warehouse = await repo.findWarehouseById(client, orgId, warehouseId);
    if (!warehouse) throw new NotFoundError('Register warehouse was not found.');
    if (warehouse.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Warehouse "${warehouse.code}" is ${warehouse.status}.`);
    }
    if (warehouse.location_id !== loc.id) {
      throw new BusinessRuleError('Register warehouse must belong to the register location.');
    }
  }
  return { location: loc, warehouse };
}

async function resolveAndPricePosLines(
  client,
  orgId,
  lines,
  {
    taxExempt = false,
    taxExemptReason = null,
    hasPriceOverridePermission,
    hasDiscountPermission,
    hasTaxExemptPermission
  }
) {
  const computedLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const product = await repo.findProductWithTaxById(client, orgId, raw.productId);
    if (!product) throw new NotFoundError(`Product on line ${i + 1} was not found.`);
    if (product.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Product "${product.sku}" is ${product.status}.`);
    }

    let variant = null;
    if (raw.variantId) {
      variant = await repo.findVariantById(client, orgId, raw.variantId, product.id);
      if (!variant || variant.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Variant on line ${i + 1} is invalid or inactive.`);
      }
    }

    const uomId = raw.uomId || product.default_uom_id;
    const uom = await repo.findUomById(client, orgId, uomId);
    if (!uom) throw new NotFoundError(`Unit of measure on line ${i + 1} was not found.`);

    const catalogPrice =
      variant && variant.selling_price_override !== null
        ? variant.selling_price_override
        : product.selling_price;

    const defaultTaxPct = product.default_tax_rate_percent || '0.0000';
    const effectiveTaxPct =
      raw.taxRatePct !== undefined && raw.taxRatePct !== null ? raw.taxRatePct : defaultTaxPct;

    const pricing = domain.computePosLinePricing({
      quantity: raw.quantity,
      listUnitPrice: catalogPrice,
      unitPrice: raw.unitPrice !== undefined ? raw.unitPrice : null,
      discountPct: raw.discountPct || '0',
      taxRatePct: effectiveTaxPct,
      taxExempt: Boolean(taxExempt)
    });

    computedLines.push({
      lineNumber: i + 1,
      productId: product.id,
      productSku: product.sku,
      productName: product.name,
      productType: product.product_type,
      standardCost: product.standard_cost || '0.0000',
      variantId: variant?.id || null,
      uomId: uom.id,
      ...pricing,
      notes: raw.notes || null
    });
  }

  domain.assertPosPricingPermissions({
    computedLines,
    taxExempt: Boolean(taxExempt),
    taxExemptReason,
    hasPriceOverridePermission,
    hasDiscountPermission,
    hasTaxExemptPermission
  });

  const totals = domain.computePosTotals(computedLines);
  return { computedLines, totals };
}

// ---------------------------------------------------------------------------
// 1. POS Registers & Catalog/Barcode Lookup
// ---------------------------------------------------------------------------

async function createRegister({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const orgId = tenantContext.organizationId;
  const resolved = await withTenantTransaction(pool, tenantContext, (c) =>
    resolveRegisterLocationAndWarehouse(c, orgId, {
      locationId: payload.locationId,
      warehouseId: payload.warehouseId || null
    })
  );

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_REGISTER_MANAGE,
    companyId: payload.companyId || resolved.location.company_id,
    branchId: payload.branchId || resolved.location.branch_id,
    warehouseId: resolved.warehouse?.id || null,
    locationId: resolved.location.id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const reg = await repo.insertRegister(client, {
      organizationId: orgId,
      companyId: payload.companyId || resolved.location.company_id || null,
      branchId: payload.branchId || resolved.location.branch_id || null,
      locationId: resolved.location.id,
      warehouseId: resolved.warehouse?.id || null,
      registerCode: payload.registerCode,
      name: payload.name,
      currencyCode: payload.currencyCode || 'USD',
      defaultOpeningFloat: payload.defaultOpeningFloat || '0.0000',
      requireCustomer: Boolean(payload.requireCustomer),
      allowOfflineMode: payload.allowOfflineMode !== false,
      receiptHeader: payload.receiptHeader || null,
      receiptFooter: payload.receiptFooter || null,
      createdBy: tenantContext.userId || null
    });

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'REGISTER',
      entityId: reg.id,
      documentNumber: reg.register_code,
      eventType: 'REGISTER_CREATED',
      actorUserId: tenantContext.userId || null,
      summary: `Registered POS lane ${reg.register_code} (${reg.name})`
    });

    const fresh = await repo.findRegisterById(client, orgId, reg.id);
    const serialized = domain.serializeRegister(fresh);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_REGISTER_CREATED',
      entityType: 'POS_REGISTER',
      entityId: reg.id,
      summary: `Created POS register ${reg.register_code}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

async function listRegisters({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_REGISTER_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listRegisters(client, tenantContext.organizationId, query);
    return { ...res, items: res.items.map(domain.serializeRegister) };
  });
}

async function getRegisterById({ pool, tenantContext, tenantCache = null, registerId }) {
  const orgId = tenantContext.organizationId;
  const reg = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findRegisterById(c, orgId, registerId)
  );
  if (!reg) throw new NotFoundError('POS register was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_REGISTER_VIEW,
    companyId: reg.company_id,
    branchId: reg.branch_id,
    warehouseId: reg.warehouse_id,
    locationId: reg.location_id
  });

  return domain.serializeRegister(reg);
}

async function updateRegister({
  pool,
  tenantContext,
  tenantCache = null,
  registerId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findRegisterById(c, orgId, registerId)
  );
  if (!meta) throw new NotFoundError('POS register was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_REGISTER_MANAGE,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    warehouseId: meta.warehouse_id,
    locationId: meta.location_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const existing = await repo.findRegisterById(client, orgId, registerId, { forUpdate: true });
    assertOptionalVersionLock(existing.version, payload.expectedVersion, 'POS register');

    await repo.updateRegister(client, {
      organizationId: orgId,
      registerId: existing.id,
      patch: payload,
      updatedBy: tenantContext.userId || null
    });

    const fresh = await repo.findRegisterById(client, orgId, existing.id);
    const serialized = domain.serializeRegister(fresh);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_REGISTER_UPDATED',
      entityType: 'POS_REGISTER',
      entityId: existing.id,
      summary: `Updated POS register ${existing.register_code}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

async function lookupCatalog({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    let locationId = null;
    if (query.registerId) {
      const reg = await repo.findRegisterById(client, orgId, query.registerId);
      if (!reg) throw new NotFoundError('POS register was not found.');
      locationId = reg.location_id;
    }

    const items = await repo.lookupPosCatalogItems(client, orgId, {
      barcode: query.barcode || null,
      search: query.search || null,
      locationId,
      limit: query.limit || 30
    });

    return items.map((row) => ({
      productId: row.product_id,
      sku: row.sku,
      name: row.name,
      productType: row.product_type,
      uomId: row.uom_id,
      uomCode: row.uom_code,
      variantId: row.variant_id || null,
      variantSku: row.variant_sku || null,
      variantName: row.variant_name || null,
      barcodeValue: row.barcode_value || null,
      sellingPrice: row.selling_price,
      taxRatePct: row.tax_rate_pct,
      availableQty: row.available_qty !== null ? row.available_qty : null
    }));
  });
}

module.exports = {
  isStockTrackedProductType,
  assertOptionalVersionLock,
  runWithPosIdempotency,
  emitPosAuditAndOutbox,
  assertPosPermission,
  hasPosPermission,
  resolveAndPricePosLines,
  createRegister,
  listRegisters,
  getRegisterById,
  updateRegister,
  lookupCatalog
};
