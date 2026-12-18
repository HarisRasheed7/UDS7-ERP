'use strict';

const { PERMISSIONS, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAr, emitArAudit, runWithArIdempotency } = require('./arSupport');

async function listReceipts({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listReceipts(client, tenantContext.organizationId, query)
  );
}

async function getReceiptById({ pool, tenantContext, tenantCache = null, receiptId }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const receipt = await repo.findReceiptById(client, orgId, receiptId);
    if (!receipt) throw new NotFoundError('Customer receipt was not found.');
    const allocations = await repo.listAllocationsByReceipt(client, orgId, receipt.id);
    const auditEvents = await repo.listArAuditEvents(client, orgId, {
      entityType: 'RECEIPT',
      entityId: receipt.id
    });
    return { ...receipt, allocations, auditEvents };
  });
}

async function applyReceiptAllocationsInTx(
  client,
  tenantContext,
  receipt,
  allocations,
  { allocationDate = null, idempotencyKey = null } = {},
  context = {}
) {
  if (!allocations || allocations.length === 0) {
    return { receipt, createdAllocations: [] };
  }
  const orgId = tenantContext.organizationId;
  const invoiceIds = allocations.map((a) => a.invoiceId);
  const lockedInvoices = await repo.findInvoicesByIds(client, orgId, invoiceIds, true);
  const invoicesById = new Map(lockedInvoices.map((inv) => [inv.id, inv]));

  const validated = domain.validateReceiptAllocations({
    receipt,
    allocations,
    invoicesById
  });

  const effectiveDate = allocationDate || domain.toDateOnlyString(receipt.receipt_date);
  const rate = toDecimal(receipt.exchange_rate || '1');
  const createdAllocations = [];

  for (const item of validated.items) {
    const funcAlloc = formatMoney(toDecimal(item.allocatedAmount).times(rate));
    const allocRow = await repo.insertPaymentAllocation(client, {
      organizationId: orgId,
      allocationType: 'RECEIPT',
      receiptId: receipt.id,
      invoiceId: item.invoice.id,
      customerId: receipt.customer_id,
      allocationDate: effectiveDate,
      allocatedAmount: item.allocatedAmount,
      functionalAllocatedAmount: funcAlloc,
      idempotencyKey,
      actorUserId: tenantContext.userId
    });
    createdAllocations.push(allocRow);

    const openDisputes = await repo.countOpenDisputesForInvoice(client, orgId, item.invoice.id);
    const nextInv = domain.computeInvoicePostSettlementState({
      invoice: item.invoice,
      deltaPaid: item.allocatedAmount,
      preserveDisputeStatus: openDisputes > 0
    });

    await repo.updateInvoiceBalances(client, orgId, item.invoice.id, {
      ...nextInv,
      actorUserId: tenantContext.userId
    });
  }

  const nextAllocated = addMoney(
    formatMoney(receipt.allocated_amount || '0'),
    validated.totalAllocated
  );
  const nextUnapplied = subMoney(formatMoney(receipt.total_amount), nextAllocated);
  const updatedReceipt = await repo.updateReceiptAllocationTotals(client, orgId, receipt.id, {
    allocatedAmount: nextAllocated,
    unappliedAmount: nextUnapplied,
    actorUserId: tenantContext.userId
  });

  await emitArAudit(client, tenantContext, {
    action: 'AR_RECEIPT_ALLOCATED',
    entityType: 'ar_receipt',
    auditEntityType: 'ALLOCATION',
    entityId: receipt.id,
    documentNumber: receipt.receipt_number,
    summary: `Allocated ${validated.totalAllocated} ${receipt.currency_code} from ${receipt.receipt_number} across ${createdAllocations.length} invoice(s).`,
    newState: updatedReceipt,
    outboxEventType: 'finance.ar.receipt_allocated',
    outboxPayload: {
      receiptId: receipt.id,
      totalAllocated: validated.totalAllocated,
      invoiceIds
    },
    context
  });

  return { receipt: updatedReceipt, createdAllocations };
}

async function postReceiptInTx(client, tenantContext, receipt, context = {}) {
  const orgId = tenantContext.organizationId;
  domain.assertReceiptPostable(receipt);

  const control = await repo.findControlSettings(client, orgId);
  if (!control) {
    throw new BusinessRuleError(
      'AR control settings must be configured before posting customer receipts.'
    );
  }

  let glJournalEntryId = null;
  if (control.auto_post_gl) {
    const glLines = domain.buildReceiptPostingGlLines({
      receipt,
      controlSettings: control
    });
    const postedJournal = await accountingService.postAutomatedEntryInTx(
      client,
      tenantContext,
      {
        companyId: receipt.company_id || null,
        branchId: receipt.branch_id || null,
        postingDate: domain.toDateOnlyString(receipt.receipt_date),
        sourceModule: 'AR',
        sourceDocumentType: 'AR_RECEIPT',
        sourceDocumentId: receipt.id,
        currencyCode: receipt.currency_code,
        functionalCurrency: receipt.functional_currency,
        exchangeRate: receipt.exchange_rate,
        memo: `AR Receipt ${receipt.receipt_number}`,
        lines: glLines,
        idempotencyKey: `ar-rec-post-${receipt.id}`
      },
      context
    );
    glJournalEntryId = postedJournal.id;
  }

  const posted = await repo.markReceiptPosted(client, orgId, receipt.id, {
    glJournalEntryId,
    actorUserId: tenantContext.userId
  });

  await emitArAudit(client, tenantContext, {
    action: 'AR_RECEIPT_POSTED',
    entityType: 'ar_receipt',
    auditEntityType: 'RECEIPT',
    entityId: posted.id,
    documentNumber: posted.receipt_number,
    summary: `Posted AR receipt ${posted.receipt_number} (${posted.total_amount} ${posted.currency_code}).`,
    previousState: receipt,
    newState: posted,
    outboxEventType: 'finance.ar.receipt_posted',
    outboxPayload: {
      receiptId: posted.id,
      receiptNumber: posted.receipt_number,
      customerId: posted.customer_id,
      totalAmount: posted.total_amount,
      glJournalEntryId
    },
    context
  });

  return posted;
}

async function getReceiptForBankingInTx(client, organizationId, receiptId) {
  return repo.findReceiptById(client, organizationId, receiptId);
}

async function getArControlForBankingInTx(client, organizationId) {
  return repo.findControlSettings(client, organizationId);
}

async function createReceiptInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  const { replayed, data } = await runWithArIdempotency(client, tenantContext, {
    operationScope: 'RECEIPT_CREATE',
    idempotencyKey: payload.idempotencyKey || null,
    requestPayload: {
      customerId: payload.customerId,
      receiptDate: payload.receiptDate,
      paymentMethod: payload.paymentMethod,
      totalAmount: payload.totalAmount,
      currencyCode: payload.currencyCode,
      allocations: payload.allocations || []
    },
    responseStatus: 201,
    execute: async () => {
      if (payload.idempotencyKey) {
        const existing = await repo.findReceiptByIdempotencyKey(
          client,
          orgId,
          payload.idempotencyKey
        );
        if (existing) {
          const allocations = await repo.listAllocationsByReceipt(client, orgId, existing.id);
          return { ...existing, allocations, replayed: true };
        }
      }

      const customer = await repo.findCustomerById(client, orgId, payload.customerId);
      if (!customer) throw new NotFoundError('Customer master record was not found.');

      const exchangeRate = payload.exchangeRate || '1.00000000';
      const functionalTotalAmount = formatMoney(toDecimal(payload.totalAmount).times(exchangeRate));
      const receiptNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_RECEIPT', 'ARR');

      let receipt = await repo.insertReceipt(client, {
        organizationId: orgId,
        companyId: payload.companyId || tenantContext.companyId || null,
        branchId: payload.branchId || tenantContext.branchId || null,
        customerId: payload.customerId,
        receiptNumber,
        receiptDate: payload.receiptDate,
        paymentMethod: payload.paymentMethod || 'BANK_TRANSFER',
        paymentReference: payload.paymentReference || null,
        currencyCode: payload.currencyCode || customer.currency_code || 'PKR',
        functionalCurrency:
          payload.functionalCurrency || payload.currencyCode || customer.currency_code || 'PKR',
        exchangeRate,
        totalAmount: payload.totalAmount,
        functionalTotalAmount,
        depositAccountId: payload.depositAccountId || null,
        idempotencyKey: payload.idempotencyKey || null,
        notes: payload.notes || null,
        actorUserId: tenantContext.userId
      });

      await emitArAudit(client, tenantContext, {
        action: 'AR_RECEIPT_CREATED',
        entityType: 'ar_receipt',
        auditEntityType: 'RECEIPT',
        entityId: receipt.id,
        documentNumber: receipt.receipt_number,
        summary: `Created draft AR receipt ${receipt.receipt_number} (${receipt.total_amount} ${receipt.currency_code}).`,
        newState: receipt,
        context
      });

      let createdAllocations = [];
      if (payload.autoPost !== false) {
        receipt = await postReceiptInTx(client, tenantContext, receipt, context);
        if (Array.isArray(payload.allocations) && payload.allocations.length > 0) {
          const allocRes = await applyReceiptAllocationsInTx(
            client,
            tenantContext,
            receipt,
            payload.allocations,
            {
              allocationDate: payload.receiptDate,
              idempotencyKey: payload.idempotencyKey || null
            },
            context
          );
          receipt = allocRes.receipt;
          createdAllocations = allocRes.createdAllocations;
        }
      } else if (Array.isArray(payload.allocations) && payload.allocations.length > 0) {
        throw new BusinessRuleError(
          'Allocations can only be applied when receipt autoPost is true or after posting.'
        );
      }

      return { ...receipt, allocations: createdAllocations };
    }
  });

  return replayed ? { ...data, replayed: true } : data;
}

async function createReceipt({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_RECEIPT_POST,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, (client) =>
    createReceiptInTx(client, tenantContext, payload, context)
  );
}

async function postReceipt({
  pool,
  tenantContext,
  tenantCache = null,
  receiptId,
  payload = {},
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_RECEIPT_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithArIdempotency(client, tenantContext, {
      operationScope: 'RECEIPT_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { receiptId },
      execute: async () => {
        const receipt = await repo.findReceiptById(client, orgId, receiptId, true);
        if (!receipt) throw new NotFoundError('Customer receipt was not found.');
        assertVersion(receipt.version, payload.expectedVersion, 'AR receipt');
        return postReceiptInTx(client, tenantContext, receipt, context);
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function allocateReceipt({
  pool,
  tenantContext,
  tenantCache = null,
  receiptId,
  payload,
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_RECEIPT_POST
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithArIdempotency(client, tenantContext, {
      operationScope: 'RECEIPT_ALLOCATE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        receiptId,
        allocationDate: payload.allocationDate || null,
        allocations: payload.allocations
      },
      execute: async () => {
        const receipt = await repo.findReceiptById(client, orgId, receiptId, true);
        if (!receipt) throw new NotFoundError('Customer receipt was not found.');
        assertVersion(receipt.version, payload.expectedVersion, 'AR receipt');
        if (receipt.status !== 'POSTED') {
          throw new BusinessRuleError(
            `Receipt ${receipt.receipt_number} must be POSTED before allocating payments.`
          );
        }
        const allocRes = await applyReceiptAllocationsInTx(
          client,
          tenantContext,
          receipt,
          payload.allocations,
          {
            allocationDate: payload.allocationDate || null,
            idempotencyKey: payload.idempotencyKey || null
          },
          context
        );
        return { ...allocRes.receipt, createdAllocations: allocRes.createdAllocations };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reverseReceipt({
  pool,
  tenantContext,
  tenantCache = null,
  receiptId,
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
    const receipt = await repo.findReceiptById(client, orgId, receiptId, true);
    if (!receipt) throw new NotFoundError('Customer receipt was not found.');
    assertVersion(receipt.version, payload.expectedVersion, 'AR receipt');
    domain.assertReceiptReversible(receipt);

    const activeAllocs = await repo.listAllocationsByReceipt(client, orgId, receipt.id, {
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
        const nextInv = domain.computeInvoicePostSettlementState({
          invoice: inv,
          deltaPaid: `-${formatMoney(alloc.allocated_amount)}`,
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
    if (receipt.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        receipt.gl_journal_entry_id,
        {
          reversalPostingDate:
            payload.reversalDate || domain.toDateOnlyString(receipt.receipt_date),
          reversalReason: `Reverse AR Receipt ${receipt.receipt_number}: ${payload.reversalReason}`,
          sourceModule: 'AR',
          sourceDocumentType: 'AR_RECEIPT_REVERSAL',
          sourceDocumentId: receipt.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversed = await repo.markReceiptReversed(client, orgId, receipt.id, {
      reversalJournalEntryId,
      reversalReason: payload.reversalReason,
      actorUserId: tenantContext.userId
    });

    await emitArAudit(client, tenantContext, {
      action: 'AR_RECEIPT_REVERSED',
      entityType: 'ar_receipt',
      auditEntityType: 'RECEIPT',
      entityId: reversed.id,
      documentNumber: reversed.receipt_number,
      summary: `Reversed AR receipt ${reversed.receipt_number} (${activeAllocs.length} allocation(s) unapplied).`,
      previousState: receipt,
      newState: reversed,
      outboxEventType: 'finance.ar.receipt_reversed',
      outboxPayload: {
        receiptId: reversed.id,
        unappliedAllocationsCount: activeAllocs.length,
        reversalJournalEntryId
      },
      context
    });

    return reversed;
  });
}

module.exports = {
  listReceipts,
  getReceiptById,
  getReceiptForBankingInTx,
  getArControlForBankingInTx,
  createReceiptInTx,
  createReceipt,
  postReceipt,
  allocateReceipt,
  reverseReceipt
};
