'use strict';

const { PERMISSIONS, toDecimal, formatMoney, addMoney, subMoney } = require('@platform/shared');
const { withTenantTransaction } = require('../../../database');
const { BusinessRuleError, NotFoundError } = require('../../../utils/errors');
const { accountingService } = require('../../accounting');
const { suppliersService } = require('../../suppliers');
const domain = require('../domain');
const repo = require('../infrastructure/repositories');
const { assertVersion, authorizeAp, emitApAudit, runWithApIdempotency } = require('./apSupport');

async function listPaymentSchedules({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPaymentSchedules(client, tenantContext.organizationId, query)
  );
}

async function createPaymentSchedule({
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
    permissionCode: PERMISSIONS.FINANCE_AP_PAYMENT_CREATE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const bill = await repo.findBillById(client, orgId, payload.billId, true);
    if (!bill) throw new NotFoundError('Supplier bill was not found.');
    if (!['PENDING_APPROVAL', 'APPROVED', 'POSTED', 'PARTIALLY_PAID'].includes(bill.status)) {
      throw new BusinessRuleError(
        `Cannot create payment schedule for bill ${bill.bill_number} in status ${bill.status}.`
      );
    }

    const installmentNumber = await repo.getNextScheduleInstallmentNumber(client, orgId, bill.id);
    const created = await repo.insertPaymentSchedule(client, {
      organizationId: orgId,
      billId: bill.id,
      supplierId: bill.supplier_id,
      installmentNumber,
      scheduledDate: payload.scheduledDate,
      scheduledAmount: payload.scheduledAmount,
      status: bill.payment_hold ? 'ON_HOLD' : 'SCHEDULED',
      notes: payload.notes || null,
      actorUserId: tenantContext.userId
    });

    await emitApAudit(client, tenantContext, {
      action: 'AP_PAYMENT_SCHEDULE_CREATED',
      entityType: 'ap_payment_schedule',
      auditEntityType: 'SCHEDULE',
      entityId: created.id,
      documentNumber: bill.bill_number,
      summary: `Scheduled installment #${created.installment_number} of ${created.scheduled_amount} for bill ${bill.bill_number} on ${payload.scheduledDate}.`,
      newState: created,
      context
    });

    return created;
  });
}

async function listPayments({ pool, tenantContext, tenantCache = null, query = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, (client) =>
    repo.listPayments(client, tenantContext.organizationId, query)
  );
}

async function getPaymentById({ pool, tenantContext, tenantCache = null, paymentId }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_VIEW
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const payment = await repo.findPaymentById(client, orgId, paymentId);
    if (!payment) throw new NotFoundError('Supplier payment was not found.');
    const allocations = await repo.listAllocationsByPayment(client, orgId, payment.id);
    const auditEvents = await repo.listApAuditEvents(client, orgId, {
      entityType: 'PAYMENT',
      entityId: payment.id
    });
    return { ...payment, allocations, auditEvents };
  });
}

async function applyPaymentAllocationsInTx(
  client,
  tenantContext,
  payment,
  allocations,
  { allocationDate = null, idempotencyKey = null } = {},
  context = {}
) {
  if (!allocations || allocations.length === 0) {
    return { payment, createdAllocations: [] };
  }
  const orgId = tenantContext.organizationId;
  const billIds = allocations.map((a) => a.billId);
  const lockedBills = await repo.findBillsByIds(client, orgId, billIds, true);
  const billsById = new Map(lockedBills.map((b) => [b.id, b]));

  const validated = domain.validatePaymentAllocations({
    payment,
    allocations,
    billsById
  });

  const effectiveDate = allocationDate || domain.toDateOnlyString(payment.payment_date);
  const rate = toDecimal(payment.exchange_rate || '1');
  const createdAllocations = [];

  for (const item of validated.items) {
    const funcAlloc = formatMoney(toDecimal(item.allocatedAmount).times(rate));
    const allocRow = await repo.insertPaymentAllocation(client, {
      organizationId: orgId,
      allocationType: 'PAYMENT',
      paymentId: payment.id,
      billId: item.bill.id,
      supplierId: payment.supplier_id,
      allocationDate: effectiveDate,
      allocatedAmount: item.allocatedAmount,
      functionalAllocatedAmount: funcAlloc,
      idempotencyKey,
      actorUserId: tenantContext.userId
    });
    createdAllocations.push(allocRow);

    const nextBill = domain.computeBillPostSettlementState({
      bill: item.bill,
      deltaPaid: item.allocatedAmount
    });
    await repo.updateBillBalances(client, orgId, item.bill.id, {
      ...nextBill,
      actorUserId: tenantContext.userId
    });
  }

  const nextAllocated = addMoney(
    formatMoney(payment.allocated_amount || '0'),
    validated.totalAllocated
  );
  const nextUnapplied = subMoney(formatMoney(payment.total_amount), nextAllocated);
  const updatedPayment = await repo.updatePaymentAllocationTotals(client, orgId, payment.id, {
    allocatedAmount: nextAllocated,
    unappliedAmount: nextUnapplied,
    actorUserId: tenantContext.userId
  });

  await emitApAudit(client, tenantContext, {
    action: 'AP_PAYMENT_ALLOCATED',
    entityType: 'ap_payment',
    auditEntityType: 'ALLOCATION',
    entityId: payment.id,
    documentNumber: payment.payment_number,
    summary: `Allocated ${validated.totalAllocated} ${payment.currency_code} from ${payment.payment_number} across ${createdAllocations.length} bill(s).`,
    newState: updatedPayment,
    outboxEventType: 'finance.ap.payment_allocated',
    outboxPayload: {
      paymentId: payment.id,
      totalAllocated: validated.totalAllocated,
      billIds
    },
    context
  });

  return { payment: updatedPayment, createdAllocations };
}

async function createPayment({ pool, tenantContext, tenantCache = null, payload, context = {} }) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_PAYMENT_CREATE,
    companyId: payload.companyId,
    branchId: payload.branchId
  });

  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'PAYMENT_CREATE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        supplierId: payload.supplierId,
        paymentDate: payload.paymentDate,
        paymentMethod: payload.paymentMethod,
        totalAmount: payload.totalAmount,
        currencyCode: payload.currencyCode
      },
      responseStatus: 201,
      execute: async () => {
        if (payload.idempotencyKey) {
          const existing = await repo.findPaymentByIdempotencyKey(
            client,
            orgId,
            payload.idempotencyKey
          );
          if (existing) {
            return { ...existing, replayed: true };
          }
        }

        const { supplier, governance } = await suppliersService.getSupplierApProfileInTx(
          client,
          orgId,
          payload.supplierId
        );
        domain.assertSupplierPaymentEligible({ supplier, governance });

        const exchangeRate = payload.exchangeRate || '1.00000000';
        const functionalTotalAmount = formatMoney(
          toDecimal(payload.totalAmount).times(exchangeRate)
        );
        const paymentNumber = await repo.allocateSequenceNumber(client, orgId, 'AP_PAYMENT', 'APP');
        const initialStatus = payload.submitForApproval === false ? 'DRAFT' : 'PENDING_APPROVAL';

        const created = await repo.insertPayment(client, {
          organizationId: orgId,
          companyId: payload.companyId || tenantContext.companyId || null,
          branchId: payload.branchId || tenantContext.branchId || null,
          supplierId: payload.supplierId,
          paymentNumber,
          paymentDate: payload.paymentDate,
          paymentMethod: payload.paymentMethod || 'BANK_TRANSFER',
          paymentReference: payload.paymentReference || null,
          currencyCode: payload.currencyCode || supplier.currency_code || 'PKR',
          functionalCurrency:
            payload.functionalCurrency || payload.currencyCode || supplier.currency_code || 'PKR',
          exchangeRate,
          totalAmount: payload.totalAmount,
          functionalTotalAmount,
          paymentAccountId: payload.paymentAccountId || null,
          status: initialStatus,
          idempotencyKey: payload.idempotencyKey || null,
          notes: payload.notes || null,
          actorUserId: tenantContext.userId
        });

        await emitApAudit(client, tenantContext, {
          action: 'AP_PAYMENT_CREATED',
          entityType: 'ap_payment',
          auditEntityType: 'PAYMENT',
          entityId: created.id,
          documentNumber: created.payment_number,
          summary: `Prepared AP payment ${created.payment_number} (${created.total_amount} ${created.currency_code}) [${created.status}].`,
          newState: created,
          context
        });

        return created;
      }
    });

    return replayed ? { ...data, replayed: true } : data;
  });
}

async function approveAndPostPayment({
  pool,
  tenantContext,
  tenantCache = null,
  paymentId,
  payload = {},
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_PAYMENT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'PAYMENT_APPROVE_POST',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: { paymentId, allocations: payload.allocations || [] },
      execute: async () => {
        const payment = await repo.findPaymentById(client, orgId, paymentId, true);
        if (!payment) throw new NotFoundError('Supplier payment was not found.');
        assertVersion(payment.version, payload.expectedVersion, 'AP payment');
        domain.assertPaymentTransitionAllowed(
          payment,
          ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'],
          'approve and post'
        );

        domain.assertPaymentMakerCheckerSoD({
          actorUserId: tenantContext.userId,
          creatorUserId: payment.created_by
        });

        const { supplier, governance } = await suppliersService.getSupplierApProfileInTx(
          client,
          orgId,
          payment.supplier_id
        );
        domain.assertSupplierPaymentEligible({ supplier, governance });

        const control = await repo.findControlSettings(client, orgId);
        if (!control) {
          throw new BusinessRuleError(
            'AP control settings must be configured before posting supplier payments.'
          );
        }

        let glJournalEntryId = null;
        if (control.auto_post_gl) {
          const glLines = domain.buildPaymentPostingGlLines({
            payment,
            controlSettings: control
          });
          const postedJournal = await accountingService.postAutomatedEntryInTx(
            client,
            tenantContext,
            {
              companyId: payment.company_id || null,
              branchId: payment.branch_id || null,
              postingDate: domain.toDateOnlyString(payment.payment_date),
              sourceModule: 'AP',
              sourceDocumentType: 'AP_PAYMENT',
              sourceDocumentId: payment.id,
              currencyCode: payment.currency_code,
              functionalCurrency: payment.functional_currency,
              exchangeRate: payment.exchange_rate,
              memo: `AP Payment ${payment.payment_number}`,
              lines: glLines,
              idempotencyKey: `ap-pay-post-${payment.id}`
            },
            context
          );
          glJournalEntryId = postedJournal.id;
        }

        let posted = await repo.markPaymentApprovedAndPosted(client, orgId, payment.id, {
          glJournalEntryId,
          actorUserId: tenantContext.userId
        });

        await emitApAudit(client, tenantContext, {
          action: 'AP_PAYMENT_POSTED',
          entityType: 'ap_payment',
          auditEntityType: 'PAYMENT',
          entityId: posted.id,
          documentNumber: posted.payment_number,
          summary: `Approved and posted AP payment ${posted.payment_number} (${posted.total_amount} ${posted.currency_code}).`,
          previousState: payment,
          newState: posted,
          outboxEventType: 'finance.ap.payment_posted',
          outboxPayload: {
            paymentId: posted.id,
            paymentNumber: posted.payment_number,
            supplierId: posted.supplier_id,
            totalAmount: posted.total_amount,
            glJournalEntryId
          },
          context
        });

        let createdAllocations = [];
        if (Array.isArray(payload.allocations) && payload.allocations.length > 0) {
          const allocRes = await applyPaymentAllocationsInTx(
            client,
            tenantContext,
            posted,
            payload.allocations,
            {
              allocationDate: domain.toDateOnlyString(posted.payment_date),
              idempotencyKey: payload.idempotencyKey || `ap-pay-autoalloc-${posted.id}`
            },
            context
          );
          posted = allocRes.payment;
          createdAllocations = allocRes.createdAllocations;
        }

        return { ...posted, allocations: createdAllocations };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function allocatePayment({
  pool,
  tenantContext,
  tenantCache = null,
  paymentId,
  payload,
  context = {}
}) {
  await authorizeAp({
    pool,
    tenantContext,
    tenantCache,
    permissionCode: PERMISSIONS.FINANCE_AP_PAYMENT_APPROVE
  });
  return withTenantTransaction(pool, tenantContext, async (client) => {
    const orgId = tenantContext.organizationId;
    const { replayed, data } = await runWithApIdempotency(client, tenantContext, {
      operationScope: 'PAYMENT_ALLOCATE',
      idempotencyKey: payload.idempotencyKey || null,
      requestPayload: {
        paymentId,
        allocationDate: payload.allocationDate || null,
        allocations: payload.allocations
      },
      execute: async () => {
        const payment = await repo.findPaymentById(client, orgId, paymentId, true);
        if (!payment) throw new NotFoundError('Supplier payment was not found.');
        assertVersion(payment.version, payload.expectedVersion, 'AP payment');
        domain.assertPaymentTransitionAllowed(payment, ['POSTED'], 'allocate');

        const allocRes = await applyPaymentAllocationsInTx(
          client,
          tenantContext,
          payment,
          payload.allocations,
          {
            allocationDate: payload.allocationDate || null,
            idempotencyKey: payload.idempotencyKey || null
          },
          context
        );
        return { ...allocRes.payment, createdAllocations: allocRes.createdAllocations };
      }
    });
    return replayed ? { ...data, replayed: true } : data;
  });
}

async function reversePayment({
  pool,
  tenantContext,
  tenantCache = null,
  paymentId,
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
    const payment = await repo.findPaymentById(client, orgId, paymentId, true);
    if (!payment) throw new NotFoundError('Supplier payment was not found.');
    assertVersion(payment.version, payload.expectedVersion, 'AP payment');
    domain.assertPaymentTransitionAllowed(payment, ['POSTED'], 'reverse');

    const activeAllocs = await repo.listAllocationsByPayment(client, orgId, payment.id, {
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
          deltaPaid: `-${formatMoney(alloc.allocated_amount)}`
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
    if (payment.gl_journal_entry_id) {
      const rev = await accountingService.reverseJournalInTx(
        client,
        tenantContext,
        payment.gl_journal_entry_id,
        {
          reversalPostingDate:
            payload.reversalDate || domain.toDateOnlyString(payment.payment_date),
          reversalReason: `Reverse AP Payment ${payment.payment_number}: ${payload.reversalReason}`,
          sourceModule: 'AP',
          sourceDocumentType: 'AP_PAYMENT_REVERSAL',
          sourceDocumentId: payment.id
        },
        context
      );
      reversalJournalEntryId = rev.reversalEntry.id;
    }

    const reversed = await repo.markPaymentReversed(client, orgId, payment.id, {
      reversalJournalEntryId,
      reversalReason: payload.reversalReason,
      actorUserId: tenantContext.userId
    });

    await emitApAudit(client, tenantContext, {
      action: 'AP_PAYMENT_REVERSED',
      entityType: 'ap_payment',
      auditEntityType: 'PAYMENT',
      entityId: reversed.id,
      documentNumber: reversed.payment_number,
      summary: `Reversed AP payment ${reversed.payment_number} (${activeAllocs.length} allocation(s) unapplied).`,
      previousState: payment,
      newState: reversed,
      outboxEventType: 'finance.ap.payment_reversed',
      outboxPayload: {
        paymentId: reversed.id,
        unappliedAllocationsCount: activeAllocs.length,
        reversalJournalEntryId
      },
      context
    });

    return reversed;
  });
}

async function getPaymentForBankingInTx(client, organizationId, paymentId) {
  return repo.findPaymentById(client, organizationId, paymentId);
}

async function getApControlForBankingInTx(client, organizationId) {
  return repo.findControlSettings(client, organizationId);
}

module.exports = {
  listPaymentSchedules,
  createPaymentSchedule,
  listPayments,
  getPaymentById,
  getPaymentForBankingInTx,
  getApControlForBankingInTx,
  createPayment,
  approveAndPostPayment,
  allocatePayment,
  reversePayment
};
