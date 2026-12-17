'use strict';

const { PERMISSIONS, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { purchasingService } = require('../../purchasing');
const { suppliersService } = require('../../suppliers');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAp, emitApAudit, runWithApIdempotency } = require('./apSupport');

async function listDebitNotes({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listDebitNotes(client, tenantContext.organizationId, query)
  );
}

async function getDebitNoteById({ pool, tenantContext, tenantCache = null, debitId }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const dn = await repo.findDebitNoteById(client, orgId, debitId);
    if (!dn) throw new NotFoundError('Supplier debit or credit note was not found.');
    const allocations = await repo.listAllocationsByDebitNote(client, orgId, dn.id);
    const auditEvents = await repo.listApAuditEvents(client, orgId, {
      entityType: dn.document_type === 'CREDIT_ADJUSTMENT' ? 'CREDIT_ADJUSTMENT' : 'DEBIT_NOTE',
      entityId: dn.id
    });
    return { ...dn, allocations, auditEvents };
  });
}

async function createDebitNote({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_DEBIT_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.idempotencyKey) {
      const existing = await repo.findDebitNoteByIdempotencyKey(
        client,
        orgId,
        payload.idempotencyKey
      );
      if (existing) return { ...existing, replayed: true };
    }

    const { supplier } = await suppliersService.getSupplierApProfileInTx(
      client,
      orgId,
      payload.supplierId
    );
    if (!supplier) throw new NotFoundError('Supplier master record was not found.');

    const totalAmount = addMoney(
      formatMoney(payload.netAmount),
      formatMoney(payload.taxAmount || '0')
    );

    if (payload.billId) {
      const bill = await repo.findBillById(client, orgId, payload.billId);
      if (!bill) throw new NotFoundError('Referenced supplier bill was not found.');
      if (bill.supplier_id !== payload.supplierId) {
        throw new BusinessRuleError('Referenced supplier bill belongs to a different supplier.');
      }
      if (
        (payload.documentType || 'DEBIT_NOTE') === 'DEBIT_NOTE' &&
        toDecimal(totalAmount).gt(bill.balance_due)
      ) {
        throw new BusinessRuleError(
          `Debit note amount (${totalAmount}) exceeds open balance (${bill.balance_due}) on bill ${bill.bill_number}.`
        );
      }
    }

    const docType = payload.documentType || 'DEBIT_NOTE';
    const prefix = docType === 'CREDIT_ADJUSTMENT' ? 'APCA' : 'APDN';
    const noteNumber = await repo.allocateSequenceNumber(client, orgId, `AP_${docType}`, prefix);
    const exchangeRate = payload.exchangeRate || '1.00000000';
    const functionalTotalAmount = formatMoney(toDecimal(totalAmount).times(exchangeRate));
    const initialStatus = payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL';

    const created = await repo.insertDebitNote(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      documentType: docType,
      supplierId: payload.supplierId,
      billId: payload.billId || null,
      purchaseReturnId: payload.purchaseReturnId || null,
      purchaseHandoffId: payload.purchaseHandoffId || null,
      noteNumber,
      issueDate: payload.issueDate,
      currencyCode: payload.currencyCode || supplier.currency_code || 'USD',
      functionalCurrency: payload.functionalCurrency || 'USD',
      exchangeRate,
      netAmount: formatMoney(payload.netAmount),
      taxAmount: formatMoney(payload.taxAmount || '0'),
      totalAmount,
      functionalTotalAmount,
      reason: payload.reason,
      status: initialStatus,
      idempotencyKey: payload.idempotencyKey || null,
      actorUserId: tenantContext.userId
    });

    await emitApAudit(client, tenantContext, {
      action: `AP_${docType}_CREATED`,
      entityType: 'ap_debit_note',
      auditEntityType: docType,
      entityId: created.id,
      documentNumber: created.note_number,
      summary: `Created ${docType} ${created.note_number} (${created.total_amount} ${created.currency_code}) [${created.status}].`,
      newState: created,
      context
    });

    return created;
  });
}

async function applyDebitToBillInTx(
  client,
  tenantContext,
  debitNote,
  billId,
  amount,
  allocationDate,
  idempotencyKey = null,
  context = {}
) {
  const orgId = tenantContext.organizationId;
  const bill = await repo.findBillById(client, orgId, billId, true);
  const applyAmount = domain.validateDebitApplication({
    debitNote,
    bill,
    amount
  });

  const rate = toDecimal(debitNote.exchange_rate || '1');
  const funcApply = formatMoney(toDecimal(applyAmount).times(rate));

  const allocRow = await repo.insertPaymentAllocation(client, {
    organizationId: orgId,
    allocationType: 'DEBIT_NOTE',
    debitNoteId: debitNote.id,
    billId: bill.id,
    supplierId: debitNote.supplier_id,
    allocationDate: allocationDate || domain.toDateOnlyString(debitNote.issue_date),
    allocatedAmount: applyAmount,
    functionalAllocatedAmount: funcApply,
    idempotencyKey,
    actorUserId: tenantContext.userId
  });

  const nextBill = domain.computeBillPostSettlementState({
    bill,
    deltaDebited: applyAmount
  });
  await repo.updateBillBalances(client, orgId, bill.id, {
    ...nextBill,
    actorUserId: tenantContext.userId
  });

  const nextApplied = addMoney(formatMoney(debitNote.applied_amount || '0'), applyAmount);
  const nextRemaining = subMoney(formatMoney(debitNote.total_amount), nextApplied);
  const nextStatus = toDecimal(nextRemaining).eq(0) ? 'APPLIED' : 'POSTED';

  const updatedDebit = await repo.transitionDebitNoteStatus(client, orgId, debitNote.id, {
    status: nextStatus,
    appliedAmount: nextApplied,
    remainingAmount: nextRemaining
  });

  await emitApAudit(client, tenantContext, {
    action: 'AP_DEBIT_NOTE_APPLIED',
    entityType: 'ap_debit_note',
    auditEntityType: debitNote.document_type,
    entityId: debitNote.id,
    documentNumber: debitNote.note_number,
    summary: `Applied ${applyAmount} from ${debitNote.note_number} to bill ${bill.bill_number}.`,
    newState: updatedDebit,
    context
  });

  return { debitNote: updatedDebit, allocation: allocRow };
}

async function approveAndPostDebitNote({
  pool,
  tenantContext,
  tenantCache = null,
  debitId,
  payload = {},
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_DEBIT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'DEBIT_APPROVE_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { debitId },
      execute: async () => {
        const dn = await repo.findDebitNoteById(client, orgId, debitId, true);
        if (!dn) throw new NotFoundError('Supplier debit or credit note was not found.');
        assertVersion(dn.version, payload.expectedVersion, 'AP debit note');
        domain.assertDebitTransitionAllowed(
          dn,
          ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'],
          'approve and post'
        );
        domain.assertDebitMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: dn.created_by
        });

        const control = await repo.findControlSettings(client, orgId);
        if (!control) {
          throw new BusinessRuleError(
            'AP control settings must be configured before posting supplier debit or credit notes.'
          );
        }

        let glJournalEntryId = null;
        if (control.auto_post_gl) {
          const glLines = domain.buildDebitNoteGlLines({
            debitNote: dn,
            controlSettings: control
          });
          const postedJournal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: dn.company_id || null,
              branchId: dn.branch_id || null,
              postingDate: domain.toDateOnlyString(dn.issue_date),
              sourceModule: 'AP',
              sourceDocumentType:
                dn.document_type === 'CREDIT_ADJUSTMENT' ? 'AP_CREDIT_ADJ' : 'AP_DEBIT_NOTE',
              sourceDocumentId: dn.id,
              currencyCode: dn.currency_code,
              functionalCurrency: dn.functional_currency,
              exchangeRate: dn.exchange_rate,
              memo: `${dn.document_type} ${dn.note_number}: ${dn.reason}`,
              lines: glLines,
              idempotencyKey: `ap-dn-post-${dn.id}`
            },
            context
          );
          glJournalEntryId = postedJournal.id;
        }

        let updated = await repo.transitionDebitNoteStatus(client, orgId, dn.id, {
          status: 'POSTED',
          approvedBy: tenantContext.userId,
          postedBy: tenantContext.userId,
          glJournalEntryId
        });

        if (dn.purchase_handoff_id) {
          await purchasingService.markApHandoffMatchedInTx(
            client,
            tenantContext,
            {
              handoffId: dn.purchase_handoff_id,
              apInvoiceReference: updated.note_number,
              status: 'BILLED'
            },
            context
          );
        }

        await emitApAudit(client, tenantContext, {
          action: `AP_${dn.document_type}_POSTED`,
          entityType: 'ap_debit_note',
          auditEntityType: dn.document_type,
          entityId: updated.id,
          documentNumber: updated.note_number,
          summary: `Approved and posted ${dn.document_type} ${updated.note_number} (${updated.total_amount} ${updated.currency_code}).`,
          previousState: dn,
          newState: updated,
          outboxEventType: 'finance.ap.debit_posted',
          outboxPayload: {
            debitId: updated.id,
            documentType: dn.document_type,
            glJournalEntryId
          },
          context
        });

        if (dn.document_type === 'DEBIT_NOTE' && dn.bill_id) {
          const appliedRes = await applyDebitToBillInTx(
            client,
            tenantContext,
            updated,
            dn.bill_id,
            updated.total_amount,
            domain.toDateOnlyString(updated.issue_date),
            `ap-dn-autoapply-${updated.id}`,
            context
          );
          updated = appliedRes.debitNote;
        }

        return updated;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function applyDebitNote({
  pool,
  tenantContext,
  tenantCache = null,
  debitId,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_DEBIT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'DEBIT_APPLY',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { debitId, billId: payload.billId, amount: payload.amount },
      execute: async () => {
        const dn = await repo.findDebitNoteById(client, orgId, debitId, true);
        if (!dn) throw new NotFoundError('Supplier debit note was not found.');
        assertVersion(dn.version, payload.expectedVersion, 'AP debit note');
        return applyDebitToBillInTx(
          client,
          tenantContext,
          dn,
          payload.billId,
          payload.amount,
          payload.allocationDate || null,
          payload.idempotencyKey || null,
          context
        );
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reverseDebitNote({
  pool,
  tenantContext,
  tenantCache = null,
  debitId,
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
    const dn = await repo.findDebitNoteById(client, orgId, debitId, true);
    if (!dn) throw new NotFoundError('Supplier debit or credit note was not found.');
    assertVersion(dn.version, payload.expectedVersion, 'AP debit note');
    domain.assertDebitTransitionAllowed(dn, ['POSTED', 'APPLIED'], 'reverse');

    const activeAllocs = await repo.listAllocationsByDebitNote(client, orgId, dn.id, {
      activeOnly: true
    });
    if (activeAllocs.length > 0) {
      const billIds = activeAllocs.map((a) => a.bill_id);
      const lockedBills = await repo.findBillsByIds(client, orgId, billIds, true);
      const billsById = new Map(lockedBills.map((b) => [b.id, b]));
      const reversedIds = [];

      for (const alloc of activeAllocs) {
        const bill = billsById.get(alloc.bill_id);
        const nextBill = domain.computeBillPostSettlementState({
          bill,
          deltaDebited: `-${formatMoney(alloc.allocated_amount)}`
        });
        const updatedBill = await repo.updateBillBalances(client, orgId, bill.id, {
          ...nextBill,
          actorUserId: tenantContext.userId
        });
        billsById.set(bill.id, updatedBill);
        reversedIds.push(alloc.id);
      }

      await repo.reverseAllocationRows(client, orgId, reversedIds, {
        reversalReason: payload.reversalReason,
        actorUserId: tenantContext.userId
      });
    }

    let reversalJournalEntryId = null;
    if (dn.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        dn.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || domain.toDateOnlyString(dn.issue_date),
          reversalReason: `Reverse ${dn.note_number}: ${payload.reversalReason}`,
          sourceModule: 'AP',
          sourceDocumentType: 'AP_DEBIT_REVERSAL',
          sourceDocumentId: dn.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversed = await repo.transitionDebitNoteStatus(client, orgId, dn.id, {
      status: 'REVERSED',
      appliedAmount: '0.0000',
      remainingAmount: '0.0000',
      reversalJournalEntryId,
      reversedBy: tenantContext.userId,
      reversalReason: payload.reversalReason
    });

    await emitApAudit(client, tenantContext, {
      action: `AP_${dn.document_type}_REVERSED`,
      entityType: 'ap_debit_note',
      auditEntityType: dn.document_type,
      entityId: reversed.id,
      documentNumber: reversed.note_number,
      summary: `Reversed ${dn.document_type} ${reversed.note_number}: ${payload.reversalReason}`,
      previousState: dn,
      newState: reversed,
      context
    });

    return reversed;
  });
}

async function getAgingReport({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const control = await repo.findControlSettings(client, orgId);
    const bills = await repo.queryOpenBillsForAging(client, orgId, query);
    const unappliedPayments = await repo.queryUnappliedPayments(client, orgId, query);
    const unappliedDebitNotes = await repo.queryUnappliedDebitNotes(client, orgId, query);

    return domain.buildApAgingReport({
      bills,
      unappliedPayments,
      unappliedDebitNotes,
      asOfDate: query.asOfDate,
      bucketThresholds: control?.aging_bucket_days || [30, 60, 90]
    });
  });
}

async function getSupplierStatement({
  pool,
  tenantContext,
  tenantCache = null,
  supplierId,
  query = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { supplier } = await suppliersService.getSupplierApProfileInTx(client, orgId, supplierId);
    if (!supplier) throw new NotFoundError('Supplier master record was not found.');
    const data = await repo.querySupplierStatementData(client, orgId, supplierId);
    return domain.buildSupplierStatement({
      supplier,
      bills: data.bills,
      payments: data.payments,
      debitNotes: data.debitNotes,
      fromDate: query.fromDate || null,
      toDate: query.toDate || null
    });
  });
}

async function reconcileSubledgerToGl({
  pool,
  tenantContext,
  tenantCache = null,
  query = {},
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const control = await repo.findControlSettings(client, orgId);
    if (!control) {
      throw new BusinessRuleError(
        'AP control settings must be configured before reconciling subledger to General Ledger.'
      );
    }

    const controlAccountSummary = await accountingService.getControlAccountBalanceInTx(
      client,
      orgId,
      control.payables_control_account_id,
      { asOfDate: query.asOfDate }
    );
    const openBills = await repo.queryOpenBillsForAging(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unappliedPayments = await repo.queryUnappliedPayments(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unappliedDebitNotes = await repo.queryUnappliedDebitNotes(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unpostedReferences = await repo.queryUnpostedApReferences(client, orgId);

    const report = domain.buildApSubledgerToGlReconciliation({
      controlAccountSummary,
      openBills,
      unappliedPayments,
      unappliedDebitNotes,
      unpostedReferences,
      asOfDate: query.asOfDate
    });

    await emitApAudit(client, tenantContext, {
      action: 'AP_GL_RECONCILIATION_RUN',
      entityType: 'ap_control_settings',
      auditEntityType: 'RECONCILIATION',
      entityId: control.id,
      summary: `AP-to-GL reconciliation as of ${report.asOfDate}: subledger=${report.netSubledgerPayables}, GL=${report.glControlNetBalance}, variance=${report.variance}, reconciled=${report.reconciled}.`,
      newState: report,
      context
    });

    return report;
  });
}

module.exports = {
  listDebitNotes,
  getDebitNoteById,
  createDebitNote,
  approveAndPostDebitNote,
  applyDebitNote,
  reverseDebitNote,
  getAgingReport,
  getSupplierStatement,
  reconcileSubledgerToGl
};
