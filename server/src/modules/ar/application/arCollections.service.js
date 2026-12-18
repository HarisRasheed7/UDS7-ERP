'use strict';

const { PERMISSIONS, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { salesService } = require('../../sales');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAr, emitArAudit, runWithArIdempotency } = require('./arSupport');

async function listCreditNotes({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listCreditNotes(client, tenantContext.organizationId, query)
  );
}

async function getCreditNoteById({ pool, tenantContext, tenantCache = null, creditId }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const cn = await repo.findCreditNoteById(client, orgId, creditId);
    if (!cn) throw new NotFoundError('AR credit note or write-off was not found.');
    const allocations = await repo.listAllocationsByCreditNote(client, orgId, cn.id);
    const auditEvents = await repo.listArAuditEvents(client, orgId, {
      entityType: cn.document_type === 'WRITE_OFF' ? 'WRITE_OFF' : 'CREDIT_NOTE',
      entityId: cn.id
    });
    return { ...cn, allocations, auditEvents };
  });
}

async function createCreditNote({
  pool,
  tenantContext,
  tenantCache = null,
  payload,
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_CREDIT_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    if (payload.idempotencyKey) {
      const existing = await repo.findCreditNoteByIdempotencyKey(
        client,
        orgId,
        payload.idempotencyKey
      );
      if (existing) return { ...existing, replayed: true };
    }

    const customer = await repo.findCustomerById(client, orgId, payload.customerId);
    if (!customer) throw new NotFoundError('Customer master record was not found.');

    const totalAmount = addMoney(
      formatMoney(payload.netAmount),
      formatMoney(payload.taxAmount || '0')
    );
    if (payload.invoiceId) {
      const invoice = await repo.findInvoiceById(client, orgId, payload.invoiceId);
      if (!invoice) throw new NotFoundError('Referenced AR invoice was not found.');
      if (invoice.customer_id !== payload.customerId) {
        throw new BusinessRuleError('Referenced invoice belongs to a different customer.');
      }
      if (toDecimal(totalAmount).gt(invoice.balance_due)) {
        throw new BusinessRuleError(
          `Credit/write-off amount (${totalAmount}) exceeds open balance (${invoice.balance_due}) on invoice ${invoice.invoice_number}.`
        );
      }
    }

    const docType = payload.documentType || 'CREDIT_NOTE';
    const prefix = docType === 'WRITE_OFF' ? 'ARWO' : 'ARCN';
    const creditNumber = await repo.allocateSequenceNumber(client, orgId, `AR_${docType}`, prefix);
    const exchangeRate = payload.exchangeRate || '1.00000000';
    const functionalTotalAmount = formatMoney(toDecimal(totalAmount).times(exchangeRate));
    const initialStatus = payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL';

    const created = await repo.insertCreditNote(client, {
      organizationId: orgId,
      companyId: payload.companyId || tenantContext.companyId || null,
      branchId: payload.branchId || tenantContext.branchId || null,
      documentType: docType,
      customerId: payload.customerId,
      invoiceId: payload.invoiceId || null,
      salesReturnId: payload.salesReturnId || null,
      salesHandoffId: payload.salesHandoffId || null,
      creditNumber,
      issueDate: payload.issueDate,
      currencyCode: payload.currencyCode || customer.currency_code || 'PKR',
      functionalCurrency:
        payload.functionalCurrency || payload.currencyCode || customer.currency_code || 'PKR',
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

    await emitArAudit(client, tenantContext, {
      action: `AR_${docType}_CREATED`,
      entityType: 'ar_credit_note',
      auditEntityType: docType,
      entityId: created.id,
      documentNumber: created.credit_number,
      summary: `Created ${docType} ${created.credit_number} (${created.total_amount} ${created.currency_code}) [${created.status}].`,
      newState: created,
      context
    });

    return created;
  });
}

async function applyCreditToInvoiceInTx(
  client,
  tenantContext,
  creditNote,
  invoiceId,
  amount,
  allocationDate,
  idempotencyKey = null,
  context = {}
) {
  const orgId = tenantContext.organizationId;
  const invoice = await repo.findInvoiceById(client, orgId, invoiceId, true);
  const applyAmount = domain.validateCreditApplication({
    creditNote,
    invoice,
    amount
  });

  const rate = toDecimal(creditNote.exchange_rate || '1');
  const funcApply = formatMoney(toDecimal(applyAmount).times(rate));
  const allocType = creditNote.document_type === 'WRITE_OFF' ? 'WRITE_OFF' : 'CREDIT_NOTE';

  const allocRow = await repo.insertPaymentAllocation(client, {
    organizationId: orgId,
    allocationType: allocType,
    creditNoteId: creditNote.id,
    invoiceId: invoice.id,
    customerId: creditNote.customer_id,
    allocationDate: allocationDate || domain.toDateOnlyString(creditNote.issue_date),
    allocatedAmount: applyAmount,
    functionalAllocatedAmount: funcApply,
    idempotencyKey,
    actorUserId: tenantContext.userId
  });

  const openDisputes = await repo.countOpenDisputesForInvoice(client, orgId, invoice.id);
  const nextInv = domain.computeInvoicePostSettlementState({
    invoice,
    deltaCredited: allocType === 'CREDIT_NOTE' ? applyAmount : '0.0000',
    deltaWrittenOff: allocType === 'WRITE_OFF' ? applyAmount : '0.0000',
    preserveDisputeStatus: openDisputes > 0
  });
  await repo.updateInvoiceBalances(client, orgId, invoice.id, {
    ...nextInv,
    actorUserId: tenantContext.userId
  });

  const nextApplied = addMoney(formatMoney(creditNote.applied_amount || '0'), applyAmount);
  const nextRemaining = subMoney(formatMoney(creditNote.total_amount), nextApplied);
  const nextStatus = toDecimal(nextRemaining).eq(0) ? 'APPLIED' : 'POSTED';

  const updatedCredit = await repo.transitionCreditNoteStatus(client, orgId, creditNote.id, {
    status: nextStatus,
    appliedAmount: nextApplied,
    remainingAmount: nextRemaining
  });

  await emitArAudit(client, tenantContext, {
    action: `AR_${creditNote.document_type}_APPLIED`,
    entityType: 'ar_credit_note',
    auditEntityType: creditNote.document_type,
    entityId: creditNote.id,
    documentNumber: creditNote.credit_number,
    summary: `Applied ${applyAmount} from ${creditNote.credit_number} to invoice ${invoice.invoice_number}.`,
    newState: updatedCredit,
    context
  });

  return { creditNote: updatedCredit, allocation: allocRow };
}

async function approveAndPostCreditNote({
  pool,
  tenantContext,
  tenantCache = null,
  creditId,
  payload = {},
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_CREDIT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithArIdempotency(client, tenantContext, {
      operationScope: 'CREDIT_APPROVE_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { creditId },
      execute: async () => {
        const cn = await repo.findCreditNoteById(client, orgId, creditId, true);
        if (!cn) throw new NotFoundError('AR credit note or write-off was not found.');
        assertVersion(cn.version, payload.expectedVersion, 'AR credit note');
        domain.assertCreditTransitionAllowed(cn, ['DRAFT', 'PENDING_APPROVAL'], 'approve and post');
        domain.assertCreditMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: cn.created_by
        });

        const control = await repo.findControlSettings(client, orgId);
        if (!control) {
          throw new BusinessRuleError(
            'AR control settings must be configured before posting credit notes or write-offs.'
          );
        }

        let glJournalEntryId = null;
        if (control.auto_post_gl) {
          const glLines = domain.buildCreditNoteGlLines({
            creditNote: cn,
            controlSettings: control
          });
          const postedJournal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: cn.company_id || null,
              branchId: cn.branch_id || null,
              postingDate: domain.toDateOnlyString(cn.issue_date),
              sourceModule: 'AR',
              sourceDocumentType:
                cn.document_type === 'WRITE_OFF' ? 'AR_WRITE_OFF' : 'AR_CREDIT_NOTE',
              sourceDocumentId: cn.id,
              currencyCode: cn.currency_code,
              functionalCurrency: cn.functional_currency,
              exchangeRate: cn.exchange_rate,
              memo: `${cn.document_type} ${cn.credit_number}: ${cn.reason}`,
              lines: glLines,
              idempotencyKey: `ar-cr-post-${cn.id}`
            },
            context
          );
          glJournalEntryId = postedJournal.id;
        }

        let updated = await repo.transitionCreditNoteStatus(client, orgId, cn.id, {
          status: 'POSTED',
          approvedBy: tenantContext.userId,
          postedBy: tenantContext.userId,
          glJournalEntryId
        });

        if (cn.sales_handoff_id) {
          await salesService.markInvoicingHandoffPostedInTx(
            client,
            tenantContext,
            {
              handoffId: cn.sales_handoff_id,
              arInvoiceReference: updated.credit_number,
              status: 'POSTED_TO_AR'
            },
            context
          );
        }

        await emitArAudit(client, tenantContext, {
          action: `AR_${cn.document_type}_POSTED`,
          entityType: 'ar_credit_note',
          auditEntityType: cn.document_type,
          entityId: updated.id,
          documentNumber: updated.credit_number,
          summary: `Approved and posted ${cn.document_type} ${updated.credit_number} (${updated.total_amount} ${updated.currency_code}).`,
          previousState: cn,
          newState: updated,
          outboxEventType: 'finance.ar.credit_posted',
          outboxPayload: {
            creditId: updated.id,
            documentType: cn.document_type,
            glJournalEntryId
          },
          context
        });

        if (cn.invoice_id) {
          const appliedRes = await applyCreditToInvoiceInTx(
            client,
            tenantContext,
            updated,
            cn.invoice_id,
            updated.total_amount,
            domain.toDateOnlyString(updated.issue_date),
            `auto-apply-${updated.id}`,
            context
          );
          updated = appliedRes.creditNote;
        }

        return updated;
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function applyCreditNote({
  pool,
  tenantContext,
  tenantCache = null,
  creditId,
  payload,
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_CREDIT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithArIdempotency(client, tenantContext, {
      operationScope: 'CREDIT_APPLY',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { creditId, invoiceId: payload.invoiceId, amount: payload.amount },
      execute: async () => {
        const cn = await repo.findCreditNoteById(client, orgId, creditId, true);
        if (!cn) throw new NotFoundError('AR credit note or write-off was not found.');
        assertVersion(cn.version, payload.expectedVersion, 'AR credit note');
        return applyCreditToInvoiceInTx(
          client,
          tenantContext,
          cn,
          payload.invoiceId,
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

async function reverseCreditNote({
  pool,
  tenantContext,
  tenantCache = null,
  creditId,
  payload,
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_REVERSE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const cn = await repo.findCreditNoteById(client, orgId, creditId, true);
    if (!cn) throw new NotFoundError('AR credit note or write-off was not found.');
    assertVersion(cn.version, payload.expectedVersion, 'AR credit note');
    domain.assertCreditTransitionAllowed(cn, ['POSTED', 'APPLIED'], 'reverse');

    const activeAllocs = await repo.listAllocationsByCreditNote(client, orgId, cn.id, {
      activeOnly: true
    });
    if (activeAllocs.length > 0) {
      const invoiceIds = activeAllocs.map((a) => a.invoice_id);
      const lockedInvoices = await repo.findInvoicesByIds(client, orgId, invoiceIds, true);
      const invoicesById = new Map(lockedInvoices.map((i) => [i.id, i]));
      const reversedIds = [];

      for (const alloc of activeAllocs) {
        const inv = invoicesById.get(alloc.invoice_id);
        const openDisputes = await repo.countOpenDisputesForInvoice(client, orgId, inv.id);
        const isWriteOff = alloc.allocation_type === 'WRITE_OFF';
        const nextInv = domain.computeInvoicePostSettlementState({
          invoice: inv,
          deltaCredited: isWriteOff ? '0.0000' : `-${formatMoney(alloc.allocated_amount)}`,
          deltaWrittenOff: isWriteOff ? `-${formatMoney(alloc.allocated_amount)}` : '0.0000',
          preserveDisputeStatus: openDisputes > 0
        });
        const updatedInv = await repo.updateInvoiceBalances(client, orgId, inv.id, {
          ...nextInv,
          actorUserId: tenantContext.userId
        });
        invoicesById.set(inv.id, updatedInv);
        reversedIds.push(alloc.id);
      }

      await repo.reverseAllocationRows(client, orgId, reversedIds, {
        reversalReason: payload.reversalReason,
        actorUserId: tenantContext.userId
      });
    }

    let reversalJournalEntryId = null;
    if (cn.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        cn.gl_journal_entry_id,
        {
          reversalPostingDate: payload.reversalDate || domain.toDateOnlyString(cn.issue_date),
          reversalReason: `Reverse ${cn.credit_number}: ${payload.reversalReason}`,
          sourceModule: 'AR',
          sourceDocumentType: 'AR_CREDIT_REVERSAL',
          sourceDocumentId: cn.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversed = await repo.transitionCreditNoteStatus(client, orgId, cn.id, {
      status: 'REVERSED',
      appliedAmount: '0.0000',
      remainingAmount: '0.0000',
      reversalJournalEntryId,
      reversedBy: tenantContext.userId,
      reversalReason: payload.reversalReason
    });

    await emitArAudit(client, tenantContext, {
      action: `AR_${cn.document_type}_REVERSED`,
      entityType: 'ar_credit_note',
      auditEntityType: cn.document_type,
      entityId: reversed.id,
      documentNumber: reversed.credit_number,
      summary: `Reversed ${cn.document_type} ${reversed.credit_number}: ${payload.reversalReason}`,
      previousState: cn,
      newState: reversed,
      context
    });

    return reversed;
  });
}

async function listDisputes({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listDisputes(client, tenantContext.organizationId, query)
  );
}

async function createDispute({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_COLLECTIONS_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const invoice = await repo.findInvoiceById(client, orgId, payload.invoiceId, true);
    if (!invoice) throw new NotFoundError('Target AR invoice was not found.');
    if (!['POSTED', 'PARTIALLY_PAID', 'DISPUTED'].includes(invoice.status)) {
      throw new BusinessRuleError(
        `Cannot open dispute on invoice ${invoice.invoice_number} in status ${invoice.status}.`
      );
    }
    if (toDecimal(payload.disputedAmount).gt(invoice.balance_due)) {
      throw new BusinessRuleError(
        `Disputed amount (${payload.disputedAmount}) exceeds open balance (${invoice.balance_due}).`
      );
    }

    const disputeNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_DISPUTE', 'ARDP');
    const created = await repo.insertDispute(client, {
      organizationId: orgId,
      customerId: invoice.customer_id,
      invoiceId: invoice.id,
      disputeNumber,
      reasonCode: payload.reasonCode,
      disputedAmount: payload.disputedAmount,
      dueFollowUpDate: payload.dueFollowUpDate || null,
      ownerUserId: payload.ownerUserId || tenantContext.userId,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    if (invoice.status !== 'DISPUTED') {
      await repo.setInvoiceDisputeStatus(client, orgId, invoice.id, 'DISPUTED');
    }

    await emitArAudit(client, tenantContext, {
      action: 'AR_DISPUTE_OPENED',
      entityType: 'ar_collection_dispute',
      auditEntityType: 'DISPUTE',
      entityId: created.id,
      documentNumber: created.dispute_number,
      summary: `Opened collection dispute ${created.dispute_number} on invoice ${invoice.invoice_number} (${created.reason_code}).`,
      newState: created,
      context
    });

    return created;
  });
}

async function updateDispute({
  pool,
  tenantContext,
  tenantCache = null,
  disputeId,
  payload,
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_COLLECTIONS_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findDisputeById(client, orgId, disputeId, true);
    if (!existing) throw new NotFoundError('Collection dispute was not found.');
    assertVersion(existing.version, payload.expectedVersion, 'AR collection dispute');

    const updated = await repo.updateDispute(client, orgId, existing.id, {
      ...payload,
      actorUserId: tenantContext.userId
    });

    const openCount = await repo.countOpenDisputesForInvoice(client, orgId, existing.invoice_id);
    if (openCount === 0) {
      const invoice = await repo.findInvoiceById(client, orgId, existing.invoice_id, true);
      if (invoice && invoice.status === 'DISPUTED') {
        const nextState = domain.computeInvoicePostSettlementState({
          invoice,
          preserveDisputeStatus: false
        });
        await repo.setInvoiceDisputeStatus(client, orgId, invoice.id, nextState.status);
      }
    }

    await emitArAudit(client, tenantContext, {
      action: 'AR_DISPUTE_UPDATED',
      entityType: 'ar_collection_dispute',
      auditEntityType: 'DISPUTE',
      entityId: updated.id,
      documentNumber: updated.dispute_number,
      summary: `Updated dispute ${updated.dispute_number} to ${updated.status}.`,
      previousState: existing,
      newState: updated,
      context
    });

    return updated;
  });
}

async function listReminders({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listReminders(client, tenantContext.organizationId, query)
  );
}

async function createReminder({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_COLLECTIONS_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const customer = await repo.findCustomerById(client, orgId, payload.customerId);
    if (!customer) throw new NotFoundError('Customer master record was not found.');

    if (payload.invoiceId) {
      const inv = await repo.findInvoiceById(client, orgId, payload.invoiceId);
      if (!inv || inv.customer_id !== payload.customerId) {
        throw new BusinessRuleError('Referenced invoice does not belong to this customer.');
      }
    }

    const openBal = await repo.queryCustomerOpenBalance(client, orgId, payload.customerId);
    const reminderNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_REMINDER', 'ARRM');

    const created = await repo.insertReminder(client, {
      organizationId: orgId,
      customerId: payload.customerId,
      invoiceId: payload.invoiceId || null,
      reminderNumber,
      reminderLevel: payload.reminderLevel,
      channel: payload.channel || 'EMAIL',
      sentTo: payload.sentTo || customer.email || null,
      outstandingSnapshot: openBal,
      status: payload.scheduledFor ? 'SCHEDULED' : 'SENT',
      scheduledFor: payload.scheduledFor || null,
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitArAudit(client, tenantContext, {
      action: 'AR_REMINDER_LOGGED',
      entityType: 'ar_collection_reminder',
      auditEntityType: 'REMINDER',
      entityId: created.id,
      documentNumber: created.reminder_number,
      summary: `Logged ${created.reminder_level} reminder ${created.reminder_number} for ${customer.name} (open balance: ${openBal}).`,
      newState: created,
      context
    });

    return created;
  });
}

async function getAgingReport({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const control = await repo.findControlSettings(client, orgId);
    const invoices = await repo.queryOpenInvoicesForAging(client, orgId, query);
    const unappliedReceipts = await repo.queryUnappliedReceipts(client, orgId, query);
    const unappliedCredits = await repo.queryUnappliedCreditNotes(client, orgId, query);

    return domain.buildArAgingReport({
      invoices,
      unappliedReceipts,
      unappliedCredits,
      asOfDate: query.asOfDate,
      bucketThresholds: control?.aging_bucket_days || [30, 60, 90]
    });
  });
}

async function getCustomerStatement({
  pool,
  tenantContext,
  tenantCache = null,
  customerId,
  query = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const customer = await repo.findCustomerById(client, orgId, customerId);
    if (!customer) throw new NotFoundError('Customer master record was not found.');
    const data = await repo.queryCustomerStatementData(client, orgId, customerId);
    return domain.buildCustomerStatement({
      customer,
      invoices: data.invoices,
      receipts: data.receipts,
      creditNotes: data.creditNotes,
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
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_RECONCILE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const control = await repo.findControlSettings(client, orgId);
    if (!control) {
      throw new BusinessRuleError(
        'AR control settings must be configured before reconciling subledger to General Ledger.'
      );
    }

    const controlAccountSummary = await accountingService.getControlAccountBalanceInTx(
      client,
      orgId,
      control.receivables_control_account_id,
      { asOfDate: query.asOfDate }
    );
    const openInvoices = await repo.queryOpenInvoicesForAging(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unappliedReceipts = await repo.queryUnappliedReceipts(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unappliedCredits = await repo.queryUnappliedCreditNotes(client, orgId, {
      asOfDate: query.asOfDate
    });
    const unpostedReferences = await repo.queryUnpostedArReferences(client, orgId);

    const report = domain.buildSubledgerToGlReconciliation({
      controlAccountSummary,
      openInvoices,
      unappliedReceipts,
      unappliedCredits,
      unpostedReferences,
      asOfDate: query.asOfDate
    });

    await emitArAudit(client, tenantContext, {
      action: 'AR_GL_RECONCILIATION_RUN',
      entityType: 'ar_control_settings',
      auditEntityType: 'RECONCILIATION',
      entityId: control.id,
      summary: `AR-to-GL reconciliation as of ${report.asOfDate}: subledger=${report.netSubledgerReceivables}, GL=${report.glControlNetBalance}, variance=${report.variance}, reconciled=${report.reconciled}.`,
      newState: report,
      context
    });

    return report;
  });
}

module.exports = {
  listCreditNotes,
  getCreditNoteById,
  createCreditNote,
  approveAndPostCreditNote,
  applyCreditNote,
  reverseCreditNote,
  listDisputes,
  createDispute,
  updateDispute,
  listReminders,
  createReminder,
  getAgingReport,
  getCustomerStatement,
  reconcileSubledgerToGl
};
