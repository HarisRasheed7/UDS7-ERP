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

function disputeVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'RESOLVED_COLLECTIBLE':
    case 'RESOLVED_CREDIT_ISSUED':
    case 'CLOSED':
      return 'success';
    case 'IN_REVIEW':
      return 'warning';
    case 'OPEN':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function CollectionsAgingTab({
  tenantContext,
  customers = [],
  invoices = [],
  disputes = [],
  reminders = [],
  agingReport = null,
  reconciliation = null,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [disputeForm, setDisputeForm] = useState({
    invoiceId: '',
    reasonCode: 'PRICING',
    disputedAmount: '100.0000',
    notes: ''
  });

  const [reminderForm, setReminderForm] = useState({
    customerId: '',
    reminderLevel: 'FIRST_OVERDUE',
    channel: 'EMAIL',
    notes: 'Payment reminder issued'
  });

  const [statementCustomerId, setStatementCustomerId] = useState('');
  const [statementData, setStatementData] = useState(null);

  const handleOpenDispute = async (e) => {
    e.preventDefault();
    if (!disputeForm.invoiceId) {
      notify.error('Select an invoice to dispute.');
      return;
    }
    setBusy(true);
    try {
      const created = await arService.createDispute(tenantContext, disputeForm);
      notify.success(`Dispute ${created.dispute_number} opened`);
      setDisputeForm((p) => ({ ...p, invoiceId: '', notes: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to open dispute');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveDispute = async (d) => {
    setBusy(true);
    try {
      await arService.updateDispute(tenantContext, d.id, {
        status: 'RESOLVED_COLLECTIBLE',
        resolutionNotes: 'Resolved as collectible',
        expectedVersion: d.version
      });
      notify.success(`Dispute ${d.dispute_number} resolved`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to resolve dispute');
    } finally {
      setBusy(false);
    }
  };

  const handleSendReminder = async (e) => {
    e.preventDefault();
    if (!reminderForm.customerId) {
      notify.error('Select a customer for reminder.');
      return;
    }
    setBusy(true);
    try {
      const created = await arService.createReminder(tenantContext, reminderForm);
      notify.success(`Reminder ${created.reminder_number} logged`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to log reminder');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadStatement = async () => {
    if (!statementCustomerId) {
      notify.error('Select a customer to view statement.');
      return;
    }
    setBusy(true);
    try {
      const res = await arService.getCustomerStatement(tenantContext, statementCustomerId);
      setStatementData(res?.data || res || null);
    } catch (err) {
      notify.error(err?.message || 'Failed to load customer statement');
    } finally {
      setBusy(false);
    }
  };

  const handleRunReconcile = async () => {
    setBusy(true);
    try {
      await arService.reconcileSubledgerToGl(tenantContext);
      notify.success('AR subledger-to-GL reconciliation refreshed');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to run reconciliation');
    } finally {
      setBusy(false);
    }
  };

  const agingCustomers = agingReport?.customers || [];

  return (
    <div className={styles.sectionStack}>
      <div className={styles.panelCard}>
        <div className={styles.actionRow}>
          <h3 className={styles.panelTitle}>Subledger-to-GL Control Account Reconciliation</h3>
          <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_RECONCILE]}>
            <Button size="sm" variant="primary" disabled={busy} onClick={handleRunReconcile}>
              Run GL Reconciliation
            </Button>
          </PermissionGate>
        </div>
        {reconciliation ? (
          <div className={styles.summaryBanner}>
            <span>
              Control Account:{' '}
              <strong>
                {reconciliation.controlAccount?.accountCode || '—'}{' '}
                {reconciliation.controlAccount?.name || ''}
              </strong>
            </span>
            <span>
              Net AR Subledger: <strong>{reconciliation.netSubledgerReceivables}</strong>
            </span>
            <span>
              GL Control Balance: <strong>{reconciliation.glControlNetBalance}</strong>
            </span>
            <span>
              Variance: <strong>{reconciliation.variance}</strong>{' '}
              <StatusBadge
                label={reconciliation.reconciled ? 'RECONCILED' : 'OUT OF BALANCE'}
                variant={reconciliation.reconciled ? 'success' : 'danger'}
              />
            </span>
          </div>
        ) : (
          <EmptyState
            title="Reconciliation not available"
            description="Configure AR control accounts and run GL reconciliation."
          />
        )}
      </div>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>
          Customer Aging Summary (As Of {agingReport?.asOfDate || 'Today'})
        </h3>
        {agingCustomers.length === 0 ? (
          <EmptyState
            title="No open receivables"
            description="All posted invoices are settled or no open balances exist."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'customerName', header: 'Customer' },
              { key: 'current', header: 'Current' },
              { key: 'bucket1', header: '1-30 Days' },
              { key: 'bucket2', header: '31-60 Days' },
              { key: 'bucket3', header: '61-90 Days' },
              { key: 'bucketOver', header: '90+ Days' },
              { key: 'unappliedCreditsAndReceipts', header: 'Unapplied' },
              { key: 'netReceivable', header: 'Net Receivable' }
            ]}
            rows={agingCustomers}
            rowKey={(r) => r.customerId}
          />
        )}
      </div>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Customer Statement of Account</h3>
        <div className={styles.formGrid}>
          <FormField label="Customer">
            <SelectInput
              value={statementCustomerId}
              onChange={(e) => setStatementCustomerId(e.target.value)}
            >
              <option value="">Select Customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customer_code} — {c.name}
                </option>
              ))}
            </SelectInput>
          </FormField>
          <div className={styles.actionRow}>
            <Button variant="secondary" disabled={busy} onClick={handleLoadStatement}>
              Load Statement
            </Button>
          </div>
        </div>
        {statementData ? (
          <>
            <div className={styles.summaryBanner}>
              <span>
                Invoiced: <strong>{statementData.totalInvoiced}</strong>
              </span>
              <span>
                Receipts: <strong>{statementData.totalReceipts}</strong>
              </span>
              <span>
                Credits/Write-Offs: <strong>{statementData.totalCreditsAndWriteOffs}</strong>
              </span>
              <span>
                Closing Balance: <strong>{statementData.closingBalance}</strong>
              </span>
            </div>
            <DataTable
              columns={[
                { key: 'date', header: 'Date' },
                { key: 'documentType', header: 'Type' },
                { key: 'documentNumber', header: 'Document #' },
                { key: 'debitAmount', header: 'Debit' },
                { key: 'creditAmount', header: 'Credit' },
                { key: 'runningBalance', header: 'Running Balance' }
              ]}
              rows={statementData.entries || []}
              rowKey={(e) => `${e.documentType}-${e.documentId}`}
            />
          </>
        ) : null}
      </div>

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_COLLECTIONS_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleOpenDispute}>
          <h3 className={styles.panelTitle}>Open Collection Dispute</h3>
          <div className={styles.formGrid}>
            <FormField label="Invoice" required>
              <SelectInput
                value={disputeForm.invoiceId}
                onChange={(e) => setDisputeForm((p) => ({ ...p, invoiceId: e.target.value }))}
              >
                <option value="">Select Open Invoice...</option>
                {invoices
                  .filter((i) => ['POSTED', 'PARTIALLY_PAID', 'DISPUTED'].includes(i.status))
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.invoice_number} — {i.customer_name} (Bal: {i.balance_due})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
            <FormField label="Reason Code" required>
              <SelectInput
                value={disputeForm.reasonCode}
                onChange={(e) => setDisputeForm((p) => ({ ...p, reasonCode: e.target.value }))}
              >
                <option value="PRICING">Pricing</option>
                <option value="DAMAGED_GOODS">Damaged Goods</option>
                <option value="SHORT_DELIVERY">Short Delivery</option>
                <option value="BILLING_ERROR">Billing Error</option>
                <option value="TAX_EXEMPTION">Tax Exemption</option>
                <option value="OTHER">Other</option>
              </SelectInput>
            </FormField>
            <FormField label="Disputed Amount" required>
              <TextInput
                value={disputeForm.disputedAmount}
                onChange={(e) => setDisputeForm((p) => ({ ...p, disputedAmount: e.target.value }))}
              />
            </FormField>
            <FormField label="Notes">
              <TextInput
                value={disputeForm.notes}
                onChange={(e) => setDisputeForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Flag Invoice Disputed
            </Button>
          </div>
        </form>

        <form className={styles.panelCard} onSubmit={handleSendReminder}>
          <h3 className={styles.panelTitle}>Log Customer Dunning / Collection Reminder</h3>
          <div className={styles.formGrid}>
            <FormField label="Customer" required>
              <SelectInput
                value={reminderForm.customerId}
                onChange={(e) => setReminderForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                <option value="">Select Customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Reminder Level" required>
              <SelectInput
                value={reminderForm.reminderLevel}
                onChange={(e) => setReminderForm((p) => ({ ...p, reminderLevel: e.target.value }))}
              >
                <option value="COURTESY">Courtesy Notice</option>
                <option value="FIRST_OVERDUE">First Overdue</option>
                <option value="SECOND_OVERDUE">Second Overdue</option>
                <option value="FINAL_DEMAND">Final Demand</option>
                <option value="STATEMENT">Statement Dispatch</option>
              </SelectInput>
            </FormField>
            <FormField label="Channel">
              <SelectInput
                value={reminderForm.channel}
                onChange={(e) => setReminderForm((p) => ({ ...p, channel: e.target.value }))}
              >
                <option value="EMAIL">Email</option>
                <option value="PHONE">Phone</option>
                <option value="IN_APP">In-App</option>
                <option value="LETTER">Letter</option>
              </SelectInput>
            </FormField>
            <FormField label="Notes">
              <TextInput
                value={reminderForm.notes}
                onChange={(e) => setReminderForm((p) => ({ ...p, notes: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="secondary" disabled={busy}>
              Log Collection Reminder
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>
          Collection Disputes ({disputes.length}) & Reminders ({reminders.length})
        </h3>
        {disputes.length > 0 ? (
          <DataTable
            columns={[
              { key: 'dispute_number', header: 'Dispute #' },
              { key: 'invoice_number', header: 'Invoice #' },
              { key: 'customer_name', header: 'Customer' },
              { key: 'reason_code', header: 'Reason' },
              { key: 'disputed_amount', header: 'Amount' },
              {
                key: 'status',
                header: 'Status',
                render: (d) => <StatusBadge label={d.status} variant={disputeVariant(d.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (d) =>
                  ['OPEN', 'IN_REVIEW'].includes(d.status) ? (
                    <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_COLLECTIONS_MANAGE]}>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => handleResolveDispute(d)}
                      >
                        Resolve
                      </Button>
                    </PermissionGate>
                  ) : null
              }
            ]}
            rows={disputes}
            rowKey={(d) => d.id}
          />
        ) : null}
        {reminders.length > 0 ? (
          <DataTable
            columns={[
              { key: 'reminder_number', header: 'Reminder #' },
              { key: 'customer_name', header: 'Customer' },
              { key: 'reminder_level', header: 'Level' },
              { key: 'channel', header: 'Channel' },
              { key: 'outstanding_snapshot', header: 'Balance Snapshot' },
              { key: 'status', header: 'Status' }
            ]}
            rows={reminders}
            rowKey={(r) => r.id}
          />
        ) : null}
      </div>
    </div>
  );
}
