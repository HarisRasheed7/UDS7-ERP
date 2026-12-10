'use strict';

const {
  ERROR_CODES,
  HTTP_STATUS,
  toDecimal,
  formatMoney,
  formatQuantity
} = require('@platform/shared');
const { AppError, BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

const RESTRICTED_FINANCIAL_FIELDS = Object.freeze([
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
]);

function assertSupplierApprovalSoD({ actorUserId, creatorUserId, actionLabel = 'approve' }) {
  if (actorUserId && creatorUserId && actorUserId === creatorUserId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.SOD_VIOLATION,
      message: `Segregation of Duties violation: creator/submitter cannot ${actionLabel} this supplier.`
    });
  }
}

function assertRestrictedFinancialWriteAllowed(payload, canManageFinancial) {
  const touchedRestricted = RESTRICTED_FINANCIAL_FIELDS.filter(
    (field) => payload[field] !== undefined
  );
  if (touchedRestricted.length > 0 && !canManageFinancial) {
    throw new ForbiddenError(
      `Missing suppliers.financial.manage permission to modify restricted financial/banking fields (${touchedRestricted.join(', ')}).`
    );
  }
  return touchedRestricted;
}

function computeWeightedOverallScore({
  onTimeScore,
  qualityScore,
  costScore,
  responsivenessScore
}) {
  const weighted = toDecimal(onTimeScore)
    .times('0.30')
    .plus(toDecimal(qualityScore).times('0.30'))
    .plus(toDecimal(costScore).times('0.20'))
    .plus(toDecimal(responsivenessScore).times('0.20'));
  return weighted.toFixed(2);
}

function computeLiveProcurementMetrics(agg = {}) {
  const totalOrders = Number(agg.total_orders || 0);
  const totalSpend = formatMoney(agg.total_spend || '0');
  const openCommitments = formatMoney(agg.open_commitment_amount || '0');
  const pendingApAmount = formatMoney(agg.pending_ap_amount || '0');
  const pendingApCount = Number(agg.pending_ap_count || 0);
  const totalReceipts = Number(agg.total_receipts || 0);
  const onTimeReceipts = Number(agg.on_time_receipts || 0);

  const totalReceivedQty = toDecimal(agg.total_received_qty || '0');
  const totalAcceptedQty = toDecimal(agg.total_accepted_qty || '0');
  const totalRejectedQty = toDecimal(agg.total_rejected_qty || '0');
  const totalReturnedQty = toDecimal(agg.total_returned_qty || '0');

  const rejectionRatePct = totalReceivedQty.gt(0)
    ? totalRejectedQty.dividedBy(totalReceivedQty).times(100).toFixed(2)
    : '0.00';

  const returnRatePct = totalAcceptedQty.gt(0)
    ? totalReturnedQty.dividedBy(totalAcceptedQty).times(100).toFixed(2)
    : '0.00';

  const onTimeDeliveryRatePct =
    totalReceipts > 0
      ? toDecimal(onTimeReceipts).dividedBy(totalReceipts).times(100).toFixed(2)
      : '100.00';

  return {
    totalOrders,
    totalReceipts,
    totalSpend,
    openCommitmentAmount: openCommitments,
    pendingApCount,
    pendingApAmount,
    totalReceivedQty: formatQuantity(totalReceivedQty),
    totalAcceptedQty: formatQuantity(totalAcceptedQty),
    totalRejectedQty: formatQuantity(totalRejectedQty),
    totalReturnedQty: formatQuantity(totalReturnedQty),
    rejectionRatePct,
    returnRatePct,
    onTimeDeliveryRatePct
  };
}

function assertSupplierEligibleForPurchasing(supplierRow, governanceRow = null) {
  if (!supplierRow) {
    throw new BusinessRuleError('Supplier record does not exist.');
  }
  if (supplierRow.status !== 'ACTIVE') {
    throw new BusinessRuleError(
      `Supplier "${supplierRow.supplier_code}" is ${supplierRow.status} and cannot receive new purchase orders.`
    );
  }
  if (governanceRow) {
    if (
      governanceRow.onboarding_status === 'SUSPENDED' ||
      governanceRow.onboarding_status === 'REJECTED'
    ) {
      throw new BusinessRuleError(
        `Supplier "${supplierRow.supplier_code}" governance status is ${governanceRow.onboarding_status} and blocked from purchasing.`
      );
    }
    if (governanceRow.credit_hold) {
      throw new BusinessRuleError(
        `Supplier "${supplierRow.supplier_code}" is on CREDIT HOLD${governanceRow.hold_reason ? `: ${governanceRow.hold_reason}` : '.'}`
      );
    }
  }
}

function serializeSupplierGovernanceProfile(row, { canViewFinancial = false } = {}) {
  if (!row) return null;
  const base = {
    id: row.id,
    supplierId: row.supplier_id,
    onboardingStatus: row.onboarding_status,
    riskTier: row.risk_tier,
    creditHold: Boolean(row.credit_hold),
    holdReason: row.hold_reason || null,
    onHoldAt: row.on_hold_at || null,
    submittedBy: row.submitted_by || null,
    submittedAt: row.submitted_at || null,
    approvedBy: row.approved_by || null,
    approvedAt: row.approved_at || null,
    decisionReason: row.decision_reason || null,
    restrictedFieldsRedacted: !canViewFinancial,
    version: row.version,
    updatedAt: row.updated_at
  };

  if (canViewFinancial) {
    base.creditLimit = row.credit_limit || '0.0000';
    base.bankName = row.bank_name || null;
    base.bankAccountName = row.bank_account_name || null;
    base.bankAccountNumber = row.bank_account_number || null;
    base.bankRoutingCode = row.bank_routing_code || null;
    base.iban = row.iban || null;
    base.swiftCode = row.swift_code || null;
    base.withholdingTaxRatePct = row.withholding_tax_rate_pct || '0.0000';
    base.taxExempt = Boolean(row.tax_exempt);
  }

  return base;
}

function serializeUnifiedSupplier(row, governance = null, { canViewFinancial = false } = {}) {
  return {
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
    taxNumber: canViewFinancial ? row.tax_number || null : row.tax_number ? '[RESTRICTED]' : null,
    currencyCode: row.currency_code,
    paymentTermId: row.payment_term_id || null,
    paymentTermCode: row.payment_term_code || null,
    paymentTermName: row.payment_term_name || null,
    leadTimeDays: Number(row.lead_time_days || 0),
    rating: row.rating !== null && row.rating !== undefined ? Number(row.rating) : null,
    status: row.status,
    onboardingStatus: governance?.onboarding_status || row.onboarding_status || 'DRAFT',
    riskTier: governance?.risk_tier || row.risk_tier || 'LOW',
    creditHold: Boolean(governance?.credit_hold ?? row.credit_hold ?? false),
    restrictedFieldsRedacted: !canViewFinancial,
    governance: governance
      ? serializeSupplierGovernanceProfile(governance, { canViewFinancial })
      : null,
    version: row.version,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeCatalogItem(row) {
  return {
    id: row.id,
    supplierId: row.supplier_id,
    productId: row.product_id,
    productSku: row.product_sku || null,
    productName: row.product_name || null,
    variantId: row.variant_id || null,
    uomId: row.uom_id,
    uomCode: row.uom_code || null,
    supplierSku: row.supplier_sku || null,
    agreedUnitPrice: row.agreed_unit_price,
    currencyCode: row.currency_code,
    minOrderQty: row.min_order_qty,
    contractLeadTimeDays: Number(row.contract_lead_time_days || 0),
    isPreferred: Boolean(row.is_preferred),
    effectiveFrom: row.effective_from
      ? new Date(row.effective_from).toISOString().slice(0, 10)
      : null,
    effectiveTo: row.effective_to ? new Date(row.effective_to).toISOString().slice(0, 10) : null,
    status: row.status,
    notes: row.notes || null,
    version: row.version,
    updatedAt: row.updated_at
  };
}

function serializeComplianceDoc(row) {
  return {
    id: row.id,
    supplierId: row.supplier_id,
    documentId: row.document_id || null,
    docType: row.doc_type,
    title: row.title,
    referenceNumber: row.reference_number || null,
    issueDate: row.issue_date ? new Date(row.issue_date).toISOString().slice(0, 10) : null,
    expiryDate: row.expiry_date ? new Date(row.expiry_date).toISOString().slice(0, 10) : null,
    verificationStatus: row.verification_status,
    verifiedBy: row.verified_by || null,
    verifiedAt: row.verified_at || null,
    notes: row.notes || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializePerformanceReview(row) {
  return {
    id: row.id,
    supplierId: row.supplier_id,
    reviewPeriod: row.review_period,
    onTimeScore: row.on_time_score,
    qualityScore: row.quality_score,
    costScore: row.cost_score,
    responsivenessScore: row.responsiveness_score,
    overallScore: row.overall_score,
    reviewNotes: row.review_notes || null,
    reviewedBy: row.reviewed_by || null,
    reviewedAt: row.reviewed_at
  };
}

function serializeChangeEvent(row) {
  return {
    id: row.id,
    sequenceNo: Number(row.sequence_no),
    supplierId: row.supplier_id,
    eventType: row.event_type,
    actorUserId: row.actor_user_id || null,
    summary: row.summary,
    changedFields: Array.isArray(row.changed_fields) ? row.changed_fields : [],
    metadata: row.metadata || {},
    occurredAt: row.occurred_at
  };
}

module.exports = {
  RESTRICTED_FINANCIAL_FIELDS,
  assertSupplierApprovalSoD,
  assertRestrictedFinancialWriteAllowed,
  computeWeightedOverallScore,
  computeLiveProcurementMetrics,
  assertSupplierEligibleForPurchasing,
  serializeSupplierGovernanceProfile,
  serializeUnifiedSupplier,
  serializeCatalogItem,
  serializeComplianceDoc,
  serializePerformanceReview,
  serializeChangeEvent
};
