'use strict';

const { PERMISSIONS, ERROR_CODES, toDecimal, formatMoney, addMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, ConflictError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { purchasingService } = require('../../purchasing');
const { suppliersService } = require('../../suppliers');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAp, emitApAudit, runWithApIdempotency } = require('./apSupport');

async function getControlSettings({ pool, tenantContext, tenantCache = null }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.findControlSettings(client, tenantContext.organizationId)
  );
}

async function upsertControlSettings({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findControlSettings(client, orgId, true);
    if (existing) {
      assertVersion(existing.version, payload.expectedVersion, 'AP control settings');
    }
    const saved = await repo.upsertControlSettings(client, orgId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitApAudit(client, tenantContext, {
      action: 'AP_CONTROL_SETTINGS_SAVED',
      entityType: 'ap_control_settings',
      auditEntityType: 'CONTROL',
      entityId: saved.id,
      summary: `Configured AP control accounts (AP Control: ${saved.payables_control_account_id}).`,
      previousState: existing,
      newState: saved,
      context
    });
    return saved;
  });
}

async function listBills({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listBills(client, tenantContext.organizationId, query)
  );
}

async function getBillById({ pool, tenantContext, tenantCache = null, billId }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const bill = await repo.findBillById(client, orgId, billId);
    if (!bill) throw new NotFoundError('Supplier bill was not found.');
    const lines = await repo.listBillLines(client, orgId, bill.id);
    const threeWayMatch = await repo.findThreeWayMatchByBillId(client, orgId, bill.id);
    const allocations = await repo.listAllocationsByBill(client, orgId, bill.id);
    const auditEvents = await repo.listApAuditEvents(client, orgId, {
      entityType: 'BILL',
      entityId: bill.id
    });
    return { ...bill, lines, threeWayMatch, allocations, auditEvents };
  });
}

async function evaluateAndRecordThreeWayMatchInTx(
  client,
  orgId,
  billId,
  {
    purchaseOrderId = null,
    goodsReceiptId = null,
    purchaseHandoffId = null,
    billedNetAmount,
    tolerancePct = 2,
    overrideReason = null,
    forceOverride = false,
    actorUserId = null
  }
) {
  const basis = await purchasingService.getThreeWayMatchBasisInTx(client, orgId, {
    purchaseOrderId,
    goodsReceiptId
  });
  const handoff = purchaseHandoffId
    ? await purchasingService.getApHandoffInTx(client, orgId, purchaseHandoffId)
    : null;

  const evalRes = domain.evaluateThreeWayMatch({
    po: basis.po,
    poLines: basis.poLines,
    gr: basis.gr,
    grLines: basis.grLines,
    handoff,
    billedNetAmount,
    tolerancePct
  });

  const matchOutcome =
    evalRes.matchOutcome === 'VARIANCE_HOLD' && forceOverride
      ? 'OVERRIDE_APPROVED'
      : evalRes.matchOutcome;

  const matchRow = await repo.upsertThreeWayMatch(client, {
    organizationId: orgId,
    billId,
    purchaseOrderId,
    goodsReceiptId,
    purchaseHandoffId,
    poAmount: evalRes.poAmount,
    receiptAcceptedAmount: evalRes.receiptAcceptedAmount,
    billedNetAmount: evalRes.billedNetAmount,
    varianceAmount: evalRes.varianceAmount,
    variancePct: evalRes.variancePct,
    tolerancePct: evalRes.tolerancePct,
    matchOutcome,
    overrideReason,
    actorUserId
  });

  return { matchOutcome, matchRow };
}

async function createBillInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  if (payload.idempotencyKey) {
    const existing = await repo.findBillByIdempotencyKey(client, orgId, payload.idempotencyKey);
    if (existing) {
      const lines = await repo.listBillLines(client, orgId, existing.id);
      const threeWayMatch = await repo.findThreeWayMatchByBillId(client, orgId, existing.id);
      return { ...existing, lines, threeWayMatch, replayed: true };
    }
  }

  const { supplier, governance } = await suppliersService.getSupplierApProfileInTx(
    client,
    orgId,
    payload.supplierId
  );
  if (!supplier) throw new NotFoundError('Supplier master record was not found.');
  if (supplier.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Supplier "${supplier.name}" is ${supplier.status}.`);
  }

  const duplicate = await repo.findDuplicateSupplierInvoice(
    client,
    orgId,
    payload.supplierId,
    payload.supplierInvoiceNumber
  );
  if (duplicate) {
    throw new ConflictError(
      `Duplicate supplier invoice number "${payload.supplierInvoiceNumber}" already exists on bill ${duplicate.bill_number}.`,
      ERROR_CODES.CONFLICT,
      [{ existingBillId: duplicate.id, existingBillNumber: duplicate.bill_number }]
    );
  }

  const termId = payload.paymentTermId || supplier.payment_term_id || null;
  const term = await repo.findPaymentTermById(client, orgId, termId);
  const dueDate = domain.computeDueDate({
    billDate: payload.billDate,
    explicitDueDate: payload.dueDate || null,
    dueDays: term?.due_days || 0
  });

  const calc = domain.buildCalculatedBillLines(payload.lines);
  const effectiveWhtRate =
    payload.withholdingTaxRatePct !== undefined && payload.withholdingTaxRatePct !== null
      ? payload.withholdingTaxRatePct
      : governance?.withholding_tax_rate_pct || 0;

  const wht = domain.computeWithholdingTax({
    totalAmount: calc.totalAmount,
    netExTaxAmount: calc.netExTaxAmount,
    whtRatePct: effectiveWhtRate,
    taxExempt: Boolean(governance?.tax_exempt)
  });

  const exchangeRate = payload.exchangeRate || '1.00000000';
  const functionalNetPayable = formatMoney(toDecimal(wht.netPayableAmount).times(exchangeRate));
  const control = await repo.findControlSettings(client, orgId);
  const hasProcurementRef = Boolean(
    payload.purchaseOrderId || payload.goodsReceiptId || payload.purchaseHandoffId
  );

  let initialMatchStatus = 'UNMATCHED';
  if (hasProcurementRef) {
    const basis = await purchasingService.getThreeWayMatchBasisInTx(client, orgId, {
      purchaseOrderId: payload.purchaseOrderId || null,
      goodsReceiptId: payload.goodsReceiptId || null
    });
    const handoff = payload.purchaseHandoffId
      ? await purchasingService.getApHandoffInTx(client, orgId, payload.purchaseHandoffId)
      : null;
    const preMatch = domain.evaluateThreeWayMatch({
      po: basis.po,
      poLines: basis.poLines,
      gr: basis.gr,
      grLines: basis.grLines,
      handoff,
      billedNetAmount: calc.netExTaxAmount,
      tolerancePct: control?.three_way_match_tolerance_pct ?? 2
    });
    initialMatchStatus = preMatch.matchOutcome;
  }

  const billNumber = await repo.allocateSequenceNumber(client, orgId, 'AP_BILL', 'APB');
  const initialStatus = payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL';

  const bill = await repo.insertBill(client, {
    organizationId: orgId,
    companyId: payload.companyId || tenantContext.companyId || null,
    branchId: payload.branchId || tenantContext.branchId || null,
    supplierId: payload.supplierId,
    purchaseOrderId: payload.purchaseOrderId || null,
    goodsReceiptId: payload.goodsReceiptId || null,
    purchaseHandoffId: payload.purchaseHandoffId || null,
    paymentTermId: termId,
    billNumber,
    supplierInvoiceNumber: payload.supplierInvoiceNumber.trim(),
    billDate: payload.billDate,
    dueDate,
    currencyCode: payload.currencyCode || supplier.currency_code || 'PKR',
    functionalCurrency:
      payload.functionalCurrency || payload.currencyCode || supplier.currency_code || 'PKR',
    exchangeRate,
    subtotalAmount: calc.subtotalAmount,
    discountAmount: calc.discountAmount,
    taxAmount: calc.taxAmount,
    totalAmount: calc.totalAmount,
    withholdingTaxRatePct: wht.withholdingTaxRatePct,
    withholdingTaxAmount: wht.withholdingTaxAmount,
    netPayableAmount: wht.netPayableAmount,
    functionalNetPayable,
    matchStatus: initialMatchStatus,
    status: initialStatus,
    idempotencyKey: payload.idempotencyKey || null,
    notes: payload.notes || null,
    actorUserId: tenantContext.userId
  });

  const lines = await repo.insertBillLines(client, orgId, bill.id, calc.lines);
  let threeWayMatch = null;
  if (hasProcurementRef) {
    const matchRes = await evaluateAndRecordThreeWayMatchInTx(client, orgId, bill.id, {
      purchaseOrderId: payload.purchaseOrderId || null,
      goodsReceiptId: payload.goodsReceiptId || null,
      purchaseHandoffId: payload.purchaseHandoffId || null,
      billedNetAmount: calc.netExTaxAmount,
      tolerancePct: control?.three_way_match_tolerance_pct ?? 2,
      actorUserId: tenantContext.userId
    });
    threeWayMatch = matchRes.matchRow;
  }

  await emitApAudit(client, tenantContext, {
    action: 'AP_BILL_CREATED',
    entityType: 'ap_bill',
    auditEntityType: 'BILL',
    entityId: bill.id,
    documentNumber: bill.bill_number,
    summary: `Created AP bill ${bill.bill_number} for invoice ${bill.supplier_invoice_number} (Net Payable: ${bill.net_payable_amount} ${bill.currency_code}) [${bill.status}].`,
    newState: bill,
    context
  });

  return { ...bill, lines, threeWayMatch };
}

async function createBill({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_BILL_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    createBillInTx(client, tenantContext, payload, context)
  );
}

async function createBillFromHandoff({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_BILL_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findBillByHandoffId(client, orgId, payload.handoffId);
    if (existing) {
      const lines = await repo.listBillLines(client, orgId, existing.id);
      const threeWayMatch = await repo.findThreeWayMatchByBillId(client, orgId, existing.id);
      return { ...existing, lines, threeWayMatch, replayed: true };
    }

    const handoff = await purchasingService.getApHandoffInTx(client, orgId, payload.handoffId);
    if (!handoff) {
      throw new NotFoundError('Purchasing AP handoff was not found.');
    }
    if (handoff.handoffType !== 'ACCRUAL_RECEIPT') {
      throw new BusinessRuleError(
        `AP handoff ${handoff.handoffNumber} has type ${handoff.handoffType}; expected ACCRUAL_RECEIPT for supplier bills.`
      );
    }
    if (handoff.status === 'CANCELLED') {
      throw new BusinessRuleError(`AP handoff ${handoff.handoffNumber} is CANCELLED.`);
    }

    let rawLines = payload.overrideLines || null;
    if (!rawLines) {
      const mpLines = Array.isArray(handoff.threeWayMatchPayload?.lines)
        ? handoff.threeWayMatchPayload.lines.filter((l) => toDecimal(l.acceptedQty || '0').gt(0))
        : [];
      if (mpLines.length > 0) {
        rawLines = mpLines.map((l, idx) => ({
          productId: l.productId || null,
          purchaseOrderLineId: l.purchaseOrderLineId || null,
          goodsReceiptLineId: l.goodsReceiptLineId || null,
          description: `PO/GR Receipt Handoff ${handoff.handoffNumber} Line ${idx + 1}`,
          quantity: String(l.acceptedQty),
          unitPrice: String(l.receiptUnitCost || l.poUnitPrice || '0.0000'),
          discountAmount: '0.0000',
          taxAmount: idx === 0 ? formatMoney(handoff.taxAmount || '0') : '0.0000'
        }));
      } else {
        rawLines = [
          {
            description: `Purchasing Accrual Handoff ${handoff.handoffNumber}`,
            quantity: '1.0000',
            unitPrice: formatMoney(handoff.netAmount || '0'),
            discountAmount: '0.0000',
            taxAmount: formatMoney(handoff.taxAmount || '0')
          }
        ];
      }
    }

    return createBillInTx(
      client,
      tenantContext,
      {
        companyId: handoff.companyId || null,
        branchId: handoff.branchId || null,
        supplierId: handoff.supplierId,
        purchaseOrderId: handoff.purchaseOrderId || null,
        goodsReceiptId: handoff.goodsReceiptId || null,
        purchaseHandoffId: handoff.id,
        paymentTermId: payload.paymentTermId || handoff.paymentTermSnapshot?.id || null,
        supplierInvoiceNumber: payload.supplierInvoiceNumber,
        billDate: payload.billDate || new Date().toISOString().slice(0, 10),
        dueDate: payload.dueDate || undefined,
        currencyCode: handoff.currencyCode || 'PKR',
        exchangeRate: String(handoff.exchangeRate || '1.00000000'),
        withholdingTaxRatePct: payload.withholdingTaxRatePct,
        notes: payload.notes || `Converted from purchasing AP handoff ${handoff.handoffNumber}`,
        lines: rawLines,
        submitForApproval: payload.submitForApproval ?? true,
        idempotencyKey: payload.idempotencyKey || `ap-handoff-${handoff.id}`
      },
      context
    );
  });
}

async function approveAndPostBill({
  pool,
  tenantContext,
  tenantCache = null,
  billId,
  payload = {},
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_BILL_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'BILL_APPROVE_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        billId,
        overrideMatchVariance: Boolean(payload.overrideMatchVariance)
      },
      execute: async () => {
        const bill = await repo.findBillById(client, orgId, billId, true);
        if (!bill) throw new NotFoundError('Supplier bill was not found.');
        assertVersion(bill.version, payload.expectedVersion, 'AP bill');

        if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(bill.status)) {
          throw new BusinessRuleError(
            `Supplier bill ${bill.bill_number} in status ${bill.status} cannot be approved and posted.`
          );
        }

        domain.assertBillMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: bill.created_by
        });

        const control = await repo.findControlSettings(client, orgId);
        if (!control) {
          throw new BusinessRuleError(
            'AP control settings must be configured before posting supplier bills.'
          );
        }

        const lines = await repo.listBillLines(client, orgId, bill.id);
        let netExTax = '0.0000';
        for (const l of lines) {
          netExTax = addMoney(
            netExTax,
            domain.computeWithholdingTax
              ? formatMoney(toDecimal(l.line_total).minus(toDecimal(l.tax_amount || '0')))
              : '0.0000'
          );
        }

        let finalMatchStatus = bill.match_status;
        if (bill.purchase_order_id || bill.goods_receipt_id || bill.purchase_handoff_id) {
          const matchRes = await evaluateAndRecordThreeWayMatchInTx(client, orgId, bill.id, {
            purchaseOrderId: bill.purchase_order_id,
            goodsReceiptId: bill.goods_receipt_id,
            purchaseHandoffId: bill.purchase_handoff_id,
            billedNetAmount: netExTax,
            tolerancePct: control.three_way_match_tolerance_pct ?? 2,
            overrideReason: payload.overrideReason || null,
            forceOverride: Boolean(payload.overrideMatchVariance),
            actorUserId: tenantContext.userId
          });

          finalMatchStatus = matchRes.matchOutcome;
          if (control.enforce_three_way_match && finalMatchStatus === 'VARIANCE_HOLD') {
            throw new BusinessRuleError(
              `3-way match VARIANCE_HOLD on bill ${bill.bill_number} (variance ${matchRes.matchRow.variance_pct}% exceeds ${matchRes.matchRow.tolerance_pct}% tolerance). Provide overrideMatchVariance=true with an overrideReason to post.`,
              ERROR_CODES.BUSINESS_RULE_VIOLATION
            );
          }
          if (finalMatchStatus === 'OVERRIDE_APPROVED' && !payload.overrideReason?.trim()) {
            throw new BusinessRuleError(
              'An overrideReason is required when overriding a 3-way match variance hold.'
            );
          }
        }

        let glJournalEntryId = null;
        if (control.auto_post_gl) {
          const glLines = domain.buildBillPostingGlLines({
            bill,
            lines,
            controlSettings: control
          });
          const postedJournal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: bill.company_id || null,
              branchId: bill.branch_id || null,
              postingDate: domain.toDateOnlyString(bill.bill_date),
              sourceModule: 'AP',
              sourceDocumentType: 'AP_BILL',
              sourceDocumentId: bill.id,
              currencyCode: bill.currency_code,
              functionalCurrency: bill.functional_currency,
              exchangeRate: bill.exchange_rate,
              memo: `AP Bill ${bill.bill_number} (${bill.supplier_invoice_number})`,
              lines: glLines,
              idempotencyKey: `ap-bill-post-${bill.id}`
            },
            context
          );
          glJournalEntryId = postedJournal.id;
        }

        const posted = await repo.markBillApprovedAndPosted(client, orgId, bill.id, {
          matchStatus: finalMatchStatus,
          glJournalEntryId,
          actorUserId: tenantContext.userId
        });

        if (bill.purchase_handoff_id) {
          await purchasingService.markApHandoffMatchedInTx(
            client,
            tenantContext,
            {
              handoffId: bill.purchase_handoff_id,
              apInvoiceReference: posted.bill_number,
              status: 'BILLED'
            },
            context
          );
        }

        const threeWayMatch = await repo.findThreeWayMatchByBillId(client, orgId, posted.id);
        await emitApAudit(client, tenantContext, {
          action: 'AP_BILL_POSTED',
          entityType: 'ap_bill',
          auditEntityType: 'BILL',
          entityId: posted.id,
          documentNumber: posted.bill_number,
          summary: `Approved and posted AP bill ${posted.bill_number} (Net Payable: ${posted.net_payable_amount} ${posted.currency_code}, Match: ${posted.match_status}).`,
          previousState: bill,
          newState: posted,
          outboxEventType: 'finance.ap.bill_posted',
          outboxPayload: {
            billId: posted.id,
            billNumber: posted.bill_number,
            supplierId: posted.supplier_id,
            netPayableAmount: posted.net_payable_amount,
            matchStatus: posted.match_status,
            glJournalEntryId
          },
          context
        });

        return { ...posted, lines, threeWayMatch };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function setBillPaymentHold({
  pool,
  tenantContext,
  tenantCache = null,
  billId,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_HOLD_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const bill = await repo.findBillById(client, orgId, billId, true);
    if (!bill) throw new NotFoundError('Supplier bill was not found.');
    assertVersion(bill.version, payload.expectedVersion, 'AP bill');

    if (['VOIDED', 'PAID'].includes(bill.status)) {
      throw new BusinessRuleError(
        `Cannot modify payment hold on supplier bill ${bill.bill_number} in status ${bill.status}.`
      );
    }
    if (payload.paymentHold && !payload.holdReason?.trim()) {
      throw new BusinessRuleError('A holdReason is required when placing a supplier bill on hold.');
    }

    const updated = await repo.updateBillHold(client, orgId, bill.id, {
      paymentHold: payload.paymentHold,
      holdReason: payload.holdReason || null,
      actorUserId: tenantContext.userId
    });

    await emitApAudit(client, tenantContext, {
      action: payload.paymentHold ? 'AP_BILL_HOLD_PLACED' : 'AP_BILL_HOLD_RELEASED',
      entityType: 'ap_bill',
      auditEntityType: 'BILL',
      entityId: updated.id,
      documentNumber: updated.bill_number,
      summary: payload.paymentHold
        ? `Placed payment hold on bill ${updated.bill_number}: ${payload.holdReason}`
        : `Released payment hold on bill ${updated.bill_number}.`,
      previousState: { paymentHold: bill.payment_hold, holdReason: bill.hold_reason },
      newState: { paymentHold: updated.payment_hold, holdReason: updated.hold_reason },
      context
    });

    return updated;
  });
}

async function voidBill({
  pool,
  tenantContext,
  tenantCache = null,
  billId,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const bill = await repo.findBillById(client, orgId, billId, true);
    if (!bill) throw new NotFoundError('Supplier bill was not found.');
    assertVersion(bill.version, payload.expectedVersion, 'AP bill');
    domain.assertBillVoidable(bill);

    let reversalJournalEntryId = null;
    if (bill.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        bill.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || domain.toDateOnlyString(bill.bill_date),
          reversalReason: `Void AP Bill ${bill.bill_number}: ${payload.voidReason}`,
          sourceModule: 'AP',
          sourceDocumentType: 'AP_BILL_VOID',
          sourceDocumentId: bill.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const voided = await repo.markBillVoided(client, orgId, bill.id, {
      reversalJournalEntryId,
      voidReason: payload.voidReason,
      actorUserId: tenantContext.userId
    });

    await emitApAudit(client, tenantContext, {
      action: 'AP_BILL_VOIDED',
      entityType: 'ap_bill',
      auditEntityType: 'BILL',
      entityId: voided.id,
      documentNumber: voided.bill_number,
      summary: `Voided AP bill ${voided.bill_number}: ${payload.voidReason}`,
      previousState: bill,
      newState: voided,
      outboxEventType: 'finance.ap.bill_voided',
      outboxPayload: { billId: voided.id, reversalJournalEntryId },
      context
    });

    return voided;
  });
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listBills,
  getBillById,
  createBill,
  createBillFromHandoff,
  approveAndPostBill,
  setBillPaymentHold,
  voidBill
};
