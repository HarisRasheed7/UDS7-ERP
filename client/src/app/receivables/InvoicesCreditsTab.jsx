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

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'PAID':
    case 'POSTED':
    case 'APPLIED':
      return 'success';
    case 'PARTIALLY_PAID':
    case 'PENDING_APPROVAL':
    case 'DRAFT':
      return 'warning';
    case 'DISPUTED':
    case 'VOIDED':
    case 'REVERSED':
    case 'WRITTEN_OFF':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function InvoicesCreditsTab({
  tenantContext,
  controlSettings = null,
  accounts = [],
  customers = [],
  handoffs = [],
  invoices = [],
  creditNotes = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [ctrlForm, setCtrlForm] = useState({
    receivablesControlAccountId: controlSettings?.receivables_control_account_id || '',
    revenueAccountId: controlSettings?.revenue_account_id || '',
    cashClearingAccountId: controlSettings?.cash_clearing_account_id || '',
    taxPayableAccountId: controlSettings?.tax_payable_account_id || '',
    creditMemoAccountId: controlSettings?.credit_memo_account_id || '',
    writeoffExpenseAccountId: controlSettings?.writeoff_expense_account_id || ''
  });

  const [invForm, setInvForm] = useState({
    customerId: '',
    invoiceDate: new Date().toISOString().slice(0, 10),
    description: 'Enterprise Services & Goods',
    quantity: '1.0000',
    unitPrice: '500.0000',
    taxAmount: '0.0000',
    autoPost: true
  });

  const [creditForm, setCreditForm] = useState({
    documentType: 'CREDIT_NOTE',
    customerId: '',
    invoiceId: '',
    issueDate: new Date().toISOString().slice(0, 10),
    netAmount: '50.0000',
    taxAmount: '0.0000',
    reason: 'Customer billing adjustment'
  });

  const handleSaveControl = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await arService.upsertControlSettings(tenantContext, {
        ...ctrlForm,
        taxPayableAccountId: ctrlForm.taxPayableAccountId || null,
        creditMemoAccountId: ctrlForm.creditMemoAccountId || null,
        writeoffExpenseAccountId: ctrlForm.writeoffExpenseAccountId || null,
        expectedVersion: controlSettings?.version
      });
      notify.success('AR control accounts updated');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to save AR control settings');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInvoice = async (e) => {
    e.preventDefault();
    if (!invForm.customerId) {
      notify.error('Select a customer.');
      return;
    }
    setBusy(true);
    try {
      const created = await arService.createInvoice(tenantContext, {
        customerId: invForm.customerId,
        invoiceDate: invForm.invoiceDate,
        autoPost: invForm.autoPost,
        lines: [
          {
            description: invForm.description,
            quantity: invForm.quantity,
            unitPrice: invForm.unitPrice,
            taxAmount: invForm.taxAmount
          }
        ]
      });
      notify.success(`Invoice ${created.invoice_number} (${created.status}) created`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create AR invoice');
    } finally {
      setBusy(false);
    }
  };

  const handleConvertHandoff = async (handoffId) => {
    setBusy(true);
    try {
      const inv = await arService.createInvoiceFromHandoff(tenantContext, {
        handoffId,
        autoPost: true
      });
      notify.success(`Converted sales handoff into ${inv.invoice_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to convert sales handoff');
    } finally {
      setBusy(false);
    }
  };

  const handlePostInvoice = async (inv) => {
    setBusy(true);
    try {
      await arService.postInvoice(tenantContext, inv.id, { expectedVersion: inv.version });
      notify.success(`Posted invoice ${inv.invoice_number} to General Ledger`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to post invoice');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidInvoice = async (inv) => {
    setBusy(true);
    try {
      await arService.voidInvoice(tenantContext, inv.id, {
        voidReason: 'Voided from AR workspace',
        expectedVersion: inv.version
      });
      notify.success(`Voided invoice ${inv.invoice_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Cannot void invoice');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCredit = async (e) => {
    e.preventDefault();
    if (!creditForm.customerId) {
      notify.error('Select a customer for credit note or write-off.');
      return;
    }
    setBusy(true);
    try {
      const created = await arService.createCreditNote(tenantContext, {
        documentType: creditForm.documentType,
        customerId: creditForm.customerId,
        invoiceId: creditForm.invoiceId || null,
        issueDate: creditForm.issueDate,
        netAmount: creditForm.netAmount,
        taxAmount: creditForm.taxAmount,
        reason: creditForm.reason,
        submitForApproval: true
      });
      notify.success(`${created.credit_number} submitted for SoD approval`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create credit note or write-off');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveCredit = async (cn) => {
    setBusy(true);
    try {
      await arService.approveAndPostCreditNote(tenantContext, cn.id, {
        expectedVersion: cn.version
      });
      notify.success(`Approved & posted ${cn.credit_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Approval blocked');
    } finally {
      setBusy(false);
    }
  };

  const handleReverseCredit = async (cn) => {
    setBusy(true);
    try {
      await arService.reverseCreditNote(tenantContext, cn.id, {
        reversalReason: 'Reversed from AR workspace',
        expectedVersion: cn.version
      });
      notify.success(`Reversed ${cn.credit_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Cannot reverse credit document');
    } finally {
      setBusy(false);
    }
  };

  const readyHandoffs = handoffs.filter(
    (h) => h.handoff_type === 'INVOICE_SALE' && h.status === 'READY_TO_INVOICE'
  );

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_COA_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleSaveControl}>
          <h3 className={styles.panelTitle}>AR Control Accounts & Policy</h3>
          <div className={styles.formGrid}>
            <FormField label="AR Control Account" required>
              <SelectInput
                value={ctrlForm.receivablesControlAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, receivablesControlAccountId: e.target.value }))
                }
              >
                <option value="">Select AR Control Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Default Revenue Account" required>
              <SelectInput
                value={ctrlForm.revenueAccountId}
                onChange={(e) => setCtrlForm((p) => ({ ...p, revenueAccountId: e.target.value }))}
              >
                <option value="">Select Revenue Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Cash / Bank Clearing Account" required>
              <SelectInput
                value={ctrlForm.cashClearingAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, cashClearingAccountId: e.target.value }))
                }
              >
                <option value="">Select Cash/Bank Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Write-Off Expense Account">
              <SelectInput
                value={ctrlForm.writeoffExpenseAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, writeoffExpenseAccountId: e.target.value }))
                }
              >
                <option value="">Optional Bad-Debt Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="secondary" disabled={busy}>
              Save AR Control Settings
            </Button>
          </div>
        </form>
      </PermissionGate>

      {readyHandoffs.length > 0 ? (
        <div className={styles.panelCard}>
          <h3 className={styles.panelTitle}>
            Pending Sales Invoicing Handoffs ({readyHandoffs.length})
          </h3>
          <DataTable
            columns={[
              { key: 'handoff_number', header: 'Handoff #' },
              { key: 'gross_amount', header: 'Gross Total' },
              { key: 'currency_code', header: 'Currency' },
              {
                key: 'actions',
                header: 'Action',
                render: (h) => (
                  <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_INVOICE_MANAGE]}>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => handleConvertHandoff(h.id)}
                    >
                      Convert & Post AR Invoice
                    </Button>
                  </PermissionGate>
                )
              }
            ]}
            rows={readyHandoffs}
            rowKey={(h) => h.id}
          />
        </div>
      ) : null}

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_INVOICE_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreateInvoice}>
          <h3 className={styles.panelTitle}>Create Customer Invoice</h3>
          <div className={styles.formGrid}>
            <FormField label="Customer" required>
              <SelectInput
                value={invForm.customerId}
                onChange={(e) => setInvForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                <option value="">Select Customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Invoice Date" required>
              <TextInput
                type="date"
                value={invForm.invoiceDate}
                onChange={(e) => setInvForm((p) => ({ ...p, invoiceDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Line Description" required>
              <TextInput
                value={invForm.description}
                onChange={(e) => setInvForm((p) => ({ ...p, description: e.target.value }))}
              />
            </FormField>
            <FormField label="Unit Price" required>
              <TextInput
                value={invForm.unitPrice}
                onChange={(e) => setInvForm((p) => ({ ...p, unitPrice: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Create & Post AR Invoice
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Customer Invoices ({invoices.length})</h3>
        {invoices.length === 0 ? (
          <EmptyState
            title="No AR invoices yet"
            description="Create a customer invoice or convert a sales invoicing handoff."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'invoice_number', header: 'Invoice #' },
              { key: 'customer_name', header: 'Customer' },
              {
                key: 'due_date',
                header: 'Due Date',
                render: (i) => String(i.due_date).slice(0, 10)
              },
              { key: 'total_amount', header: 'Total' },
              { key: 'paid_amount', header: 'Paid' },
              { key: 'balance_due', header: 'Balance Due' },
              {
                key: 'status',
                header: 'Status',
                render: (i) => <StatusBadge label={i.status} variant={statusVariant(i.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (i) => (
                  <div className={styles.actionRow}>
                    {i.status === 'DRAFT' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_INVOICE_MANAGE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => handlePostInvoice(i)}
                        >
                          Post GL
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {['POSTED', 'DISPUTED'].includes(i.status) &&
                    Number(i.paid_amount) === 0 &&
                    Number(i.credited_amount) === 0 &&
                    Number(i.written_off_amount) === 0 ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_REVERSE]}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleVoidInvoice(i)}
                        >
                          Void
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={invoices}
            rowKey={(i) => i.id}
          />
        )}
      </div>

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_CREDIT_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreateCredit}>
          <h3 className={styles.panelTitle}>Issue Credit Note or Bad-Debt Write-Off (SoD)</h3>
          <div className={styles.formGrid}>
            <FormField label="Document Type" required>
              <SelectInput
                value={creditForm.documentType}
                onChange={(e) => setCreditForm((p) => ({ ...p, documentType: e.target.value }))}
              >
                <option value="CREDIT_NOTE">Credit Note</option>
                <option value="WRITE_OFF">Bad-Debt Write-Off</option>
              </SelectInput>
            </FormField>
            <FormField label="Customer" required>
              <SelectInput
                value={creditForm.customerId}
                onChange={(e) => setCreditForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                <option value="">Select Customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_code} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Target Invoice (Optional)">
              <SelectInput
                value={creditForm.invoiceId}
                onChange={(e) => setCreditForm((p) => ({ ...p, invoiceId: e.target.value }))}
              >
                <option value="">Unapplied Customer Credit...</option>
                {invoices
                  .filter(
                    (i) =>
                      (!creditForm.customerId || i.customer_id === creditForm.customerId) &&
                      Number(i.balance_due) > 0
                  )
                  .map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.invoice_number} (Bal: {i.balance_due})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
            <FormField label="Net Amount" required>
              <TextInput
                value={creditForm.netAmount}
                onChange={(e) => setCreditForm((p) => ({ ...p, netAmount: e.target.value }))}
              />
            </FormField>
          </div>
          <FormField label="Reason" required>
            <TextInput
              value={creditForm.reason}
              onChange={(e) => setCreditForm((p) => ({ ...p, reason: e.target.value }))}
            />
          </FormField>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Submit Credit / Write-Off for Approval
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Credit Notes & Write-Offs ({creditNotes.length})</h3>
        {creditNotes.length === 0 ? (
          <EmptyState
            title="No credit notes or write-offs"
            description="Credit adjustments and write-offs require Maker-Checker approval."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'credit_number', header: 'Doc #' },
              { key: 'document_type', header: 'Type' },
              { key: 'customer_name', header: 'Customer' },
              { key: 'total_amount', header: 'Total' },
              { key: 'remaining_amount', header: 'Remaining' },
              {
                key: 'status',
                header: 'Status',
                render: (c) => <StatusBadge label={c.status} variant={statusVariant(c.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (c) => (
                  <div className={styles.actionRow}>
                    {['DRAFT', 'PENDING_APPROVAL'].includes(c.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_CREDIT_APPROVE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => handleApproveCredit(c)}
                        >
                          Approve & Post
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {['POSTED', 'APPLIED'].includes(c.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AR_REVERSE]}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleReverseCredit(c)}
                        >
                          Reverse
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={creditNotes}
            rowKey={(c) => c.id}
          />
        )}
      </div>
    </div>
  );
}
