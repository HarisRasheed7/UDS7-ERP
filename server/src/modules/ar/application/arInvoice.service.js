'use strict';

const { PERMISSIONS, toDecimal, formatMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { salesService } = require('../../sales');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAr, emitArAudit, runWithArIdempotency } = require('./arSupport');

async function getControlSettings({ pool, tenantContext, tenantCache = null }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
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
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_COA_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findControlSettings(client, orgId, true);
    if (existing) {
      assertVersion(existing.version, payload.expectedVersion, 'AR control settings');
    }
    const saved = await repo.upsertControlSettings(client, orgId, {
      ...payload,
      actorUserId: tenantContext.userId
    });
    await emitArAudit(client, tenantContext, {
      action: 'AR_CONTROL_SETTINGS_SAVED',
      entityType: 'ar_control_settings',
      auditEntityType: 'CONTROL',
      entityId: saved.id,
      summary: `Configured AR control accounts (AR Control: ${saved.receivables_control_account_id}).`,
      previousState: existing,
      newState: saved,
      context
    });
    return saved;
  });
}

async function listInvoices({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listInvoices(client, tenantContext.organizationId, query)
  );
}

async function getInvoiceById({ pool, tenantContext, tenantCache = null, invoiceId }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const invoice = await repo.findInvoiceById(client, orgId, invoiceId);
    if (!invoice) throw new NotFoundError('AR invoice was not found.');
    const lines = await repo.listInvoiceLines(client, orgId, invoice.id);
    const allocations = await repo.listAllocationsByInvoice(client, orgId, invoice.id);
    const auditEvents = await repo.listArAuditEvents(client, orgId, {
      entityType: 'INVOICE',
      entityId: invoice.id
    });
    return { ...invoice, lines, allocations, auditEvents };
  });
}

async function postInvoiceInTx(client, tenantContext, invoice, lines, context = {}) {
  const orgId = tenantContext.organizationId;
  domain.assertInvoicePostable(invoice);

  const customer = await repo.findCustomerById(client, orgId, invoice.customer_id, true);
  const control = await repo.findControlSettings(client, orgId);
  if (!control) {
    throw new BusinessRuleError(
      'AR control settings must be configured before posting customer invoices.'
    );
  }

  const openBalance = await repo.queryCustomerOpenBalance(client, orgId, invoice.customer_id);
  domain.assertCustomerCreditLimit({
    customer,
    currentOpenBalance: openBalance,
    newInvoiceAmount: invoice.total_amount,
    enforceCreditLimit: control.enforce_credit_limit
  });

  let glJournalEntryId = null;
  if (control.auto_post_gl) {
    const glLines = domain.buildInvoicePostingGlLines({
      invoice,
      lines,
      controlSettings: control
    });
    const postedJournal = await accountingService.postAutomatedEntryInTx(
      client,
      tenantContext,
      {
        companyId: invoice.company_id || null,
        branchId: invoice.branch_id || null,
        postingDate: domain.toDateOnlyString(invoice.invoice_date),
        sourceModule: 'AR',
        sourceDocumentType: 'AR_INVOICE',
        sourceDocumentId: invoice.id,
        currencyCode: invoice.currency_code,
        functionalCurrency: invoice.functional_currency,
        exchangeRate: invoice.exchange_rate,
        memo: `AR Invoice ${invoice.invoice_number}`,
        lines: glLines,
        idempotencyKey: `ar-inv-post-${invoice.id}`
      },
      context
    );
    glJournalEntryId = postedJournal.id;
  }

  const posted = await repo.markInvoicePosted(client, orgId, invoice.id, {
    glJournalEntryId,
    actorUserId: tenantContext.userId
  });

  if (invoice.sales_handoff_id) {
    await salesService.markInvoicingHandoffPostedInTx(
      client,
      tenantContext,
      {
        handoffId: invoice.sales_handoff_id,
        arInvoiceReference: posted.invoice_number,
        status: 'POSTED_TO_AR'
      },
      context
    );
  }

  await emitArAudit(client, tenantContext, {
    action: 'AR_INVOICE_POSTED',
    entityType: 'ar_invoice',
    auditEntityType: 'INVOICE',
    entityId: posted.id,
    documentNumber: posted.invoice_number,
    summary: `Posted AR invoice ${posted.invoice_number} (${posted.total_amount} ${posted.currency_code}).`,
    previousState: invoice,
    newState: posted,
    outboxEventType: 'finance.ar.invoice_posted',
    outboxPayload: {
      invoiceId: posted.id,
      invoiceNumber: posted.invoice_number,
      customerId: posted.customer_id,
      totalAmount: posted.total_amount,
      glJournalEntryId
    },
    context
  });

  return { ...posted, lines };
}

async function createInvoiceInTx(client, tenantContext, payload, context = {}) {
  const orgId = tenantContext.organizationId;
  if (payload.idempotencyKey) {
    const existing = await repo.findInvoiceByIdempotencyKey(client, orgId, payload.idempotencyKey);
    if (existing) {
      const lines = await repo.listInvoiceLines(client, orgId, existing.id);
      return { ...existing, lines, replayed: true };
    }
  }

  const customer = await repo.findCustomerById(client, orgId, payload.customerId);
  if (!customer) throw new NotFoundError('Customer master record was not found.');
  if (customer.status !== 'ACTIVE') {
    throw new BusinessRuleError(`Customer "${customer.name}" is ${customer.status}.`);
  }

  const termId = payload.paymentTermId || customer.payment_term_id || null;
  const term = await repo.findPaymentTermById(client, orgId, termId);
  const dueDate = domain.computeDueDate({
    invoiceDate: payload.invoiceDate,
    explicitDueDate: payload.dueDate || null,
    dueDays: term?.due_days || 0
  });

  const calc = domain.buildCalculatedInvoiceLines(payload.lines);
  const exchangeRate = payload.exchangeRate || '1.00000000';
  const functionalTotalAmount = formatMoney(toDecimal(calc.totalAmount).times(exchangeRate));
  const invoiceNumber = await repo.allocateSequenceNumber(client, orgId, 'AR_INVOICE', 'ARI');

  const draft = await repo.insertInvoice(client, {
    organizationId: orgId,
    companyId: payload.companyId || tenantContext.companyId || null,
    branchId: payload.branchId || tenantContext.branchId || null,
    customerId: payload.customerId,
    salesOrderId: payload.salesOrderId || null,
    salesHandoffId: payload.salesHandoffId || null,
    paymentTermId: termId,
    invoiceNumber,
    invoiceDate: payload.invoiceDate,
    dueDate,
    currencyCode: payload.currencyCode || customer.currency_code || 'PKR',
    functionalCurrency:
      payload.functionalCurrency || payload.currencyCode || customer.currency_code || 'PKR',
    exchangeRate,
    subtotalAmount: calc.subtotalAmount,
    discountAmount: calc.discountAmount,
    taxAmount: calc.taxAmount,
    totalAmount: calc.totalAmount,
    functionalTotalAmount,
    idempotencyKey: payload.idempotencyKey || null,
    notes: payload.notes || null,
    actorUserId: tenantContext.userId
  });

  const lines = await repo.insertInvoiceLines(client, orgId, draft.id, calc.lines);
  await emitArAudit(client, tenantContext, {
    action: 'AR_INVOICE_CREATED',
    entityType: 'ar_invoice',
    auditEntityType: 'INVOICE',
    entityId: draft.id,
    documentNumber: draft.invoice_number,
    summary: `Created draft AR invoice ${draft.invoice_number} (${draft.total_amount} ${draft.currency_code}).`,
    newState: draft,
    context
  });

  if (payload.autoPost) {
    return postInvoiceInTx(client, tenantContext, draft, lines, context);
  }
  return { ...draft, lines };
}

async function createInvoice({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_INVOICE_MANAGE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    createInvoiceInTx(client, tenantContext, payload, context)
  );
}

async function createInvoiceFromSalesHandoff({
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
    permissionCode: PERMISSIONS.FINANCE_AR_INVOICE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const existing = await repo.findInvoiceByHandoffId(client, orgId, payload.handoffId);
    if (existing) {
      const lines = await repo.listInvoiceLines(client, orgId, existing.id);
      return { ...existing, lines, replayed: true };
    }

    const handoff = await salesService.getInvoicingHandoffInTx(client, orgId, payload.handoffId, {
      forUpdate: true
    });
    if (!handoff) {
      throw new NotFoundError('Sales invoicing handoff was not found.');
    }
    if (handoff.handoffType !== 'INVOICE_SALE') {
      throw new BusinessRuleError(
        `Handoff ${handoff.handoffNumber} has type ${handoff.handoffType}; expected INVOICE_SALE.`
      );
    }
    if (handoff.status === 'CANCELLED') {
      throw new BusinessRuleError(`Handoff ${handoff.handoffNumber} is CANCELLED.`);
    }

    const hp = handoff.invoicingPayload || {};
    const rawLines =
      Array.isArray(hp.lines) && hp.lines.length > 0
        ? hp.lines.map((l) => ({
            productId: l.productId || null,
            description: l.productName || l.description || `Sales Handoff ${handoff.handoffNumber}`,
            quantity: l.quantity || '1.0000',
            unitPrice: l.unitPrice || '0.0000',
            discountAmount: l.lineDiscountAmount || l.discountAmount || '0.0000',
            taxAmount: l.lineTaxAmount || l.taxAmount || '0.0000'
          }))
        : [
            {
              description: `Sales Delivery Handoff ${handoff.handoffNumber}`,
              quantity: '1.0000',
              unitPrice: handoff.netAmount,
              discountAmount: '0.0000',
              taxAmount: handoff.taxAmount || '0.0000'
            }
          ];

    return createInvoiceInTx(
      client,
      tenantContext,
      {
        companyId: handoff.companyId || null,
        branchId: handoff.branchId || null,
        customerId: handoff.customerId,
        salesOrderId: handoff.salesOrderId,
        salesHandoffId: handoff.id,
        paymentTermId: payload.paymentTermId || null,
        invoiceDate: payload.invoiceDate || new Date().toISOString().slice(0, 10),
        dueDate: payload.dueDate || undefined,
        currencyCode: handoff.currencyCode || 'PKR',
        exchangeRate: String(handoff.exchangeRate || '1.00000000'),
        notes: payload.notes || `Converted from sales handoff ${handoff.handoffNumber}`,
        lines: rawLines,
        autoPost: payload.autoPost ?? true,
        idempotencyKey: payload.idempotencyKey || `handoff-${handoff.id}`
      },
      context
    );
  });
}

async function postInvoice({
  pool,
  tenantContext,
  tenantCache = null,
  invoiceId,
  payload = {},
  context = {}
}) {
  await authorizeAr({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AR_INVOICE_MANAGE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { data } = await runWithArIdempotency(client, tenantContext, {
      operationScope: 'INVOICE_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { invoiceId },
      execute: async () => {
        const invoice = await repo.findInvoiceById(client, orgId, invoiceId, true);
        if (!invoice) throw new NotFoundError('AR invoice was not found.');
        assertVersion(invoice.version, payload.expectedVersion, 'AR invoice');
        const lines = await repo.listInvoiceLines(client, orgId, invoice.id);
        return postInvoiceInTx(client, tenantContext, invoice, lines, context);
      }
    });
    return data;
  });
}

async function voidInvoice({
  pool,
  tenantContext,
  tenantCache = null,
  invoiceId,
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
    const invoice = await repo.findInvoiceById(client, orgId, invoiceId, true);
    if (!invoice) throw new NotFoundError('AR invoice was not found.');
    assertVersion(invoice.version, payload.expectedVersion, 'AR invoice');
    domain.assertInvoiceVoidable(invoice);

    let reversalJournalEntryId = null;
    if (invoice.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        invoice.gl_journal_entry_id,
        {
          reversalPostingDate:
            payload.reversalDate || domain.toDateOnlyString(invoice.invoice_date),
          reversalReason: `Void AR Invoice ${invoice.invoice_number}: ${payload.voidReason}`,
          sourceModule: 'AR',
          sourceDocumentType: 'AR_INVOICE_VOID',
          sourceDocumentId: invoice.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const voided = await repo.markInvoiceVoided(client, orgId, invoice.id, {
      reversalJournalEntryId,
      voidReason: payload.voidReason,
      actorUserId: tenantContext.userId
    });

    await emitArAudit(client, tenantContext, {
      action: 'AR_INVOICE_VOIDED',
      entityType: 'ar_invoice',
      auditEntityType: 'INVOICE',
      entityId: voided.id,
      documentNumber: voided.invoice_number,
      summary: `Voided AR invoice ${voided.invoice_number}: ${payload.voidReason}`,
      previousState: invoice,
      newState: voided,
      outboxEventType: 'finance.ar.invoice_voided',
      outboxPayload: { invoiceId: voided.id, reversalJournalEntryId },
      context
    });

    return voided;
  });
}

module.exports = {
  getControlSettings,
  upsertControlSettings,
  listInvoices,
  getInvoiceById,
  createInvoice,
  createInvoiceFromSalesHandoff,
  postInvoice,
  voidInvoice
};
