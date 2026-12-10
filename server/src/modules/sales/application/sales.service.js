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
const repo = require('../infrastructure/repositories/sales.repository');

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

async function runWithSalesIdempotency(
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

async function emitSalesAuditAndOutbox(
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
    module: 'sales',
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

async function assertSalesPermission({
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

async function hasSalesPermission({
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

async function resolveSourceWarehouseAndLocation(
  client,
  orgId,
  { sourceWarehouseId = null, sourceLocationId = null }
) {
  let warehouse = null;
  let location = null;

  if (sourceWarehouseId) {
    warehouse = await repo.findWarehouseById(client, orgId, sourceWarehouseId);
    if (!warehouse) throw new NotFoundError('Source warehouse was not found.');
    if (warehouse.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Source warehouse "${warehouse.code}" is ${warehouse.status}.`);
    }
    location = await repo.findLocationById(client, orgId, warehouse.location_id);
  }

  if (sourceLocationId) {
    const explicitLoc = await repo.findLocationById(client, orgId, sourceLocationId);
    if (!explicitLoc) throw new NotFoundError('Source location was not found.');
    if (explicitLoc.status !== 'ACTIVE') {
      throw new BusinessRuleError(`Source location "${explicitLoc.code}" is ${explicitLoc.status}.`);
    }
    if (warehouse && warehouse.location_id !== explicitLoc.id) {
      throw new BusinessRuleError(
        `Source warehouse "${warehouse.code}" does not match source location "${explicitLoc.code}".`
      );
    }
    location = explicitLoc;
  }

  if (!location) {
    throw new BusinessRuleError('An active source location or warehouse must be specified.');
  }

  return { warehouse, location };
}

async function resolveAndPriceLines(
  client,
  orgId,
  lines,
  { hasPriceOverridePermission, hasDiscountApplyPermission }
) {
  const computedLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const product = await repo.findProductWithTaxById(client, orgId, raw.productId);
    if (!product) {
      throw new NotFoundError(`Product on line ${i + 1} was not found.`);
    }
    if (product.status !== 'ACTIVE') {
      throw new BusinessRuleError(
        `Product "${product.sku}" is ${product.status}; only ACTIVE products can be sold.`
      );
    }

    let variant = null;
    if (raw.variantId) {
      variant = await repo.findVariantById(client, orgId, raw.variantId, product.id);
      if (!variant) {
        throw new NotFoundError(`Variant on line ${i + 1} was not found for "${product.sku}".`);
      }
      if (variant.status !== 'ACTIVE') {
        throw new BusinessRuleError(`Product variant on line ${i + 1} is ${variant.status}.`);
      }
    }

    const uom = await repo.findUomById(client, orgId, raw.uomId || product.default_uom_id);
    if (!uom) {
      throw new NotFoundError(`Unit of measure on line ${i + 1} was not found.`);
    }

    const catalogListPrice =
      variant && variant.selling_price_override !== null
        ? variant.selling_price_override
        : product.selling_price;

    const defaultTaxPct = product.default_tax_rate_percent || '0.0000';
    const effectiveTaxPct =
      raw.taxRatePct !== undefined && raw.taxRatePct !== null ? raw.taxRatePct : defaultTaxPct;

    const pricing = domain.computeSalesLinePricing({
      quantity: raw.quantity,
      listUnitPrice: catalogListPrice,
      unitPrice: raw.unitPrice !== undefined ? raw.unitPrice : null,
      discountPct: raw.discountPct || '0',
      taxRatePct: effectiveTaxPct
    });

    computedLines.push({
      lineNumber: i + 1,
      productId: product.id,
      productType: product.product_type,
      variantId: variant?.id || null,
      uomId: uom.id,
      ...pricing,
      notes: raw.notes || null
    });
  }

  domain.assertPriceAndDiscountPermissions({
    computedLines,
    hasPriceOverridePermission,
    hasDiscountApplyPermission
  });

  const totals = domain.computeSalesDocumentTotals(computedLines);
  return { computedLines, totals };
}

// ---------------------------------------------------------------------------
// 1. Sales Quotations Lifecycle
// ---------------------------------------------------------------------------

async function createQuotation({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => ({
    src: await resolveSourceWarehouseAndLocation(c, orgId, {
      sourceWarehouseId: payload.sourceWarehouseId,
      sourceLocationId: payload.sourceLocationId
    }),
    customer: await repo.findCustomerById(c, orgId, payload.customerId)
  }));

  if (!meta.customer) throw new NotFoundError('Customer was not found.');
  if (meta.customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Customer "${meta.customer.name}" is ${meta.customer.status}.`);
  }

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_MANAGE,
    companyId: payload.companyId || meta.src.location.company_id,
    branchId: payload.branchId || meta.src.location.branch_id,
    locationId: meta.src.location.id
  });

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: payload.companyId || meta.src.location.company_id,
    branchId: payload.branchId || meta.src.location.branch_id,
    locationId: meta.src.location.id
  };
  const hasPriceOverridePermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_PRICE_OVERRIDE
  });
  const hasDiscountApplyPermission = await hasSalesPermission({
    ...scope,
    permissionCode: PERMISSIONS.SALES_DISCOUNT_APPLY
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { computedLines, totals } = await resolveAndPriceLines(client, orgId, payload.lines, {
      hasPriceOverridePermission,
      hasDiscountApplyPermission
    });

    const quotationNumber = await repo.allocateSequenceNumber(client, orgId, 'QUOTATION', 'QT');
    const created = await repo.insertQuotation(client, {
      organizationId: orgId,
      companyId: payload.companyId || meta.src.location.company_id || null,
      branchId: payload.branchId || meta.src.location.branch_id || null,
      customerId: meta.customer.id,
      sourceWarehouseId: meta.src.warehouse?.id || null,
      sourceLocationId: meta.src.location.id,
      quotationNumber,
      quoteDate: payload.quoteDate || new Date().toISOString().slice(0, 10),
      validUntil: payload.validUntil || null,
      paymentTermId: payload.paymentTermId || meta.customer.payment_term_id || null,
      currencyCode: payload.currencyCode || meta.customer.currency_code || 'USD',
      exchangeRate: payload.exchangeRate || 1,
      subtotalAmount: totals.subtotalAmount,
      discountAmount: totals.discountAmount,
      taxAmount: totals.taxAmount,
      totalAmount: totals.totalAmount,
      status: 'DRAFT',
      notes: payload.notes || null,
      createdBy: tenantContext.userId || null
    });

    for (const line of computedLines) {
      await repo.insertQuotationLine(client, {
        organizationId: orgId,
        quotationId: created.id,
        lineNumber: line.lineNumber,
        productId: line.productId,
        variantId: line.variantId,
        uomId: line.uomId,
        quantity: line.quantity,
        listUnitPrice: line.listUnitPrice,
        unitPrice: line.unitPrice,
        discountPct: line.discountPct,
        taxRatePct: line.taxRatePct,
        lineSubtotal: line.lineSubtotal,
        lineDiscountAmount: line.lineDiscountAmount,
        lineTaxAmount: line.lineTaxAmount,
        lineTotal: line.lineTotal,
        notes: line.notes
      });
    }

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'QUOTATION',
      documentId: created.id,
      documentNumber: quotationNumber,
      eventType: 'QUOTATION_CREATED',
      toStatus: 'DRAFT',
      actorUserId: tenantContext.userId || null,
      summary: `Created quotation ${quotationNumber} for ${meta.customer.name}`
    });

    const fresh = await repo.findQuotationById(client, orgId, created.id);
    const freshLines = await repo.listQuotationLines(client, orgId, created.id);
    const serialized = domain.serializeQuotation(fresh, freshLines);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: 'SALES_QUOTATION_CREATED',
      entityType: 'SALES_QUOTATION',
      entityId: created.id,
      summary: `Created sales quotation ${quotationNumber} totaling ${totals.totalAmount}`,
      newState: serialized,
      outboxEventType: 'sales.quotation.created',
      outboxPayload: { quotationId: created.id, quotationNumber },
      context
    });

    return serialized;
  });
}

async function listQuotations({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listQuotations(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((row) => domain.serializeQuotation(row, []))
    };
  });
}

async function getQuotationById({ pool, tenantContext, tenantCache = null, quotationId }) {
  const orgId = tenantContext.organizationId;
  const { q, lines, events } = await withTenantTransaction(pool, tenantContext, async (client) => {
    const row = await repo.findQuotationById(client, orgId, quotationId);
    if (!row) return { q: null, lines: [], events: [] };
    const qLines = await repo.listQuotationLines(client, orgId, quotationId);
    const qEvents = await repo.listDocumentEvents(client, orgId, 'QUOTATION', quotationId);
    return { q: row, lines: qLines, events: qEvents };
  });
  if (!q) throw new NotFoundError('Sales quotation was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_VIEW,
    companyId: q.company_id,
    branchId: q.branch_id,
    locationId: q.source_location_id
  });

  return {
    ...domain.serializeQuotation(q, lines),
    history: events.map(domain.serializeDocumentEvent)
  };
}

async function updateQuotationStatus({
  pool,
  tenantContext,
  tenantCache = null,
  quotationId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findQuotationById(c, orgId, quotationId)
  );
  if (!meta) throw new NotFoundError('Sales quotation was not found.');

  await assertSalesPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.SALES_QUOTATION_MANAGE,
    companyId: meta.company_id,
    branchId: meta.branch_id,
    locationId: meta.source_location_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const q = await repo.findQuotationById(client, orgId, quotationId, { forUpdate: true });
    assertOptionalVersionLock(q.version, payload.expectedVersion, 'sales quotation');
    domain.assertQuotationTransition(q.status, payload.status);

    await repo.updateQuotationStatus(client, {
      organizationId: orgId,
      quotationId: q.id,
      status: payload.status,
      notes: payload.notes,
      updatedBy: tenantContext.userId || null
    });

    await repo.insertDocumentEvent(client, {
      organizationId: orgId,
      documentType: 'QUOTATION',
      documentId: q.id,
      documentNumber: q.quotation_number,
      eventType: `QUOTATION_${payload.status}`,
      fromStatus: q.status,
      toStatus: payload.status,
      actorUserId: tenantContext.userId || null,
      summary: `Transitioned quotation ${q.quotation_number} from ${q.status} to ${payload.status}`
    });

    const fresh = await repo.findQuotationById(client, orgId, q.id);
    const freshLines = await repo.listQuotationLines(client, orgId, q.id);
    const serialized = domain.serializeQuotation(fresh, freshLines);

    await emitSalesAuditAndOutbox(client, tenantContext, {
      action: `SALES_QUOTATION_${payload.status}`,
      entityType: 'SALES_QUOTATION',
      entityId: q.id,
      summary: `Quotation ${q.quotation_number} moved to ${payload.status}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

module.exports = {
  isStockTrackedProductType,
  assertOptionalVersionLock,
  runWithSalesIdempotency,
  emitSalesAuditAndOutbox,
  assertSalesPermission,
  hasSalesPermission,
  resolveSourceWarehouseAndLocation,
  resolveAndPriceLines,
  createQuotation,
  listQuotations,
  getQuotationById,
  updateQuotationStatus
};
