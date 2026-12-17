'use strict';

const { AUDIT_OUTCOMES, ERROR_CODES, PERMISSIONS } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { assertAuthorized, getEffectivePermissions } = require('../../../authorization');
const { recordAuditEvent } = require('../../../audit');
const { TenantOutboxRunner } = require('../../../tenancy');
const { ConflictError, NotFoundError, BusinessRuleError } = require('../../../utils/errors');
const domain = require('../domain/engine');
const repo = require('../infrastructure/repositories/suppliers.repository');

function buildPaginationMeta(page, pageSize, totalItems) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / pageSize))
  };
}

async function resolveCallerPermissionSet({ pool, tenantContext, tenantCache = null }) {
  const effective = await getEffectivePermissions({ pool, tenantContext, tenantCache });
  const denied = new Set(effective.deniedPermissions || []);
  return new Set((effective.permissions || []).filter((c) => !denied.has(c)));
}

async function emitSupplierAuditAndOutbox(
  client,
  tenantContext,
  {
    action,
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
    entityType: 'SUPPLIER',
    entityId,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    module: 'suppliers',
    summary,
    previousState,
    newState,
    metadata,
    ipAddress: context.ip || null
  });

  if (outboxEventType) {
    await TenantOutboxRunner.enqueue(client, tenantContext, {
      eventType: outboxEventType,
      aggregateType: 'SUPPLIER',
      aggregateId: entityId,
      payload: {
        ...outboxPayload,
        correlationId: context.correlationId || null
      }
    });
  }
}

async function listSuppliersGovernance({ pool, tenantContext, tenantCache = null, query = {} }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
    tenantCache
  });
  const permSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });
  const canViewFinancial = permSet.has(PERMISSIONS.SUPPLIERS_FINANCIAL_VIEW);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const res = await repo.listSuppliersWithGovernance(client, tenantContext.organizationId, query);
    return {
      items: res.rows.map((r) => domain.serializeUnifiedSupplier(r, null, { canViewFinancial })),
      meta: buildPaginationMeta(res.page, res.pageSize, res.totalItems)
    };
  });
}

async function getSupplierDetail({ pool, tenantContext, tenantCache = null, supplierId }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
    tenantCache
  });
  const permSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });
  const canViewFinancial = permSet.has(PERMISSIONS.SUPPLIERS_FINANCIAL_VIEW);
  const canViewPerf = permSet.has(PERMISSIONS.SUPPLIERS_PERFORMANCE_VIEW);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const governance = await repo.findGovernanceBySupplierId(client, orgId, supplier.id);
    const contacts = await repo.listSupplierContacts(client, orgId, supplier.id);
    const addresses = await repo.listSupplierAddresses(client, orgId, supplier.id);
    const catalogItems = await repo.listSupplierCatalogItems(client, orgId, supplier.id);
    const complianceDocs = await repo.listComplianceDocs(client, orgId, supplier.id);
    const changeHistory = await repo.listChangeEvents(client, orgId, supplier.id);

    let performance = null;
    let reviews = [];
    if (canViewPerf) {
      const agg = await repo.getSupplierLiveProcurementAggregate(client, orgId, supplier.id);
      performance = domain.computeLiveProcurementMetrics(agg);
      reviews = (await repo.listPerformanceReviews(client, orgId, supplier.id)).map(
        domain.serializePerformanceReview
      );
    }

    return {
      ...domain.serializeUnifiedSupplier(supplier, governance, { canViewFinancial }),
      contacts: contacts.map((c) => ({
        id: c.id,
        fullName: c.full_name,
        email: c.email || null,
        phone: c.phone || null,
        jobTitle: c.job_title || null,
        roleLabel: c.role_label || null,
        isPrimary: Boolean(c.is_primary)
      })),
      addresses: addresses.map((a) => ({
        id: a.id,
        label: a.label,
        addressType: a.address_type,
        line1: a.line1,
        line2: a.line2 || null,
        city: a.city,
        stateProvince: a.state_province || null,
        postalCode: a.postal_code || null,
        countryCode: a.country_code,
        isDefaultBilling: Boolean(a.is_default_billing),
        isDefaultShipping: Boolean(a.is_default_shipping)
      })),
      catalogItems: catalogItems.map(domain.serializeCatalogItem),
      complianceDocuments: complianceDocs.map(domain.serializeComplianceDoc),
      performance,
      performanceReviews: reviews,
      history: changeHistory.map(domain.serializeChangeEvent)
    };
  });
}

async function upsertSupplierGovernance({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  const permSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });
  const canViewFinancial = permSet.has(PERMISSIONS.SUPPLIERS_FINANCIAL_VIEW);
  const canManageFinancial = permSet.has(PERMISSIONS.SUPPLIERS_FINANCIAL_MANAGE);

  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: canManageFinancial
      ? PERMISSIONS.SUPPLIERS_FINANCIAL_MANAGE
      : PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
    tenantCache
  });

  const touchedRestricted = domain.assertRestrictedFinancialWriteAllowed(
    payload,
    canManageFinancial
  );

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const gov = await repo.ensureGovernanceProfile(
      client,
      orgId,
      supplier.id,
      tenantContext.userId
    );
    const lockedGov = await repo.findGovernanceBySupplierId(client, orgId, supplier.id, {
      forUpdate: true
    });

    if (payload.iban || payload.bankAccountNumber) {
      const dups = await repo.findSupplierDuplicateCandidates(client, orgId, {
        excludeSupplierId: supplier.id,
        iban: payload.iban || undefined,
        bankAccountNumber: payload.bankAccountNumber || undefined
      });
      if (dups.length > 0) {
        throw new ConflictError(
          `Duplicate banking/IBAN settlement detail detected on supplier "${dups[0].supplier_code}".`,
          ERROR_CODES.DUPLICATE_RESOURCE,
          dups.map((d) => ({ supplierId: d.id, supplierCode: d.supplier_code }))
        );
      }
    }

    const fieldsToUpdate = {
      updatedBy: tenantContext.userId || null
    };
    const changedFields = [];
    for (const key of [
      'riskTier',
      'creditLimit',
      'creditHold',
      'holdReason',
      'bankName',
      'bankAccountName',
      'bankAccountNumber',
      'bankRoutingCode',
      'iban',
      'swiftCode',
      'withholdingTaxRatePct',
      'taxExempt'
    ]) {
      if (payload[key] !== undefined) {
        fieldsToUpdate[key] = payload[key];
        changedFields.push(key);
      }
    }

    if (payload.creditHold === true && !lockedGov.credit_hold) {
      fieldsToUpdate.onHoldAt = new Date().toISOString();
      fieldsToUpdate.onHoldBy = tenantContext.userId || null;
    } else if (payload.creditHold === false) {
      fieldsToUpdate.onHoldAt = null;
      fieldsToUpdate.onHoldBy = null;
    }

    // If bank settlement fields changed on an already APPROVED supplier, require fresh re-approval
    const bankFieldsChanged = ['bankAccountNumber', 'iban', 'bankRoutingCode'].some(
      (f) => payload[f] !== undefined
    );
    if (bankFieldsChanged && lockedGov.onboarding_status === 'APPROVED') {
      fieldsToUpdate.onboardingStatus = 'PENDING_APPROVAL';
      fieldsToUpdate.submittedBy = tenantContext.userId || null;
      fieldsToUpdate.submittedAt = new Date().toISOString();
      fieldsToUpdate.approvedBy = null;
      fieldsToUpdate.approvedAt = null;
    }

    const updated = await repo.updateGovernanceProfile(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      fields: fieldsToUpdate
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: bankFieldsChanged
        ? 'SUPPLIER_BANKING_UPDATED'
        : touchedRestricted.length > 0
          ? 'SUPPLIER_FINANCIAL_GOVERNANCE_UPDATED'
          : 'SUPPLIER_GOVERNANCE_UPDATED',
      actorUserId: tenantContext.userId || null,
      summary: `Updated supplier governance profile (${changedFields.join(', ') || 'metadata'})${
        bankFieldsChanged && lockedGov.onboarding_status === 'APPROVED'
          ? '; status moved to PENDING_APPROVAL'
          : ''
      }.`,
      changedFields,
      metadata: {
        creditHold: Boolean(updated.credit_hold),
        onboardingStatus: updated.onboarding_status
      }
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_GOVERNANCE_UPDATED',
      entityId: supplier.id,
      summary: `Updated supplier governance for ${supplier.supplier_code}`,
      previousState: { onboardingStatus: gov.onboarding_status, creditHold: gov.credit_hold },
      newState: {
        onboardingStatus: updated.onboarding_status,
        creditHold: updated.credit_hold,
        changedFields
      },
      outboxEventType: updated.credit_hold ? 'suppliers.credit_hold.changed' : 'suppliers.updated',
      outboxPayload: {
        supplierId: supplier.id,
        supplierCode: supplier.supplier_code,
        creditHold: Boolean(updated.credit_hold)
      },
      context
    });

    return domain.serializeSupplierGovernanceProfile(updated, {
      canViewFinancial: canViewFinancial || canManageFinancial
    });
  });
}

async function submitSupplierForApproval({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    await repo.ensureGovernanceProfile(client, orgId, supplier.id, tenantContext.userId);
    const gov = await repo.findGovernanceBySupplierId(client, orgId, supplier.id, {
      forUpdate: true
    });

    if (!['DRAFT', 'REJECTED'].includes(gov.onboarding_status)) {
      throw new BusinessRuleError(
        `Supplier "${supplier.supplier_code}" onboarding status is ${gov.onboarding_status} and cannot be submitted.`
      );
    }

    const updated = await repo.updateGovernanceProfile(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      fields: {
        onboardingStatus: 'PENDING_APPROVAL',
        submittedBy: tenantContext.userId || null,
        submittedAt: new Date().toISOString(),
        updatedBy: tenantContext.userId || null
      }
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_SUBMITTED_FOR_APPROVAL',
      actorUserId: tenantContext.userId || null,
      summary: `Submitted supplier ${supplier.supplier_code} for onboarding approval.`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_SUBMITTED',
      entityId: supplier.id,
      summary: `Submitted supplier ${supplier.supplier_code} for approval`,
      newState: { onboardingStatus: 'PENDING_APPROVAL' },
      context
    });

    return domain.serializeSupplierGovernanceProfile(updated, { canViewFinancial: false });
  });
}

async function decideSupplierApproval({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_APPROVE,
    tenantCache
  });
  const permSet = await resolveCallerPermissionSet({ pool, tenantContext, tenantCache });
  const canViewFinancial = permSet.has(PERMISSIONS.SUPPLIERS_FINANCIAL_VIEW);

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    await repo.ensureGovernanceProfile(client, orgId, supplier.id, supplier.created_by);
    const gov = await repo.findGovernanceBySupplierId(client, orgId, supplier.id, {
      forUpdate: true
    });

    const decision = payload.decision;
    if (['APPROVE', 'REJECT'].includes(decision)) {
      if (gov.onboarding_status !== 'PENDING_APPROVAL') {
        throw new BusinessRuleError(
          `Supplier "${supplier.supplier_code}" is ${gov.onboarding_status} and not awaiting approval.`
        );
      }
      domain.assertSupplierApprovalSoD({
        actorUserId: tenantContext.userId,
        creatorUserId: gov.submitted_by || supplier.created_by,
        actionLabel: decision.toLowerCase()
      });
    } else if (decision === 'SUSPEND' && gov.onboarding_status === 'SUSPENDED') {
      throw new BusinessRuleError(`Supplier "${supplier.supplier_code}" is already SUSPENDED.`);
    } else if (decision === 'REACTIVATE' && gov.onboarding_status !== 'SUSPENDED') {
      throw new BusinessRuleError(
        `Only SUSPENDED suppliers can be reactivated (current: ${gov.onboarding_status}).`
      );
    }

    const nextStatusMap = {
      APPROVE: 'APPROVED',
      REJECT: 'REJECTED',
      SUSPEND: 'SUSPENDED',
      REACTIVATE: 'APPROVED'
    };
    const nextStatus = nextStatusMap[decision];

    const updated = await repo.updateGovernanceProfile(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      fields: {
        onboardingStatus: nextStatus,
        decisionReason: payload.reason || null,
        approvedBy: ['APPROVE', 'REACTIVATE'].includes(decision)
          ? tenantContext.userId || null
          : null,
        approvedAt: ['APPROVE', 'REACTIVATE'].includes(decision) ? new Date().toISOString() : null,
        updatedBy: tenantContext.userId || null
      }
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: `SUPPLIER_${decision}D`,
      actorUserId: tenantContext.userId || null,
      summary: `${decision} supplier ${supplier.supplier_code} -> ${nextStatus}.`,
      metadata: { reason: payload.reason || null }
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: `SUPPLIER_${decision}D`,
      entityId: supplier.id,
      summary: `Supplier ${supplier.supplier_code} -> ${nextStatus}`,
      previousState: { onboardingStatus: gov.onboarding_status },
      newState: { onboardingStatus: nextStatus },
      outboxEventType: `suppliers.status.${nextStatus.toLowerCase()}`,
      outboxPayload: { supplierId: supplier.id, onboardingStatus: nextStatus },
      context
    });

    return domain.serializeSupplierGovernanceProfile(updated, { canViewFinancial });
  });
}

async function checkSupplierDuplicates({ pool, tenantContext, tenantCache = null, payload }) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const matches = await repo.findSupplierDuplicateCandidates(
      client,
      tenantContext.organizationId,
      payload
    );
    return {
      hasDuplicates: matches.length > 0,
      matches: matches.map((m) => ({
        id: m.id,
        supplierCode: m.supplier_code,
        name: m.name,
        email: m.email || null,
        status: m.status,
        hasTaxMatch: Boolean(payload.taxNumber && m.tax_number),
        hasBankMatch: Boolean(
          (payload.iban && m.iban) || (payload.bankAccountNumber && m.bank_account_number)
        )
      }))
    };
  });
}

async function attachSupplierContact({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const contact = await repo.insertAndAttachContact(
      client,
      orgId,
      supplier.id,
      tenantContext.userId,
      payload
    );

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_CONTACT_ADDED',
      actorUserId: tenantContext.userId || null,
      summary: `Added contact "${contact.full_name}" (${payload.roleLabel}).`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_CONTACT_ADDED',
      entityId: supplier.id,
      summary: `Attached contact ${contact.full_name} to supplier ${supplier.supplier_code}`,
      newState: { contactId: contact.id, fullName: contact.full_name },
      context
    });

    return {
      id: contact.id,
      fullName: contact.full_name,
      email: contact.email || null,
      phone: contact.phone || null,
      jobTitle: contact.job_title || null,
      roleLabel: payload.roleLabel,
      isPrimary: Boolean(payload.isPrimary)
    };
  });
}

async function attachSupplierAddress({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const addr = await repo.insertAndAttachAddress(
      client,
      orgId,
      supplier.id,
      tenantContext.userId,
      payload
    );

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_ADDRESS_ADDED',
      actorUserId: tenantContext.userId || null,
      summary: `Added address "${addr.label}" (${addr.city}, ${addr.country_code}).`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_ADDRESS_ADDED',
      entityId: supplier.id,
      summary: `Attached address ${addr.label} to supplier ${supplier.supplier_code}`,
      newState: { addressId: addr.id, label: addr.label },
      context
    });

    return {
      id: addr.id,
      label: addr.label,
      addressType: addr.address_type,
      line1: addr.line1,
      city: addr.city,
      countryCode: addr.country_code
    };
  });
}

async function upsertSupplierCatalogItem({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_CATALOG_MANAGE,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const { product, uom } = await repo.findProductAndUom(
      client,
      orgId,
      payload.productId,
      payload.uomId
    );
    if (!product) throw new NotFoundError('Product was not found.');
    if (!uom) throw new NotFoundError('Unit of measure was not found.');

    const saved = await repo.upsertSupplierCatalogItem(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      productId: product.id,
      variantId: payload.variantId || null,
      uomId: uom.id,
      supplierSku: payload.supplierSku || null,
      agreedUnitPrice: payload.agreedUnitPrice,
      currencyCode: payload.currencyCode || supplier.currency_code,
      minOrderQty: payload.minOrderQty,
      contractLeadTimeDays: payload.contractLeadTimeDays,
      isPreferred: payload.isPreferred,
      effectiveFrom: payload.effectiveFrom || null,
      effectiveTo: payload.effectiveTo || null,
      status: payload.status || 'ACTIVE',
      notes: payload.notes || null,
      actorUserId: tenantContext.userId || null
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_CATALOG_TERM_SAVED',
      actorUserId: tenantContext.userId || null,
      summary: `Saved supplier catalog contract for SKU ${product.sku} @ ${saved.currency_code} ${saved.agreed_unit_price}.`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_CATALOG_UPDATED',
      entityId: supplier.id,
      summary: `Updated supplier catalog contract for ${product.sku}`,
      newState: { productId: product.id, agreedUnitPrice: saved.agreed_unit_price },
      context
    });

    const list = await repo.listSupplierCatalogItems(client, orgId, supplier.id);
    const hydrated = list.find((item) => item.id === saved.id) || saved;
    return domain.serializeCatalogItem(hydrated);
  });
}

async function addSupplierComplianceDoc({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_DOCUMENTS_MANAGE,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const created = await repo.insertComplianceDoc(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      ...payload,
      createdBy: tenantContext.userId || null
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_COMPLIANCE_DOC_ADDED',
      actorUserId: tenantContext.userId || null,
      summary: `Registered supplier compliance document "${created.title}" (${created.doc_type}).`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_DOCUMENT_ADDED',
      entityId: supplier.id,
      summary: `Added compliance document ${created.title} to supplier ${supplier.supplier_code}`,
      newState: { docId: created.id, docType: created.doc_type },
      context
    });

    return domain.serializeComplianceDoc(created);
  });
}

async function verifySupplierComplianceDoc({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  docId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_DOCUMENTS_MANAGE,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findComplianceDocById(client, orgId, docId);
    if (!existing || existing.supplier_id !== supplierId) {
      throw new NotFoundError('Supplier compliance document was not found.');
    }

    const updated = await repo.verifyComplianceDoc(client, {
      organizationId: orgId,
      docId,
      verificationStatus: payload.verificationStatus,
      verifiedBy: tenantContext.userId || null,
      notes: payload.notes || null
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId,
      eventType: 'SUPPLIER_COMPLIANCE_DOC_VERIFIED',
      actorUserId: tenantContext.userId || null,
      summary: `Marked compliance document "${existing.title}" -> ${payload.verificationStatus}.`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_DOCUMENT_VERIFIED',
      entityId: supplierId,
      summary: `Verified supplier compliance doc -> ${payload.verificationStatus}`,
      newState: { docId, verificationStatus: payload.verificationStatus },
      context
    });

    return domain.serializeComplianceDoc(updated);
  });
}

async function createSupplierPerformanceReview({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  payload,
  context = {}
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PERFORMANCE_MANAGE,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const overallScore = domain.computeWeightedOverallScore(payload);
    const created = await repo.insertPerformanceReview(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      reviewPeriod: payload.reviewPeriod,
      onTimeScore: payload.onTimeScore,
      qualityScore: payload.qualityScore,
      costScore: payload.costScore,
      responsivenessScore: payload.responsivenessScore,
      overallScore,
      reviewNotes: payload.reviewNotes || null,
      reviewedBy: tenantContext.userId || null
    });

    await repo.insertChangeEvent(client, {
      organizationId: orgId,
      supplierId: supplier.id,
      eventType: 'SUPPLIER_PERFORMANCE_REVIEWED',
      actorUserId: tenantContext.userId || null,
      summary: `Published supplier scorecard for ${payload.reviewPeriod} (overall score ${overallScore}).`
    });

    await emitSupplierAuditAndOutbox(client, tenantContext, {
      action: 'SUPPLIER_PERFORMANCE_REVIEWED',
      entityId: supplier.id,
      summary: `Published performance review ${payload.reviewPeriod} for ${supplier.supplier_code}`,
      newState: { reviewPeriod: payload.reviewPeriod, overallScore },
      context
    });

    return domain.serializePerformanceReview(created);
  });
}

async function getSupplierPerformanceReport({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId
}) {
  await assertAuthorized({
    pool,
    tenantContext,
    permissionCode: PERMISSIONS.SUPPLIERS_PERFORMANCE_VIEW,
    tenantCache
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const supplier = await repo.findSupplierById(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier was not found.');

    const agg = await repo.getSupplierLiveProcurementAggregate(client, orgId, supplier.id);
    const metrics = domain.computeLiveProcurementMetrics(agg);
    const reviews = await repo.listPerformanceReviews(client, orgId, supplier.id);

    return {
      supplierId: supplier.id,
      supplierCode: supplier.supplier_code,
      supplierName: supplier.name,
      metrics,
      reviews: reviews.map(domain.serializePerformanceReview)
    };
  });
}

/**
 * Reusable cross-module helper invoked inside Purchasing transactions so supplier
 * holds, suspensions, and catalog contract metadata are enforced without duplicating identities.
 */
async function assertSupplierUsableForProcurementInTx(client, organizationId, supplierId) {
  const supplier = await repo.findSupplierById(client, organizationId, supplierId);
  if (!supplier) throw new NotFoundError('Supplier was not found.');
  const governance = await repo.findGovernanceBySupplierId(client, organizationId, supplier.id);
  domain.assertSupplierEligibleForPurchasing(supplier, governance);
  return { supplier, governance };
}

async function getSupplierApProfileInTx(client, organizationId, supplierId) {
  const supplier = await repo.findSupplierById(client, organizationId, supplierId);
  if (!supplier) return { supplier: null, governance: null };
  const governance = await repo.findGovernanceBySupplierId(client, organizationId, supplier.id);
  return { supplier, governance };
}

module.exports = {
  listSuppliersGovernance,
  getSupplierDetail,
  upsertSupplierGovernance,
  submitSupplierForApproval,
  decideSupplierApproval,
  checkSupplierDuplicates,
  attachSupplierContact,
  attachSupplierAddress,
  upsertSupplierCatalogItem,
  addSupplierComplianceDoc,
  verifySupplierComplianceDoc,
  createSupplierPerformanceReview,
  getSupplierPerformanceReport,
  assertSupplierUsableForProcurementInTx,
  getSupplierApProfileInTx
};
