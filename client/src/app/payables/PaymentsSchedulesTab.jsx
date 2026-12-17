'use client';

import { useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextInput
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { apService } from '../../services';
import styles from './payables.module.css';

const { PERMISSIONS } = shared;

function paymentVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
    case 'PAID':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'DRAFT':
    case 'SCHEDULED':
    case 'PARTIAL':
      return 'warning';
    case 'REVERSED':
    case 'ON_HOLD':
    case 'CANCELLED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function PaymentsSchedulesTab({
  tenantContext,
  suppliers = [],
  bills = [],
  schedules = [],
  payments = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [schedForm, setSchedForm] = useState({
    billId: '',
    scheduledDate: new Date().toISOString().slice(0, 10),
    scheduledAmount: '200.0000',
    notes: ''
  });

  const [payForm, setPayForm] = useState({
    supplierId: '',
    paymentDate: new Date().toISOString().slice(0, 10),
    paymentMethod: 'BANK_TRANSFER',
    paymentReference: '',
    totalAmount: '250.0000'
  });

  const [allocForm, setAllocForm] = useState({
    paymentId: '',
    billId: '',
    allocatedAmount: '100.0000'
  });

  const handleCreateSchedule = async (e) => {
    e.preventDefault();
    if (!schedForm.billId) {
      notify.error('Select a supplier bill to schedule payment.');
      return;
    }
    setBusy(true);
    try {
      await apService.createPaymentSchedule(tenantContext, schedForm);
      notify.success('Payment schedule created');
      setSchedForm((p) => ({ ...p, billId: '', notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create payment schedule');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePayment = async (e) => {
    e.preventDefault();
    if (!payForm.supplierId) {
      notify.error('Select a supplier for the payment.');
      return;
    }
    setBusy(true);
    try {
      const idempotencyKey = `ui-ap-pay-${payForm.supplierId}-${Date.now()}`;
      const created = await apService.createPayment(tenantContext, {
        ...payForm,
        paymentReference: payForm.paymentReference || null,
        submitForApproval: true,
        idempotencyKey
      });
      notify.success(`Payment ${created.payment_number} submitted for SoD approval`);
      setPayForm((p) => ({ ...p, paymentReference: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to prepare supplier payment');
    } finally {
      setBusy(false);
    }
  };

  const handleApprovePayment = async (p) => {
    setBusy(true);
    try {
      await apService.approveAndPostPayment(tenantContext, p.id, {
        expectedVersion: p.version
      });
      notify.success(`Approved & posted payment ${p.payment_number} to General Ledger`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Payment approval blocked');
    } finally {
      setBusy(false);
    }
  };

  const handleAllocatePayment = async (e) => {
    e.preventDefault();
    if (!allocForm.paymentId || !allocForm.billId) {
      notify.error('Select both a posted payment and an open unheld bill.');
      return;
    }
    const targetPay = payments.find((p) => p.id === allocForm.paymentId);
    setBusy(true);
    try {
      await apService.allocatePayment(tenantContext, allocForm.paymentId, {
        expectedVersion: targetPay?.version,
        allocations: [
          {
            billId: allocForm.billId,
            allocatedAmount: allocForm.allocatedAmount
          }
        ]
      });
      notify.success('Supplier payment allocation applied');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Payment allocation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleReversePayment = async (p) => {
    setBusy(true);
    try {
      await apService.reversePayment(tenantContext, p.id, {
        reversalReason: 'Reversed from AP Payments console',
        expectedVersion: p.version
      });
      notify.success(`Reversed payment ${p.payment_number} and unapplied allocations`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to reverse payment');
    } finally {
      setBusy(false);
    }
  };

  const unappliedPayments = payments.filter(
    (p) => p.status === 'POSTED' && Number(p.unapplied_amount) > 0
  );
  const selectedPayment = payments.find((p) => p.id === allocForm.paymentId);
  const allocatableBills = bills.filter(
    (b) =>
      ['POSTED', 'PARTIALLY_PAID'].includes(b.status) &&
      !b.payment_hold &&
      Number(b.balance_due) > 0 &&
      (!selectedPayment || b.supplier_id === selectedPayment.supplier_id)
  );

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_PAYMENT_CREATE]}>
        <form className={styles.panelCard} onSubmit={handleCreateSchedule}>
          <h3 className={styles.panelTitle}>Schedule Bill Installment</h3>
          <div className={styles.formGrid}>
            <FormField label="Supplier Bill" required>
              <SelectInput
                value={schedForm.billId}
                onChange={(e) => setSchedForm((p) => ({ ...p, billId: e.target.value }))}
              >
                <option value="">Select Supplier Bill...</option>
                {bills
                  .filter((b) => !['VOIDED', 'PAID'].includes(b.status))
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bill_number} — {b.supplier_name} (Due: {b.balance_due})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
            <FormField label="Scheduled Date" required>
              <TextInput
                type="date"
                value={schedForm.scheduledDate}
                onChange={(e) => setSchedForm((p) => ({ ...p, scheduledDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Scheduled Amount" required>
              <TextInput
                value={schedForm.scheduledAmount}
                onChange={(e) => setSchedForm((p) => ({ ...p, scheduledAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Notes">
              <TextInput
                value={schedForm.notes}
                onChange={(e) => setSchedForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="secondary" disabled={busy}>
              Add Payment Schedule
            </Button>
          </div>
        </form>

        <form className={styles.panelCard} onSubmit={handleCreatePayment}>
          <h3 className={styles.panelTitle}>Prepare Supplier Payment (SoD Maker-Checker)</h3>
          <div className={styles.formGrid}>
            <FormField label="Supplier" required>
              <SelectInput
                value={payForm.supplierId}
                onChange={(e) => setPayForm((p) => ({ ...p, supplierId: e.target.value }))}
              >
                <option value="">Select Supplier...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.supplier_code} — {s.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Payment Date" required>
              <TextInput
                type="date"
                value={payForm.paymentDate}
                onChange={(e) => setPayForm((p) => ({ ...p, paymentDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Payment Method" required>
              <SelectInput
                value={payForm.paymentMethod}
                onChange={(e) => setPayForm((p) => ({ ...p, paymentMethod: e.target.value }))}
              >
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="ACH">ACH</option>
                <option value="WIRE">Wire</option>
                <option value="CHECK">Check</option>
                <option value="CARD">Card</option>
                <option value="CASH">Cash</option>
              </SelectInput>
            </FormField>
            <FormField label="Amount Paid" required>
              <TextInput
                value={payForm.totalAmount}
                onChange={(e) => setPayForm((p) => ({ ...p, totalAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Payment Reference">
              <TextInput
                value={payForm.paymentReference}
                onChange={(e) => setPayForm((p) => ({ ...p, paymentReference: e.target.value }))}
                placeholder="WIRE-REF / CHECK-#"
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Submit Payment for Approval
            </Button>
          </div>
        </form>
      </PermissionGate>

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_PAYMENT_APPROVE]}>
        <form className={styles.panelCard} onSubmit={handleAllocatePayment}>
          <h3 className={styles.panelTitle}>Allocate Posted Payment to Open Supplier Bill</h3>
          <div className={styles.formGrid}>
            <FormField label="Unapplied Payment" required>
              <SelectInput
                value={allocForm.paymentId}
                onChange={(e) =>
                  setAllocForm((p) => ({ ...p, paymentId: e.target.value, billId: '' }))
                }
              >
                <option value="">Select Unapplied Payment...</option>
                {unappliedPayments.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.payment_number} — {p.supplier_name} (Unapplied: {p.unapplied_amount})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Target Open Unheld Bill" required>
              <SelectInput
                value={allocForm.billId}
                onChange={(e) => setAllocForm((p) => ({ ...p, billId: e.target.value }))}
              >
                <option value="">Select Open Bill...</option>
                {allocatableBills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.bill_number} (Bal: {b.balance_due})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Allocation Amount" required>
              <TextInput
                value={allocForm.allocatedAmount}
                onChange={(e) => setAllocForm((p) => ({ ...p, allocatedAmount: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="secondary" disabled={busy}>
              Apply Allocation
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Supplier Payments ({payments.length})</h3>
        {payments.length === 0 ? (
          <EmptyState
            title="No supplier payments recorded"
            description="Prepare a supplier payment above for Checker approval and GL posting."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'payment_number', header: 'Payment #' },
              { key: 'supplier_name', header: 'Supplier' },
              {
                key: 'payment_date',
                header: 'Date',
                render: (p) => String(p.payment_date).slice(0, 10)
              },
              { key: 'payment_method', header: 'Method' },
              { key: 'total_amount', header: 'Total' },
              { key: 'allocated_amount', header: 'Allocated' },
              { key: 'unapplied_amount', header: 'Unapplied' },
              {
                key: 'status',
                header: 'Status',
                render: (p) => <StatusBadge label={p.status} variant={paymentVariant(p.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (p) => (
                  <div className={styles.actionRow}>
                    {['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(p.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_PAYMENT_APPROVE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => handleApprovePayment(p)}
                        >
                          Approve & Post
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {p.status === 'POSTED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_REVERSE]}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleReversePayment(p)}
                        >
                          Reverse
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={payments}
            rowKey={(p) => p.id}
          />
        )}
      </div>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Payment Schedules ({schedules.length})</h3>
        {schedules.length === 0 ? (
          <EmptyState
            title="No payment schedules"
            description="Schedule installment due dates on open supplier bills above."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'bill_number', header: 'Bill #' },
              { key: 'supplier_name', header: 'Supplier' },
              { key: 'installment_number', header: 'Installment' },
              {
                key: 'scheduled_date',
                header: 'Scheduled Date',
                render: (s) => String(s.scheduled_date).slice(0, 10)
              },
              { key: 'scheduled_amount', header: 'Scheduled Amount' },
              {
                key: 'status',
                header: 'Status',
                render: (s) => <StatusBadge label={s.status} variant={paymentVariant(s.status)} />
              }
            ]}
            rows={schedules}
            rowKey={(s) => s.id}
          />
        )}
      </div>
    </div>
  );
}
