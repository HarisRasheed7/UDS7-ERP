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
import { arService } from '../../services';
import styles from './receivables.module.css';

const { PERMISSIONS } = shared;

function receiptVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
      return 'success';
    case 'DRAFT':
      return 'warning';
    case 'REVERSED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function ReceiptsAllocationsTab({
  tenantContext,
  customers = [],
  invoices = [],
  receipts = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [recForm, setRecForm] = useState({
    customerId: '',
    receiptDate: new Date().toISOString().slice(0, 10),
    paymentMethod: 'BANK_TRANSFER',
    paymentReference: '',
    totalAmount: '250.0000',
    invoiceId: ''
  });

  const [allocForm, setAllocForm] = useState({
    receiptId: '',
    invoiceId: '',
    allocatedAmount: '100.0000'
  });

  const handleCreateReceipt = async (e) => {
    e.preventDefault();
    if (!recForm.customerId) {
      notify.error('Select a customer for the receipt.');
      return;
    }
    setBusy(true);
    try {
      const idempotencyKey = `ui-rec-${recForm.customerId}-${Date.now()}`;
      const allocations = recForm.invoiceId
        ? [{ invoiceId: recForm.invoiceId, allocatedAmount: recForm.totalAmount }]
        : [];
      const created = await arService.createReceipt(tenantContext, {
        customerId: recForm.customerId,
        receiptDate: recForm.receiptDate,
        paymentMethod: recForm.paymentMethod,
        paymentReference: recForm.paymentReference || null,
        totalAmount: recForm.totalAmount,
        allocations,
        autoPost: true,
        idempotencyKey
      });
      notify.success(`Receipt ${created.receipt_number} posted cleanly`);
      setRecForm((p) => ({ ...p, paymentReference: '', invoiceId: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to record receipt');
    } finally {
      setBusy(false);
    }
  };

  const handleAllocateReceipt = async (e) => {
    e.preventDefault();
    if (!allocForm.receiptId || !allocForm.invoiceId) {
      notify.error('Select both a posted receipt with unapplied balance and an open invoice.');
      return;
    }
    const targetReceipt = receipts.find((r) => r.id === allocForm.receiptId);
    setBusy(true);
    try {
      await arService.allocateReceipt(tenantContext, allocForm.receiptId, {
        expectedVersion: targetReceipt?.version,
        allocations: [
          {
            invoiceId: allocForm.invoiceId,
            allocatedAmount: allocForm.allocatedAmount
          }
        ]
      });
      notify.success('Payment allocation applied');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Allocation failed');
    } finally {
      setBusy(false);
    }
  };

  const handleReverseReceipt = async (receipt) => {
    setBusy(true);
    try {
      await arService.reverseReceipt(tenantContext, receipt.id, {
        reversalReason: 'Reversed from AR Receipts console',
        expectedVersion: receipt.version
      });
      notify.success(`Reversed receipt ${receipt.receipt_number} and unapplied allocations`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to reverse receipt');
    } finally {
      setBusy(false);
    }
  };

  const unappliedReceipts = receipts.filter(
    (r) => r.status === 'POSTED' && Number(r.unapplied_amount) > 0
  );
  const selectedReceipt = receipts.find((r) => r.id === allocForm.receiptId);
  const allocatableInvoices = invoices.filter(
    (i) =>
      ['POSTED', 'PARTIALLY_PAID', 'DISPUTED'].includes(i.status) &&
      Number(i.balance_due) > 0 &&
      (!selectedReceipt || i.customer_id === selectedReceipt.customer_id)
  );

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_RECEIPT_POST]}>
        <form className={styles.panelCard} onSubmit={handleCreateReceipt}>
          <h3 className={styles.panelTitle}>Record Idempotent Customer Receipt</h3>
          <div className={styles.formGrid}>
            <FormField label="Customer" required>
              <SelectInput
                value={recForm.customerId}
                onChange={(e) =>
                  setRecForm((p) => ({ ...p, customerId: e.target.value, invoiceId: '' }))
                }
              >
                <option value="">Select Customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Receipt Date" required>
              <TextInput
                type="date"
                value={recForm.receiptDate}
                onChange={(e) => setRecForm((p) => ({ ...p, receiptDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Payment Method" required>
              <SelectInput
                value={recForm.paymentMethod}
                onChange={(e) => setRecForm((p) => ({ ...p, paymentMethod: e.target.value }))}
              >
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="ACH">ACH</option>
                <option value="WIRE">Wire</option>
                <option value="CHECK">Check</option>
                <option value="CARD">Card</option>
                <option value="CASH">Cash</option>
              </SelectInput>
            </FormField>
            <FormField label="Amount Received" required>
              <TextInput
                value={recForm.totalAmount}
                onChange={(e) => setRecForm((p) => ({ ...p, totalAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Payment Reference">
              <TextInput
                value={recForm.paymentReference}
                onChange={(e) => setRecForm((p) => ({ ...p, paymentReference: e.target.value }))}
                placeholder="WIRE-REF / CHECK-#"
              />
            </FormField>
            <FormField label="Auto-Allocate Invoice (Optional)">
              <SelectInput
                value={recForm.invoiceId}
                onChange={(e) => setRecForm((p) => ({ ...p, invoiceId: e.target.value }))}
              >
                <option value="">Leave Unapplied (Allocate Later)...</option>
                {invoices
                  .filter(
                    (i) =>
                      (!recForm.customerId || i.customer_id === recForm.customerId) &&
                      Number(i.balance_due) > 0 &&
                      ['POSTED', 'PARTIALLY_PAID', 'DISPUTED'].includes(i.status)
                  )
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.invoice_number} (Bal: {i.balance_due})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Post Customer Receipt
            </Button>
          </div>
        </form>

        <form className={styles.panelCard} onSubmit={handleAllocateReceipt}>
          <h3 className={styles.panelTitle}>Allocate Partial or Full Payment to Open Invoice</h3>
          <div className={styles.formGrid}>
            <FormField label="Unapplied Receipt" required>
              <SelectInput
                value={allocForm.receiptId}
                onChange={(e) =>
                  setAllocForm((p) => ({ ...p, receiptId: e.target.value, invoiceId: '' }))
                }
              >
                <option value="">Select Unapplied Receipt...</option>
                {unappliedReceipts.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.receipt_number} — {r.customer_name} (Unapplied: {r.unapplied_amount})
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Target Open Invoice" required>
              <SelectInput
                value={allocForm.invoiceId}
                onChange={(e) => setAllocForm((p) => ({ ...p, invoiceId: e.target.value }))}
              >
                <option value="">Select Open Invoice...</option>
                {allocatableInvoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.invoice_number} (Bal: {i.balance_due})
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
        <h3 className={styles.panelTitle}>Customer Receipts ({receipts.length})</h3>
        {receipts.length === 0 ? (
          <EmptyState
            title="No customer receipts recorded"
            description="Record customer payments above and allocate across open invoices."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'receipt_number', header: 'Receipt #' },
              { key: 'customer_name', header: 'Customer' },
              {
                key: 'receipt_date',
                header: 'Date',
                render: (r) => String(r.receipt_date).slice(0, 10)
              },
              { key: 'payment_method', header: 'Method' },
              { key: 'total_amount', header: 'Total' },
              { key: 'allocated_amount', header: 'Allocated' },
              { key: 'unapplied_amount', header: 'Unapplied' },
              {
                key: 'status',
                header: 'Status',
                render: (r) => <StatusBadge label={r.status} variant={receiptVariant(r.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (r) =>
                  r.status === 'POSTED' ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_REVERSE]}>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => handleReverseReceipt(r)}
                      >
                        Reverse
                      </Button>
                    </PermissionGate>
                  ) : null
              }
            ]}
            rows={receipts}
            rowKey={(r) => r.id}
          />
        )}
      </div>
    </div>
  );
}
