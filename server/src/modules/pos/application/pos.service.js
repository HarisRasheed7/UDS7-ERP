'use strict';

const crypto = require('crypto');
const {
  AUDIT_OUTCOMES,
  ERROR_CODES,
  PERMISSIONS,
  toDecimal,
  formatMoney
} = require('@platform/shared');
const { withTenantTransaction, executeWithDeadlockRetry } = require('../../../database');
const { assertAuthorized, evaluateAuthorization } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const { inventoryService } = require('../../inventory');
const { warehouseService } = require('../../warehouse');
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

// ---------------------------------------------------------------------------
// 2. Cashier Shift Sessions, Cash Movements & Drawer Reconciliation
// ---------------------------------------------------------------------------

async function openSession({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const orgId = tenantContext.organizationId;
  const regMeta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findRegisterById(c, orgId, payload.registerId)
  );
  if (!regMeta) throw new NotFoundError('POS register was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_OPEN,
    companyId: regMeta.company_id,
    branchId: regMeta.branch_id,
    warehouseId: regMeta.warehouse_id,
    locationId: regMeta.location_id
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const reg = await repo.findRegisterById(client, orgId, payload.registerId, { forUpdate: true });
    if (reg.status !== 'ACTIVE') {
      throw new BusinessRuleError(`POS register "${reg.register_code}" is ${reg.status}.`);
    }

    const existingOpen = await repo.findOpenSessionForRegister(client, orgId, reg.id);
    if (existingOpen) {
      throw new ConflictError(
        `Register "${reg.register_code}" already has active open shift ${existingOpen.session_number}.`
      );
    }

    const sessionNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_SESSION', 'SHF');
    const openingFloat =
      payload.openingFloat !== undefined && payload.openingFloat !== null
        ? payload.openingFloat
        : reg.default_opening_float;

    const session = await repo.insertSession(client, {
      organizationId: orgId,
      companyId: reg.company_id,
      branchId: reg.branch_id,
      registerId: reg.id,
      sessionNumber,
      cashierUserId: tenantContext.userId,
      openingFloat,
      openNotes: payload.openNotes || null
    });

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'SESSION',
      entityId: session.id,
      documentNumber: sessionNumber,
      eventType: 'SESSION_OPENED',
      actorUserId: tenantContext.userId || null,
      summary: `Opened shift ${sessionNumber} on register ${reg.register_code} with float ${openingFloat}`
    });

    const fresh = await repo.findSessionById(client, orgId, session.id);
    const serialized = domain.serializeSession(fresh, []);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_SESSION_OPENED',
      entityType: 'POS_SESSION',
      entityId: session.id,
      summary: `Opened POS shift ${sessionNumber}`,
      newState: serialized,
      outboxEventType: 'pos.session.opened',
      outboxPayload: { sessionId: session.id, registerId: reg.id, sessionNumber },
      context
    });

    return serialized;
  });
}

async function listSessions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listSessions(client, tenantContext.organizationId, query);
    return { ...res, items: res.items.map((r) => domain.serializeSession(r, [])) };
  });
}

async function getSessionById({ pool, tenantContext, tenantCache = null, sessionId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const session = await repo.findSessionById(client, orgId, sessionId);
    if (!session) return null;
    const reg = await repo.findRegisterById(client, orgId, session.register_id);
    const movements = await repo.listCashMovementsBySession(client, orgId, session.id);
    const events = await repo.listAuditEvents(client, orgId, 'SESSION', session.id);
    return { session, reg, movements, events };
  });
  if (!data) throw new NotFoundError('POS shift session was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_VIEW,
    companyId: data.session.company_id,
    branchId: data.session.branch_id,
    warehouseId: data.reg?.warehouse_id || null,
    locationId: data.reg?.location_id || null
  });

  return {
    ...domain.serializeSession(data.session, data.movements),
    history: data.events.map(domain.serializeAuditEvent)
  };
}

async function addCashMovement({
  pool,
  tenantContext,
  tenantCache = null,
  sessionId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
    const s = await repo.findSessionById(c, orgId, sessionId);
    if (!s) return null;
    const r = await repo.findRegisterById(c, orgId, s.register_id);
    return { s, r };
  });
  if (!meta) throw new NotFoundError('POS shift session was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_CASH_MOVEMENT_MANAGE,
    companyId: meta.s.company_id,
    branchId: meta.s.branch_id,
    warehouseId: meta.r?.warehouse_id || null,
    locationId: meta.r?.location_id || null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const session = await repo.findSessionById(client, orgId, sessionId, { forUpdate: true });
    if (session.status !== 'OPEN') {
      throw new BusinessRuleError(
        `Cash movements require an OPEN session (currently ${session.status}).`
      );
    }

    const cashDelta = domain.computeCashMovementDelta({
      movementType: payload.movementType,
      amount: payload.amount
    });
    const projectedExpected = toDecimal(session.expected_cash_amount).plus(toDecimal(cashDelta));
    if (projectedExpected.lt(0)) {
      throw new BusinessRuleError(
        `Insufficient expected cash drawer balance (${session.expected_cash_amount}) for ${payload.movementType} of ${payload.amount}.`
      );
    }

    const movement = await repo.insertCashMovement(client, {
      organizationId: orgId,
      sessionId: session.id,
      registerId: session.register_id,
      movementType: payload.movementType,
      amount: payload.amount,
      reason: payload.reason,
      performedBy: tenantContext.userId || null
    });

    await repo.updateSessionBalancesAndTotals(client, {
      organizationId: orgId,
      sessionId: session.id,
      expectedCashDelta: cashDelta
    });

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'SESSION',
      entityId: session.id,
      documentNumber: session.session_number,
      eventType: `CASH_${payload.movementType}`,
      actorUserId: tenantContext.userId || null,
      summary: `${payload.movementType} ${payload.amount}: ${payload.reason}`
    });

    const freshSession = await repo.findSessionById(client, orgId, session.id);
    const movements = await repo.listCashMovementsBySession(client, orgId, session.id);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_CASH_MOVEMENT_RECORDED',
      entityType: 'POS_SESSION',
      entityId: session.id,
      summary: `Recorded drawer ${payload.movementType} (${payload.amount}) on ${session.session_number}`,
      newState: domain.serializeCashMovement(movement),
      context
    });

    return domain.serializeSession(freshSession, movements);
  });
}

async function closeSession({
  pool,
  tenantContext,
  tenantCache = null,
  sessionId,
  payload,
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
    const s = await repo.findSessionById(c, orgId, sessionId);
    if (!s) return null;
    const r = await repo.findRegisterById(c, orgId, s.register_id);
    return { s, r };
  });
  if (!meta) throw new NotFoundError('POS shift session was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_CLOSE,
    companyId: meta.s.company_id,
    branchId: meta.s.branch_id,
    warehouseId: meta.r?.warehouse_id || null,
    locationId: meta.r?.location_id || null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const session = await repo.findSessionById(client, orgId, sessionId, { forUpdate: true });
    assertOptionalVersionLock(session.version, payload.expectedVersion, 'POS session');
    if (session.status !== 'OPEN') {
      throw new BusinessRuleError(
        `Only OPEN POS sessions can be closed (currently ${session.status}).`
      );
    }

    const variance = domain.computeShiftCloseVariance({
      expectedCashAmount: session.expected_cash_amount,
      countedCashAmount: payload.countedCashAmount
    });

    await repo.closeSession(client, {
      organizationId: orgId,
      sessionId: session.id,
      countedCashAmount: variance.countedCashAmount,
      cashVarianceAmount: variance.cashVarianceAmount,
      closeNotes: payload.closeNotes || null,
      closedBy: tenantContext.userId || null
    });

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'SESSION',
      entityId: session.id,
      documentNumber: session.session_number,
      eventType: 'SESSION_CLOSED',
      actorUserId: tenantContext.userId || null,
      summary: `Closed shift ${session.session_number}; expected ${variance.expectedCashAmount}, counted ${variance.countedCashAmount}, variance ${variance.cashVarianceAmount}`
    });

    const fresh = await repo.findSessionById(client, orgId, session.id);
    const movements = await repo.listCashMovementsBySession(client, orgId, session.id);
    const serialized = domain.serializeSession(fresh, movements);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_SESSION_CLOSED',
      entityType: 'POS_SESSION',
      entityId: session.id,
      summary: `Closed POS shift ${session.session_number} (variance ${variance.cashVarianceAmount})`,
      newState: serialized,
      outboxEventType: 'pos.session.closed',
      outboxPayload: { sessionId: session.id, variance: variance.cashVarianceAmount },
      context
    });

    return serialized;
  });
}

async function reconcileSession({
  pool,
  tenantContext,
  tenantCache = null,
  sessionId,
  payload = {},
  context = {}
}) {
  const orgId = tenantContext.organizationId;
  const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
    const s = await repo.findSessionById(c, orgId, sessionId);
    if (!s) return null;
    const r = await repo.findRegisterById(c, orgId, s.register_id);
    return { s, r };
  });
  if (!meta) throw new NotFoundError('POS shift session was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_RECONCILE,
    companyId: meta.s.company_id,
    branchId: meta.s.branch_id,
    warehouseId: meta.r?.warehouse_id || null,
    locationId: meta.r?.location_id || null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const session = await repo.findSessionById(client, orgId, sessionId, { forUpdate: true });
    assertOptionalVersionLock(session.version, payload.expectedVersion, 'POS session');
    if (session.status !== 'CLOSED') {
      throw new BusinessRuleError(
        `Only CLOSED POS sessions can be reconciled (currently ${session.status}).`
      );
    }

    domain.assertMakerCheckerSoD({
      actionLabel: 'reconcile',
      actorUserId: tenantContext.userId,
      creatorUserId: session.closed_by || session.cashier_user_id
    });

    await repo.reconcileSession(client, {
      organizationId: orgId,
      sessionId: session.id,
      reconciliationNotes: payload.reconciliationNotes || 'Shift drawer reconciled cleanly',
      reconciledBy: tenantContext.userId || null
    });

    const fresh = await repo.findSessionById(client, orgId, session.id);
    const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_HANDOFF', 'PHF');
    const reg = await repo.findRegisterById(client, orgId, session.register_id);
    const handoff = await repo.insertFinancialHandoff(client, {
      organizationId: orgId,
      companyId: session.company_id,
      branchId: session.branch_id,
      handoffNumber,
      handoffType: 'POS_SHIFT_SETTLEMENT',
      posSessionId: session.id,
      currencyCode: reg?.currency_code || 'USD',
      netAmount: session.counted_cash_amount || '0.0000',
      taxAmount: '0.0000',
      grossAmount: session.counted_cash_amount || '0.0000',
      payload: domain.buildFinancialHandoffPayload({
        handoffType: 'POS_SHIFT_SETTLEMENT',
        session: fresh
      })
    });

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'SESSION',
      entityId: session.id,
      documentNumber: session.session_number,
      eventType: 'SESSION_RECONCILED',
      actorUserId: tenantContext.userId || null,
      summary: `Reconciled shift ${session.session_number} (handoff ${handoffNumber})`
    });

    const movements = await repo.listCashMovementsBySession(client, orgId, session.id);
    const serialized = {
      ...domain.serializeSession(fresh, movements),
      settlementHandoff: domain.serializeFinancialHandoff(handoff)
    };

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_SESSION_RECONCILED',
      entityType: 'POS_SESSION',
      entityId: session.id,
      summary: `Reconciled POS shift ${session.session_number}`,
      newState: serialized,
      outboxEventType: 'pos.session.reconciled',
      outboxPayload: { sessionId: session.id, handoffId: handoff.id },
      context
    });

    return serialized;
  });
}

// ---------------------------------------------------------------------------
// 3. Suspended Carts (Hold / Recall / Abandon)
// ---------------------------------------------------------------------------

async function suspendCart({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  const orgId = tenantContext.organizationId;
  const regMeta = await withTenantTransaction(pool, tenantContext, (c) =>
    repo.findRegisterById(c, orgId, payload.registerId)
  );
  if (!regMeta) throw new NotFoundError('POS register was not found.');

  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: regMeta.company_id,
    branchId: regMeta.branch_id,
    locationId: regMeta.location_id
  };
  await assertPosPermission({
    ...scope,
    warehouseId: regMeta.warehouse_id,
    permissionCode: PERMISSIONS.POS_SALE_CREATE
  });

  const hasPriceOverridePermission = await hasPosPermission({
    ...scope,
    permissionCode: PERMISSIONS.POS_SALE_PRICE_OVERRIDE
  });
  const hasDiscountPermission = await hasPosPermission({
    ...scope,
    permissionCode: PERMISSIONS.POS_SALE_DISCOUNT
  });
  const hasTaxExemptPermission = await hasPosPermission({
    ...scope,
    permissionCode: PERMISSIONS.POS_SALE_TAX_EXEMPT
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const { computedLines } = await resolveAndPricePosLines(client, orgId, payload.lines, {
      taxExempt: Boolean(payload.taxExempt),
      taxExemptReason: payload.taxExemptReason || null,
      hasPriceOverridePermission,
      hasDiscountPermission,
      hasTaxExemptPermission
    });

    const cartNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_CART', 'CRT');
    const cart = await repo.insertCart(client, {
      organizationId: orgId,
      registerId: regMeta.id,
      sessionId: payload.sessionId || null,
      customerId: payload.customerId || null,
      cartNumber,
      taxExempt: Boolean(payload.taxExempt),
      taxExemptReason: payload.taxExemptReason || null,
      notes: payload.notes || null,
      createdBy: tenantContext.userId || null
    });

    for (const line of computedLines) {
      await repo.insertCartLine(client, {
        organizationId: orgId,
        cartId: cart.id,
        lineNumber: line.lineNumber,
        productId: line.productId,
        variantId: line.variantId,
        uomId: line.uomId,
        quantity: line.quantity,
        listUnitPrice: line.listUnitPrice,
        unitPrice: line.unitPrice,
        priceOverridden: line.priceOverridden,
        discountPct: line.discountPct,
        taxRatePct: line.taxRatePct,
        notes: line.notes
      });
    }

    await repo.insertAuditEvent(client, {
      organizationId: orgId,
      entityType: 'CART',
      entityId: cart.id,
      documentNumber: cartNumber,
      eventType: 'CART_SUSPENDED',
      actorUserId: tenantContext.userId || null,
      summary: `Suspended POS cart ${cartNumber} with ${computedLines.length} line(s)`
    });

    const fresh = await repo.findCartById(client, orgId, cart.id);
    const lines = await repo.listCartLines(client, orgId, cart.id);
    const serialized = domain.serializeCart(fresh, lines);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_CART_SUSPENDED',
      entityType: 'POS_CART',
      entityId: cart.id,
      summary: `Held POS bill ${cartNumber}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

async function listCarts({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listCarts(client, tenantContext.organizationId, query);
    return { ...res, items: res.items.map((row) => domain.serializeCart(row, [])) };
  });
}

async function getCartById({ pool, tenantContext, tenantCache = null, cartId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const cart = await repo.findCartById(client, orgId, cartId);
    if (!cart) return null;
    const reg = await repo.findRegisterById(client, orgId, cart.register_id);
    const lines = await repo.listCartLines(client, orgId, cart.id);
    return { cart, reg, lines };
  });
  if (!data) throw new NotFoundError('Suspended POS cart was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW,
    companyId: data.reg?.company_id || null,
    branchId: data.reg?.branch_id || null,
    warehouseId: data.reg?.warehouse_id || null,
    locationId: data.reg?.location_id || null
  });

  return domain.serializeCart(data.cart, data.lines);
}

async function abandonCart({ pool, tenantContext, tenantCache = null, cartId, context = {} }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (c) => {
    const cart = await repo.findCartById(c, orgId, cartId);
    if (!cart) return null;
    const reg = await repo.findRegisterById(c, orgId, cart.register_id);
    return { cart, reg };
  });
  if (!data) throw new NotFoundError('Suspended POS cart was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_CREATE,
    companyId: data.reg?.company_id || null,
    branchId: data.reg?.branch_id || null,
    warehouseId: data.reg?.warehouse_id || null,
    locationId: data.reg?.location_id || null
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const cart = await repo.findCartById(client, orgId, cartId, { forUpdate: true });
    if (cart.status !== 'SUSPENDED') {
      throw new BusinessRuleError(
        `Only SUSPENDED carts can be abandoned (currently ${cart.status}).`
      );
    }
    await repo.updateCartStatus(client, {
      organizationId: orgId,
      cartId: cart.id,
      status: 'ABANDONED'
    });

    const fresh = await repo.findCartById(client, orgId, cart.id);
    const lines = await repo.listCartLines(client, orgId, cart.id);
    const serialized = domain.serializeCart(fresh, lines);

    await emitPosAuditAndOutbox(client, tenantContext, {
      action: 'POS_CART_ABANDONED',
      entityType: 'POS_CART',
      entityId: cart.id,
      summary: `Abandoned suspended cart ${cart.cart_number}`,
      newState: serialized,
      context
    });

    return serialized;
  });
}

// ---------------------------------------------------------------------------
// 4. Authoritative Idempotent POS Checkout
// ---------------------------------------------------------------------------

async function checkoutTransactionInTx(
  client,
  {
    pool,
    tenantContext,
    tenantCache = null,
    payload,
    idempotencyKey = null,
    permissions,
    context = {}
  }
) {
  const orgId = tenantContext.organizationId;
  const effectiveKey = payload.idempotencyKey || idempotencyKey || null;

  return runWithPosIdempotency(
    client,
    orgId,
    'POS_CHECKOUT',
    effectiveKey,
    payload,
    async (key) => {
      if (payload.offlineLocalId) {
        const existingOffline = await repo.findTransactionByOfflineLocalId(
          client,
          orgId,
          payload.offlineLocalId
        );
        if (existingOffline) {
          const lines = await repo.listTransactionLines(client, orgId, existingOffline.id);
          const payments = await repo.listPaymentsByTransaction(client, orgId, existingOffline.id);
          return {
            status: 200,
            body: {
              ...domain.serializeTransaction(existingOffline, lines, payments, null),
              idempotentReplay: true
            }
          };
        }
      }

      const session = await repo.findSessionById(client, orgId, payload.sessionId, {
        forUpdate: true
      });
      if (!session) throw new NotFoundError('POS shift session was not found.');
      if (session.status !== 'OPEN') {
        throw new BusinessRuleError(
          `Shift session "${session.session_number}" is ${session.status}; an OPEN shift is required for checkout.`
        );
      }

      const register = await repo.findRegisterById(client, orgId, session.register_id);
      if (!register || register.status !== 'ACTIVE') {
        throw new BusinessRuleError('Register for this session is inactive or unavailable.');
      }
      if (payload.registerId && payload.registerId !== register.id) {
        throw new BusinessRuleError('Checkout registerId does not match session register.');
      }
      if (register.require_customer && !payload.customerId) {
        throw new BusinessRuleError(`Register "${register.register_code}" requires a customer.`);
      }

      const { computedLines, totals } = await resolveAndPricePosLines(
        client,
        orgId,
        payload.lines,
        {
          taxExempt: Boolean(payload.taxExempt),
          taxExemptReason: payload.taxExemptReason || null,
          hasPriceOverridePermission: permissions.hasPriceOverridePermission,
          hasDiscountPermission: permissions.hasDiscountPermission,
          hasTaxExemptPermission: permissions.hasTaxExemptPermission
        }
      );

      const paymentPlan = domain.allocateSplitPayments({
        totalDueAmount: totals.totalAmount,
        payments: payload.payments
      });

      let customer = null;
      if (payload.customerId || toDecimal(paymentPlan.onAccountAmount).gt(0)) {
        if (payload.customerId) {
          customer = await repo.findCustomerById(client, orgId, payload.customerId, {
            forUpdate: toDecimal(paymentPlan.onAccountAmount).gt(0)
          });
          if (!customer) throw new NotFoundError('Customer was not found.');
        }
        const openExposure = customer
          ? await repo.computeCustomerOpenExposure(client, orgId, customer.id)
          : '0.0000';
        domain.assertCustomerOnAccountEligibility({
          customer,
          onAccountAmount: paymentPlan.onAccountAmount,
          openOrderExposureAmount: openExposure
        });
      }

      const txNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_TX', 'POS');
      const tx = await repo.insertTransaction(client, {
        organizationId: orgId,
        companyId: register.company_id,
        branchId: register.branch_id,
        registerId: register.id,
        sessionId: session.id,
        customerId: customer?.id || null,
        sourceCartId: payload.sourceCartId || null,
        transactionNumber: txNumber,
        transactionType: 'SALE',
        status: 'COMPLETED',
        taxExempt: Boolean(payload.taxExempt),
        taxExemptReason: payload.taxExemptReason || null,
        subtotalAmount: totals.subtotalAmount,
        discountAmount: totals.discountAmount,
        taxAmount: totals.taxAmount,
        totalAmount: totals.totalAmount,
        paidAmount: paymentPlan.paidAmount,
        changeDueAmount: paymentPlan.changeDueAmount,
        currencyCode: register.currency_code,
        inventoryTxId: null,
        offlineLocalId: payload.offlineLocalId || null,
        idempotencyKey: key,
        receiptPayload: {},
        cashierUserId: tenantContext.userId || null
      });

      for (const line of computedLines) {
        await repo.insertTransactionLine(client, {
          organizationId: orgId,
          transactionId: tx.id,
          lineNumber: line.lineNumber,
          productId: line.productId,
          variantId: line.variantId,
          uomId: line.uomId,
          quantity: line.quantity,
          listUnitPrice: line.listUnitPrice,
          unitPrice: line.unitPrice,
          priceOverridden: line.priceOverridden,
          discountPct: line.discountPct,
          taxRatePct: line.taxRatePct,
          lineSubtotal: line.lineSubtotal,
          lineDiscountAmount: line.lineDiscountAmount,
          lineTaxAmount: line.lineTaxAmount,
          lineTotal: line.lineTotal
        });
      }

      for (const tender of paymentPlan.payments) {
        await repo.insertPayment(client, {
          organizationId: orgId,
          transactionId: tx.id,
          sessionId: session.id,
          paymentMethod: tender.paymentMethod,
          amount: tender.amount,
          tenderedAmount: tender.tenderedAmount,
          changeAmount: tender.changeAmount,
          externalReference: tender.externalReference,
          tokenLast4: tender.tokenLast4,
          status: 'CAPTURED'
        });
      }

      const stockIssueLines = computedLines
        .filter((l) => isStockTrackedProductType(l.productType))
        .map((l) => ({
          productId: l.productId,
          variantId: l.variantId || undefined,
          uomId: l.uomId,
          quantity: l.quantity
        }));

      let inventoryTxId = null;
      if (stockIssueLines.length > 0) {
        if (register.warehouse_id) {
          const whRes = await warehouseService.pickAndIssueFromWarehouseInTx(client, {
            pool,
            tenantContext,
            tenantCache,
            warehouseId: register.warehouse_id,
            permissionCode: PERMISSIONS.POS_SALE_CREATE,
            payload: {
              referenceType: 'POS_TRANSACTION',
              referenceId: tx.id,
              referenceCode: txNumber,
              reasonCode: 'POS_SALE',
              notes: `POS checkout ${txNumber} on register ${register.register_code}`,
              lines: stockIssueLines
            },
            context
          });
          inventoryTxId = whRes.transaction?.id || null;
        } else {
          const invRes = await inventoryService.postIssueInTx(client, tenantContext, {
            payload: {
              sourceLocationId: register.location_id,
              referenceType: 'POS_TRANSACTION',
              referenceId: tx.id,
              referenceCode: txNumber,
              reasonCode: 'POS_SALE',
              notes: `POS checkout ${txNumber} on register ${register.register_code}`,
              lines: stockIssueLines
            },
            context
          });
          inventoryTxId = invRes.body?.id || invRes.transactionId || null;
        }
      }

      const freshTxLines = await repo.listTransactionLines(client, orgId, tx.id);
      const freshPayments = await repo.listPaymentsByTransaction(client, orgId, tx.id);
      const txWithInv = { ...tx, inventory_tx_id: inventoryTxId };
      const receiptPayload = domain.buildReceiptPayload({
        register,
        session,
        transaction: txWithInv,
        lines: freshTxLines,
        payments: freshPayments,
        customer
      });

      await repo.updateTransactionReceiptAndInventory(client, {
        organizationId: orgId,
        transactionId: tx.id,
        inventoryTxId,
        receiptPayload
      });

      await repo.updateSessionBalancesAndTotals(client, {
        organizationId: orgId,
        sessionId: session.id,
        expectedCashDelta: paymentPlan.netCashDelta,
        salesGrossDelta: totals.totalAmount
      });

      if (payload.sourceCartId) {
        const cart = await repo.findCartById(client, orgId, payload.sourceCartId, {
          forUpdate: true
        });
        if (cart && cart.status === 'SUSPENDED') {
          await repo.updateCartStatus(client, {
            organizationId: orgId,
            cartId: cart.id,
            status: 'COMPLETED'
          });
        }
      }

      const updatedSession = await repo.findSessionById(client, orgId, session.id);
      const netAmount = formatMoney(
        toDecimal(totals.subtotalAmount).minus(toDecimal(totals.discountAmount))
      );
      const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_HANDOFF', 'PHF');
      const handoff = await repo.insertFinancialHandoff(client, {
        organizationId: orgId,
        companyId: register.company_id,
        branchId: register.branch_id,
        handoffNumber,
        handoffType: 'POS_SALE_JOURNAL',
        posTransactionId: tx.id,
        posSessionId: session.id,
        currencyCode: register.currency_code,
        netAmount,
        taxAmount: totals.taxAmount,
        grossAmount: totals.totalAmount,
        payload: domain.buildFinancialHandoffPayload({
          handoffType: 'POS_SALE_JOURNAL',
          transaction: txWithInv,
          session: updatedSession,
          payments: freshPayments
        })
      });

      await repo.insertAuditEvent(client, {
        organizationId: orgId,
        entityType: 'TRANSACTION',
        entityId: tx.id,
        documentNumber: txNumber,
        eventType: 'POS_SALE_COMPLETED',
        actorUserId: tenantContext.userId || null,
        summary: `Completed POS sale ${txNumber} for ${totals.totalAmount} ${register.currency_code}`,
        metadata: {
          inventoryTxId,
          handoffId: handoff.id,
          offlineLocalId: payload.offlineLocalId || null
        }
      });

      const finalTx = await repo.findTransactionById(client, orgId, tx.id);
      const serialized = domain.serializeTransaction(finalTx, freshTxLines, freshPayments, handoff);

      await emitPosAuditAndOutbox(client, tenantContext, {
        action: 'POS_SALE_COMPLETED',
        entityType: 'POS_TRANSACTION',
        entityId: tx.id,
        summary: `Completed POS sale ${txNumber} (${totals.totalAmount} ${register.currency_code})`,
        newState: serialized,
        outboxEventType: 'pos.sale.completed',
        outboxPayload: { transactionId: tx.id, transactionNumber: txNumber, sessionId: session.id },
        context
      });

      return { status: 201, body: serialized };
    }
  );
}

async function resolveCheckoutPermissions({
  pool,
  tenantContext,
  tenantCache,
  sessionMeta,
  registerMeta
}) {
  const scope = {
    pool,
    tenantContext,
    tenantCache,
    companyId: sessionMeta?.company_id || registerMeta?.company_id || null,
    branchId: sessionMeta?.branch_id || registerMeta?.branch_id || null,
    locationId: registerMeta?.location_id || null
  };
  await assertPosPermission({
    ...scope,
    warehouseId: registerMeta?.warehouse_id || null,
    permissionCode: PERMISSIONS.POS_SALE_CREATE
  });
  return {
    hasPriceOverridePermission: await hasPosPermission({
      ...scope,
      permissionCode: PERMISSIONS.POS_SALE_PRICE_OVERRIDE
    }),
    hasDiscountPermission: await hasPosPermission({
      ...scope,
      permissionCode: PERMISSIONS.POS_SALE_DISCOUNT
    }),
    hasTaxExemptPermission: await hasPosPermission({
      ...scope,
      permissionCode: PERMISSIONS.POS_SALE_TAX_EXEMPT
    })
  };
}

async function checkoutTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  idempotencyKey = null,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
      const s = await repo.findSessionById(c, orgId, payload.sessionId);
      if (!s) return null;
      const r = await repo.findRegisterById(c, orgId, s.register_id);
      return { s, r };
    });
    if (!meta) throw new NotFoundError('POS shift session was not found.');

    const permissions = await resolveCheckoutPermissions({
      pool,
      tenantContext,
      tenantCache,
      sessionMeta: meta.s,
      registerMeta: meta.r
    });

    return withTenantTransaction(pool, tenantContext, (client) =>
      checkoutTransactionInTx(client, {
        pool,
        tenantContext,
        tenantCache,
        payload,
        idempotencyKey,
        permissions,
        context
      })
    );
  });
}

// ---------------------------------------------------------------------------
// 5. Offline Checkout Synchronization
// ---------------------------------------------------------------------------

async function syncOfflineBatch({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  const results = [];

  for (const item of payload.transactions) {
    const localId = item.offlineLocalId || item.idempotencyKey || null;
    try {
      const outcome = await checkoutTransaction({
        pool,
        tenantContext,
        tenantCache,
        payload: item,
        idempotencyKey: item.idempotencyKey || item.offlineLocalId || null,
        context
      });
      const body = outcome.body || outcome;
      results.push({
        offlineLocalId: localId,
        outcome: body.idempotentReplay ? 'REPLAYED' : 'SYNCED',
        transaction: body
      });
    } catch (err) {
      results.push({
        offlineLocalId: localId,
        outcome: 'CONFLICT',
        errorCode: err.code || ERROR_CODES.BUSINESS_RULE_VIOLATION,
        errorMessage: err.message || 'Offline POS sale failed validation during sync.'
      });
    }
  }

  return {
    total: results.length,
    syncedCount: results.filter((r) => r.outcome === 'SYNCED').length,
    replayedCount: results.filter((r) => r.outcome === 'REPLAYED').length,
    conflictCount: results.filter((r) => r.outcome === 'CONFLICT').length,
    results
  };
}

// ---------------------------------------------------------------------------
// 6. Authorized POS Receipt Void (SoD + Stock Restock + Reversal Handoff)
// ---------------------------------------------------------------------------

async function voidTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  transactionId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
      const tx = await repo.findTransactionById(c, orgId, transactionId);
      if (!tx) return null;
      const reg = await repo.findRegisterById(c, orgId, tx.register_id);
      return { tx, reg };
    });
    if (!meta) throw new NotFoundError('POS transaction was not found.');

    await assertPosPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.POS_SALE_VOID,
      companyId: meta.tx.company_id,
      branchId: meta.tx.branch_id,
      warehouseId: meta.reg?.warehouse_id || null,
      locationId: meta.reg?.location_id || null
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const tx = await repo.findTransactionById(client, orgId, transactionId, { forUpdate: true });
      assertOptionalVersionLock(tx.version, payload.expectedVersion, 'POS transaction');

      if (tx.transaction_type !== 'SALE') {
        throw new BusinessRuleError('Only original POS SALE transactions can be voided.');
      }
      if (tx.status !== 'COMPLETED') {
        throw new BusinessRuleError(
          `Only COMPLETED POS receipts without refunds can be voided (currently ${tx.status}).`
        );
      }

      domain.assertMakerCheckerSoD({
        actionLabel: 'void',
        actorUserId: tenantContext.userId,
        creatorUserId: tx.cashier_user_id
      });

      const register = await repo.findRegisterById(client, orgId, tx.register_id);
      const session = await repo.findSessionById(client, orgId, tx.session_id, { forUpdate: true });
      const txLines = await repo.listTransactionLines(client, orgId, tx.id, { forUpdate: true });
      const payments = await repo.listPaymentsByTransaction(client, orgId, tx.id);

      let restockTxId = null;
      if (payload.restockInventory !== false) {
        const restockLines = txLines
          .filter((l) => isStockTrackedProductType(l.product_type))
          .map((l) => ({
            productId: l.product_id,
            variantId: l.variant_id || undefined,
            uomId: l.uom_id,
            quantity: l.quantity,
            unitCost: l.standard_cost || '0.0000'
          }));

        if (restockLines.length > 0) {
          if (register.warehouse_id) {
            const whRes = await warehouseService.receiveIntoWarehouseInTx(client, {
              pool,
              tenantContext,
              tenantCache,
              warehouseId: register.warehouse_id,
              permissionCode: PERMISSIONS.POS_SALE_VOID,
              payload: {
                referenceType: 'POS_VOID',
                referenceId: tx.id,
                referenceCode: tx.transaction_number,
                reasonCode: 'POS_VOID_RESTOCK',
                notes: `Void restock for ${tx.transaction_number}: ${payload.reason}`,
                lines: restockLines
              },
              context
            });
            restockTxId = whRes.transaction?.id || null;
          } else {
            const invRes = await inventoryService.postReceiptInTx(client, tenantContext, {
              payload: {
                destinationLocationId: register.location_id,
                referenceType: 'POS_VOID',
                referenceId: tx.id,
                referenceCode: tx.transaction_number,
                reasonCode: 'POS_VOID_RESTOCK',
                notes: `Void restock for ${tx.transaction_number}: ${payload.reason}`,
                lines: restockLines
              },
              context
            });
            restockTxId = invRes.body?.id || invRes.transactionId || null;
          }
        }
      }

      await repo.updatePaymentsStatusByTransaction(client, {
        organizationId: orgId,
        transactionId: tx.id,
        status: 'VOIDED'
      });

      const netCashPaid = payments
        .filter((p) => p.payment_method === 'CASH')
        .reduce((sum, p) => sum.plus(toDecimal(p.amount || '0')), toDecimal('0'));

      if (session && session.status === 'OPEN') {
        await repo.updateSessionBalancesAndTotals(client, {
          organizationId: orgId,
          sessionId: session.id,
          expectedCashDelta: domain.negateMoney(netCashPaid),
          salesGrossDelta: domain.negateMoney(tx.total_amount)
        });
      }

      await repo.updateTransactionStatusAndVoid(client, {
        organizationId: orgId,
        transactionId: tx.id,
        status: 'VOIDED',
        voidReason: payload.reason,
        voidedBy: tenantContext.userId || null
      });

      const netAmt = toDecimal(tx.subtotal_amount).minus(toDecimal(tx.discount_amount || '0'));
      const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_HANDOFF', 'PHF');
      const freshSession = await repo.findSessionById(client, orgId, tx.session_id);
      const handoff = await repo.insertFinancialHandoff(client, {
        organizationId: orgId,
        companyId: tx.company_id,
        branchId: tx.branch_id,
        handoffNumber,
        handoffType: 'POS_VOID_REVERSAL',
        posTransactionId: tx.id,
        posSessionId: tx.session_id,
        currencyCode: tx.currency_code,
        netAmount: domain.negateMoney(netAmt),
        taxAmount: domain.negateMoney(tx.tax_amount),
        grossAmount: domain.negateMoney(tx.total_amount),
        payload: domain.buildFinancialHandoffPayload({
          handoffType: 'POS_VOID_REVERSAL',
          transaction: tx,
          session: freshSession,
          payments
        })
      });

      await repo.insertAuditEvent(client, {
        organizationId: orgId,
        entityType: 'TRANSACTION',
        entityId: tx.id,
        documentNumber: tx.transaction_number,
        eventType: 'POS_SALE_VOIDED',
        actorUserId: tenantContext.userId || null,
        summary: `Voided receipt ${tx.transaction_number}: ${payload.reason}`,
        metadata: { restockTxId, handoffId: handoff.id }
      });

      const freshTx = await repo.findTransactionById(client, orgId, tx.id);
      const freshPayments = await repo.listPaymentsByTransaction(client, orgId, tx.id);
      const serialized = domain.serializeTransaction(freshTx, txLines, freshPayments, handoff);

      await emitPosAuditAndOutbox(client, tenantContext, {
        action: 'POS_SALE_VOIDED',
        entityType: 'POS_TRANSACTION',
        entityId: tx.id,
        summary: `Voided POS receipt ${tx.transaction_number}`,
        newState: serialized,
        outboxEventType: 'pos.sale.voided',
        outboxPayload: { transactionId: tx.id, restockTxId, handoffId: handoff.id },
        context
      });

      return serialized;
    });
  });
}

// ---------------------------------------------------------------------------
// 7. Bounded POS Refunds, Receipt Lookups & Financial Handoffs
// ---------------------------------------------------------------------------

async function refundTransaction({
  pool,
  tenantContext,
  tenantCache = null,
  transactionId,
  payload,
  context = {}
}) {
  return executeWithDeadlockRetry(async () => {
    const orgId = tenantContext.organizationId;
    const meta = await withTenantTransaction(pool, tenantContext, async (c) => {
      const tx = await repo.findTransactionById(c, orgId, transactionId);
      if (!tx) return null;
      const reg = await repo.findRegisterById(c, orgId, tx.register_id);
      return { tx, reg };
    });
    if (!meta) throw new NotFoundError('Original POS transaction was not found.');

    await assertPosPermission({
      pool,
      tenantContext,
      tenantCache,
      permissionCode: PERMISSIONS.POS_SALE_REFUND,
      companyId: meta.tx.company_id,
      branchId: meta.tx.branch_id,
      warehouseId: meta.reg?.warehouse_id || null,
      locationId: meta.reg?.location_id || null
    });

    return withTenantTransaction(pool, tenantContext, async (client) => {
      const origTx = await repo.findTransactionById(client, orgId, transactionId, {
        forUpdate: true
      });
      assertOptionalVersionLock(origTx.version, payload.expectedVersion, 'POS transaction');

      if (origTx.transaction_type !== 'SALE') {
        throw new BusinessRuleError('Refunds can only target original POS SALE transactions.');
      }
      if (!['COMPLETED', 'PARTIALLY_REFUNDED'].includes(origTx.status)) {
        throw new BusinessRuleError(`Cannot refund POS transaction with status ${origTx.status}.`);
      }

      domain.assertMakerCheckerSoD({
        actionLabel: 'refund',
        actorUserId: tenantContext.userId,
        creatorUserId: origTx.cashier_user_id
      });

      const refundSession = await repo.findSessionById(client, orgId, payload.sessionId, {
        forUpdate: true
      });
      if (!refundSession) throw new NotFoundError('Target POS shift session was not found.');
      if (refundSession.status !== 'OPEN') {
        throw new BusinessRuleError(
          `Target session "${refundSession.session_number}" must be OPEN to post a refund.`
        );
      }

      const register = await repo.findRegisterById(client, orgId, refundSession.register_id);
      const origLines = await repo.listTransactionLines(client, orgId, origTx.id, {
        forUpdate: true
      });
      const origLineMap = new Map(origLines.map((l) => [l.id, l]));

      const plan = domain.planPosRefundLines({
        originalLines: origLines,
        requestedLines: payload.lines
      });

      const refundNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_TX', 'RFD');
      const refundTx = await repo.insertTransaction(client, {
        organizationId: orgId,
        companyId: register.company_id,
        branchId: register.branch_id,
        registerId: register.id,
        sessionId: refundSession.id,
        customerId: origTx.customer_id || null,
        originalTransactionId: origTx.id,
        transactionNumber: refundNumber,
        transactionType: 'REFUND',
        status: 'COMPLETED',
        taxExempt: Boolean(origTx.tax_exempt),
        taxExemptReason: origTx.tax_exempt_reason || null,
        subtotalAmount: plan.subtotalAmount,
        discountAmount: plan.discountAmount,
        taxAmount: plan.taxAmount,
        totalAmount: plan.totalAmount,
        paidAmount: plan.totalAmount,
        changeDueAmount: '0.0000',
        currencyCode: origTx.currency_code,
        cashierUserId: origTx.cashier_user_id,
        authorizedBy: tenantContext.userId || null
      });

      for (const l of plan.lines) {
        await repo.insertTransactionLine(client, {
          organizationId: orgId,
          transactionId: refundTx.id,
          originalLineId: l.originalLineId,
          lineNumber: l.lineNumber,
          productId: l.productId,
          variantId: l.variantId,
          uomId: l.uomId,
          quantity: l.quantity,
          listUnitPrice: l.listUnitPrice,
          unitPrice: l.unitPrice,
          priceOverridden: l.priceOverridden,
          discountPct: l.discountPct,
          taxRatePct: l.taxRatePct,
          lineSubtotal: l.lineSubtotal,
          lineDiscountAmount: l.lineDiscountAmount,
          lineTaxAmount: l.lineTaxAmount,
          lineTotal: l.lineTotal
        });
      }

      const refundQtyByOrigLine = new Map();
      for (const l of plan.lines) {
        refundQtyByOrigLine.set(
          l.originalLineId,
          (refundQtyByOrigLine.get(l.originalLineId) || toDecimal('0')).plus(toDecimal(l.quantity))
        );
      }
      for (const [origLineId, addQty] of refundQtyByOrigLine.entries()) {
        await repo.incrementLineRefundedQty(client, {
          organizationId: orgId,
          lineId: origLineId,
          addQty: addQty.toFixed(4)
        });
      }

      const updatedOrigLines = await repo.listTransactionLines(client, orgId, origTx.id);
      const allRefunded = updatedOrigLines.every((l) =>
        toDecimal(l.refunded_qty || '0').gte(toDecimal(l.quantity))
      );
      await repo.updateTransactionStatusAndVoid(client, {
        organizationId: orgId,
        transactionId: origTx.id,
        status: allRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
      });

      const refundMethod = payload.refundMethod || 'CASH';
      await repo.insertPayment(client, {
        organizationId: orgId,
        transactionId: refundTx.id,
        sessionId: refundSession.id,
        paymentMethod: refundMethod,
        amount: plan.totalAmount,
        tenderedAmount: plan.totalAmount,
        changeAmount: '0.0000',
        status: 'REFUNDED'
      });

      let restockTxId = null;
      if (payload.restockInventory !== false) {
        const restockLines = plan.lines
          .filter((l) => isStockTrackedProductType(origLineMap.get(l.originalLineId)?.product_type))
          .map((l) => ({
            productId: l.productId,
            variantId: l.variantId || undefined,
            uomId: l.uomId,
            quantity: l.quantity,
            unitCost: origLineMap.get(l.originalLineId)?.standard_cost || '0.0000'
          }));

        if (restockLines.length > 0) {
          if (register.warehouse_id) {
            const whRes = await warehouseService.receiveIntoWarehouseInTx(client, {
              pool,
              tenantContext,
              tenantCache,
              warehouseId: register.warehouse_id,
              permissionCode: PERMISSIONS.POS_SALE_REFUND,
              payload: {
                referenceType: 'POS_REFUND',
                referenceId: refundTx.id,
                referenceCode: refundNumber,
                reasonCode: 'POS_REFUND_RESTOCK',
                notes: `POS refund ${refundNumber} on ${origTx.transaction_number}: ${payload.reason}`,
                lines: restockLines
              },
              context
            });
            restockTxId = whRes.transaction?.id || null;
          } else {
            const invRes = await inventoryService.postReceiptInTx(client, tenantContext, {
              payload: {
                destinationLocationId: register.location_id,
                referenceType: 'POS_REFUND',
                referenceId: refundTx.id,
                referenceCode: refundNumber,
                reasonCode: 'POS_REFUND_RESTOCK',
                notes: `POS refund ${refundNumber} on ${origTx.transaction_number}: ${payload.reason}`,
                lines: restockLines
              },
              context
            });
            restockTxId = invRes.body?.id || invRes.transactionId || null;
          }
        }
      }

      const cashDelta = refundMethod === 'CASH' ? domain.negateMoney(plan.totalAmount) : '0.0000';
      await repo.updateSessionBalancesAndTotals(client, {
        organizationId: orgId,
        sessionId: refundSession.id,
        expectedCashDelta: cashDelta,
        refundsGrossDelta: plan.totalAmount
      });

      const freshRefundLines = await repo.listTransactionLines(client, orgId, refundTx.id);
      const freshPayments = await repo.listPaymentsByTransaction(client, orgId, refundTx.id);
      const txWithInv = { ...refundTx, inventory_tx_id: restockTxId };
      const receiptPayload = domain.buildReceiptPayload({
        register,
        session: refundSession,
        transaction: txWithInv,
        lines: freshRefundLines,
        payments: freshPayments
      });

      await repo.updateTransactionReceiptAndInventory(client, {
        organizationId: orgId,
        transactionId: refundTx.id,
        inventoryTxId: restockTxId,
        receiptPayload
      });

      const updatedSession = await repo.findSessionById(client, orgId, refundSession.id);
      const netAmt = toDecimal(plan.subtotalAmount).minus(toDecimal(plan.discountAmount));
      const handoffNumber = await repo.allocateSequenceNumber(client, orgId, 'POS_HANDOFF', 'PHF');
      const handoff = await repo.insertFinancialHandoff(client, {
        organizationId: orgId,
        companyId: register.company_id,
        branchId: register.branch_id,
        handoffNumber,
        handoffType: 'POS_REFUND_JOURNAL',
        posTransactionId: refundTx.id,
        posSessionId: refundSession.id,
        currencyCode: register.currency_code,
        netAmount: domain.negateMoney(netAmt),
        taxAmount: domain.negateMoney(plan.taxAmount),
        grossAmount: domain.negateMoney(plan.totalAmount),
        payload: domain.buildFinancialHandoffPayload({
          handoffType: 'POS_REFUND_JOURNAL',
          transaction: txWithInv,
          session: updatedSession,
          payments: freshPayments
        })
      });

      await repo.insertAuditEvent(client, {
        organizationId: orgId,
        entityType: 'TRANSACTION',
        entityId: refundTx.id,
        documentNumber: refundNumber,
        eventType: 'POS_REFUND_POSTED',
        actorUserId: tenantContext.userId || null,
        summary: `Refunded ${plan.totalAmount} against ${origTx.transaction_number}: ${payload.reason}`,
        metadata: { originalTransactionId: origTx.id, restockTxId, handoffId: handoff.id }
      });

      const finalRefundTx = await repo.findTransactionById(client, orgId, refundTx.id);
      const serialized = {
        ...domain.serializeTransaction(finalRefundTx, freshRefundLines, freshPayments, handoff),
        originalTransactionStatus: allRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
      };

      await emitPosAuditAndOutbox(client, tenantContext, {
        action: 'POS_REFUND_POSTED',
        entityType: 'POS_TRANSACTION',
        entityId: refundTx.id,
        summary: `Posted POS refund ${refundNumber} (${plan.totalAmount})`,
        newState: serialized,
        outboxEventType: 'pos.sale.refunded',
        outboxPayload: { transactionId: refundTx.id, originalTransactionId: origTx.id },
        context
      });

      return serialized;
    });
  });
}

async function listTransactions({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listTransactions(client, tenantContext.organizationId, query);
    return {
      ...res,
      items: res.items.map((r) => domain.serializeTransaction(r, [], [], null))
    };
  });
}

async function getTransactionById({ pool, tenantContext, tenantCache = null, transactionId }) {
  const orgId = tenantContext.organizationId;
  const data = await withTenantTransaction(pool, tenantContext, async (client) => {
    const tx = await repo.findTransactionById(client, orgId, transactionId);
    if (!tx) return null;
    const reg = await repo.findRegisterById(client, orgId, tx.register_id);
    const lines = await repo.listTransactionLines(client, orgId, tx.id);
    const payments = await repo.listPaymentsByTransaction(client, orgId, tx.id);
    const events = await repo.listAuditEvents(client, orgId, 'TRANSACTION', tx.id);
    return { tx, reg, lines, payments, events };
  });
  if (!data) throw new NotFoundError('POS transaction was not found.');

  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SALE_VIEW,
    companyId: data.tx.company_id,
    branchId: data.tx.branch_id,
    warehouseId: data.reg?.warehouse_id || null,
    locationId: data.reg?.location_id || null
  });

  return {
    ...domain.serializeTransaction(data.tx, data.lines, data.payments, null),
    history: data.events.map(domain.serializeAuditEvent)
  };
}

async function listFinancialHandoffs({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertPosPermission({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.POS_SESSION_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listFinancialHandoffs(client, tenantContext.organizationId, query);
    return { ...res, items: res.items.map(domain.serializeFinancialHandoff) };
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
  lookupCatalog,
  openSession,
  listSessions,
  getSessionById,
  addCashMovement,
  closeSession,
  reconcileSession,
  suspendCart,
  listCarts,
  getCartById,
  abandonCart,
  checkoutTransaction,
  syncOfflineBatch,
  voidTransaction,
  refundTransaction,
  listTransactions,
  getTransactionById,
  listFinancialHandoffs
};
