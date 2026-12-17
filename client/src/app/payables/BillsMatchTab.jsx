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

function billVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'PAID':
    case 'POSTED':
    case 'APPLIED':
    case 'MATCHED':
    case 'OVERRIDE_APPROVED':
      return 'success';
    case 'PARTIALLY_PAID':
    case 'PENDING_APPROVAL':
    case 'DRAFT':
      return 'warning';
    case 'VARIANCE_HOLD':
    case 'VOIDED':
    case 'REVERSED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function BillsMatchTab({
  tenantContext,
  controlSettings = null,
  accounts = [],
  suppliers = [],
  handoffs = [],
  bills = [],
  debitNotes = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [ctrlForm, setCtrlForm] = useState({
    payablesControlAccountId: controlSettings?.payables_control_account_id || '',
    expenseOrGrniAccountId: controlSettings?.expense_or_grni_account_id || '',
    cashClearingAccountId: controlSettings?.cash_clearing_account_id || '',
    taxReceivableAccountId: controlSettings?.tax_receivable_account_id || '',
    withholdingTaxPayableAccountId: controlSettings?.withholding_tax_payable_account_id || '',
    debitMemoAccountId: controlSettings?.debit_memo_account_id || ''
  });

  const [billForm, setBillForm] = useState({
    supplierId: '',
    supplierInvoiceNumber: '',
    billDate: new Date().toISOString().slice(0, 10),
    description: 'Vendor Supply & Services',
    quantity: '1.0000',
    unitPrice: '400.0000',
    taxAmount: '0.0000',
    withholdingTaxRatePct: '0'
  });

  const [debitForm, setDebitForm] = useState({
    documentType: 'DEBIT_NOTE',
    supplierId: '',
    billId: '',
    issueDate: new Date().toISOString().slice(0, 10),
    netAmount: '50.0000',
    taxAmount: '0.0000',
    reason: 'Returned or damaged supplier items'
  });

  const handleSaveControl = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apService.upsertControlSettings(tenantContext, {
        ...ctrlForm,
        taxReceivableAccountId: ctrlForm.taxReceivableAccountId || null,
        withholdingTaxPayableAccountId: ctrlForm.withholdingTaxPayableAccountId || null,
        debitMemoAccountId: ctrlForm.debitMemoAccountId || null,
        expectedVersion: controlSettings?.version
      });
      notify.success('AP control accounts updated');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to save AP control settings');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBill = async (e) => {
    e.preventDefault();
    if (!billForm.supplierId || !billForm.supplierInvoiceNumber.trim()) {
      notify.error('Select a supplier and enter the supplier invoice number.');
      return;
    }
    setBusy(true);
    try {
      const created = await apService.createBill(tenantContext, {
        supplierId: billForm.supplierId,
        supplierInvoiceNumber: billForm.supplierInvoiceNumber.trim(),
        billDate: billForm.billDate,
        withholdingTaxRatePct: Number(billForm.withholdingTaxRatePct || 0),
        submitForApproval: true,
        lines: [
          {
            description: billForm.description,
            quantity: billForm.quantity,
            unitPrice: billForm.unitPrice,
            taxAmount: billForm.taxAmount
          }
        ]
      });
      notify.success(`Supplier bill ${created.bill_number} submitted for SoD approval`);
      setBillForm((p) => ({ ...p, supplierInvoiceNumber: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create supplier bill');
    } finally {
      setBusy(false);
    }
  };

  const handleConvertHandoff = async (handoff) => {
    const handoffNumber = handoff.handoffNumber || handoff.handoff_number;
    setBusy(true);
    try {
      const bill = await apService.createBillFromHandoff(tenantContext, {
        handoffId: handoff.id,
        supplierInvoiceNumber: `INV-${handoffNumber}`,
        submitForApproval: true
      });
      notify.success(
        `Created bill ${bill.bill_number} (${bill.match_status}) from ${handoffNumber}`
      );
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to convert purchasing AP handoff');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveBill = async (b) => {
    setBusy(true);
    try {
      const override = b.match_status === 'VARIANCE_HOLD';
      await apService.approveAndPostBill(tenantContext, b.id, {
        overrideMatchVariance: override,
        overrideReason: override ? 'Authorized AP variance override from console' : null,
        expectedVersion: b.version
      });
      notify.success(`Approved & posted bill ${b.bill_number} to General Ledger`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to approve/post bill');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleHold = async (b) => {
    setBusy(true);
    try {
      const nextHold = !b.payment_hold;
      await apService.setBillPaymentHold(tenantContext, b.id, {
        paymentHold: nextHold,
        holdReason: nextHold ? 'Placed on payment hold from AP console' : null,
        expectedVersion: b.version
      });
      notify.success(
        nextHold
          ? `Placed payment hold on ${b.bill_number}`
          : `Released payment hold on ${b.bill_number}`
      );
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to update payment hold');
    } finally {
      setBusy(false);
    }
  };

  const handleVoidBill = async (b) => {
    setBusy(true);
    try {
      await apService.voidBill(tenantContext, b.id, {
        voidReason: 'Voided from AP workspace',
        expectedVersion: b.version
      });
      notify.success(`Voided bill ${b.bill_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Cannot void supplier bill');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDebit = async (e) => {
    e.preventDefault();
    if (!debitForm.supplierId) {
      notify.error('Select a supplier for the debit/credit adjustment.');
      return;
    }
    setBusy(true);
    try {
      const created = await apService.createDebitNote(tenantContext, {
        documentType: debitForm.documentType,
        supplierId: debitForm.supplierId,
        billId: debitForm.billId || null,
        issueDate: debitForm.issueDate,
        netAmount: debitForm.netAmount,
        taxAmount: debitForm.taxAmount,
        reason: debitForm.reason,
        submitForApproval: true
      });
      notify.success(`${created.note_number} submitted for SoD approval`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create debit note');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveDebit = async (dn) => {
    setBusy(true);
    try {
      await apService.approveAndPostDebitNote(tenantContext, dn.id, {
        expectedVersion: dn.version
      });
      notify.success(`Approved & posted ${dn.note_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Approval blocked');
    } finally {
      setBusy(false);
    }
  };

  const handleReverseDebit = async (dn) => {
    setBusy(true);
    try {
      await apService.reverseDebitNote(tenantContext, dn.id, {
        reversalReason: 'Reversed from AP workspace',
        expectedVersion: dn.version
      });
      notify.success(`Reversed ${dn.note_number}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Cannot reverse debit note');
    } finally {
      setBusy(false);
    }
  };

  const pendingHandoffs = handoffs.filter(
    (h) =>
      (h.handoffType || h.handoff_type) === 'ACCRUAL_RECEIPT' && h.status === 'PENDING_AP_MATCH'
  );

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_COA_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleSaveControl}>
          <h3 className={styles.panelTitle}>AP Control Accounts & 3-Way Match Policy</h3>
          <div className={styles.formGrid}>
            <FormField label="AP Control Account" required>
              <SelectInput
                value={ctrlForm.payablesControlAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, payablesControlAccountId: e.target.value }))
                }
              >
                <option value="">Select AP Control Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Default Expense / GRNI Account" required>
              <SelectInput
                value={ctrlForm.expenseOrGrniAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, expenseOrGrniAccountId: e.target.value }))
                }
              >
                <option value="">Select Expense/GRNI Account...</option>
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
            <FormField label="Withholding Tax Payable Account">
              <SelectInput
                value={ctrlForm.withholdingTaxPayableAccountId}
                onChange={(e) =>
                  setCtrlForm((p) => ({ ...p, withholdingTaxPayableAccountId: e.target.value }))
                }
              >
                <option value="">Optional WHT Payable Account...</option>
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
              Save AP Control Settings
            </Button>
          </div>
        </form>
      </PermissionGate>

      {pendingHandoffs.length > 0 ? (
        <div className={styles.panelCard}>
          <h3 className={styles.panelTitle}>
            Pending Purchasing Receipt Handoffs ({pendingHandoffs.length})
          </h3>
          <DataTable
            columns={[
              {
                key: 'handoffNumber',
                header: 'Handoff #',
                render: (h) => h.handoffNumber || h.handoff_number
              },
              {
                key: 'grossAmount',
                header: 'Gross Total',
                render: (h) => h.grossAmount || h.gross_amount
              },
              {
                key: 'currencyCode',
                header: 'Currency',
                render: (h) => h.currencyCode || h.currency_code
              },
              {
                key: 'actions',
                header: 'Action',
                render: (h) => (
                  <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_BILL_MANAGE]}>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => handleConvertHandoff(h)}
                    >
                      Convert to AP Bill (3-Way Match)
                    </Button>
                  </PermissionGate>
                )
              }
            ]}
            rows={pendingHandoffs}
            rowKey={(h) => h.id}
          />
        </div>
      ) : null}

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_BILL_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreateBill}>
          <h3 className={styles.panelTitle}>Enter Supplier AP Bill (SoD Maker-Checker)</h3>
          <div className={styles.formGrid}>
            <FormField label="Supplier" required>
              <SelectInput
                value={billForm.supplierId}
                onChange={(e) => setBillForm((p) => ({ ...p, supplierId: e.target.value }))}
              >
                <option value="">Select Supplier...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.supplier_code} — {s.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Supplier Invoice #" required>
              <TextInput
                value={billForm.supplierInvoiceNumber}
                onChange={(e) =>
                  setBillForm((p) => ({ ...p, supplierInvoiceNumber: e.target.value }))
                }
                placeholder="VEND-2026-001"
              />
            </FormField>
            <FormField label="Bill Date" required>
              <TextInput
                type="date"
                value={billForm.billDate}
                onChange={(e) => setBillForm((p) => ({ ...p, billDate: e.target.value }))}
              />
            </FormField>
            <FormField label="Description" required>
              <TextInput
                value={billForm.description}
                onChange={(e) => setBillForm((p) => ({ ...p, description: e.target.value }))}
              />
            </FormField>
            <FormField label="Unit Price" required>
              <TextInput
                value={billForm.unitPrice}
                onChange={(e) => setBillForm((p) => ({ ...p, unitPrice: e.target.value }))}
              />
            </FormField>
            <FormField label="Withholding Tax %">
              <TextInput
                value={billForm.withholdingTaxRatePct}
                onChange={(e) =>
                  setBillForm((p) => ({ ...p, withholdingTaxRatePct: e.target.value }))
                }
              />
            </FormField>
          </div>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Submit Bill for Approval
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Supplier AP Bills ({bills.length})</h3>
        {bills.length === 0 ? (
          <EmptyState
            title="No supplier AP bills yet"
            description="Create a supplier bill or convert a pending purchasing AP handoff."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'bill_number', header: 'Bill #' },
              { key: 'supplier_invoice_number', header: 'Supplier Inv #' },
              { key: 'supplier_name', header: 'Supplier' },
              { key: 'net_payable_amount', header: 'Net Payable' },
              { key: 'balance_due', header: 'Open Balance' },
              {
                key: 'match_status',
                header: '3-Way Match',
                render: (b) => (
                  <StatusBadge label={b.match_status} variant={billVariant(b.match_status)} />
                )
              },
              {
                key: 'payment_hold',
                header: 'Hold',
                render: (b) =>
                  b.payment_hold ? <StatusBadge label="ON HOLD" variant="danger" /> : 'Clear'
              },
              {
                key: 'status',
                header: 'Status',
                render: (b) => <StatusBadge label={b.status} variant={billVariant(b.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (b) => (
                  <div className={styles.actionRow}>
                    {['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(b.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_BILL_APPROVE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => handleApproveBill(b)}
                        >
                          Approve & Post
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {!['VOIDED', 'PAID'].includes(b.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_HOLD_MANAGE]}>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => handleToggleHold(b)}
                        >
                          {b.payment_hold ? 'Release Hold' : 'Hold'}
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {['DRAFT', 'PENDING_APPROVAL', 'POSTED'].includes(b.status) &&
                    Number(b.paid_amount) === 0 &&
                    Number(b.debited_amount) === 0 ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_REVERSE]}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleVoidBill(b)}
                        >
                          Void
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={bills}
            rowKey={(b) => b.id}
          />
        )}
      </div>

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_DEBIT_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreateDebit}>
          <h3 className={styles.panelTitle}>
            Issue Supplier Debit Note or Credit Adjustment (SoD)
          </h3>
          <div className={styles.formGrid}>
            <FormField label="Document Type" required>
              <SelectInput
                value={debitForm.documentType}
                onChange={(e) => setDebitForm((p) => ({ ...p, documentType: e.target.value }))}
              >
                <option value="DEBIT_NOTE">Debit Note</option>
                <option value="CREDIT_ADJUSTMENT">Credit Adjustment</option>
              </SelectInput>
            </FormField>
            <FormField label="Supplier" required>
              <SelectInput
                value={debitForm.supplierId}
                onChange={(e) =>
                  setDebitForm((p) => ({ ...p, supplierId: e.target.value, billId: '' }))
                }
              >
                <option value="">Select Supplier...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.supplier_code} — {s.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Target Bill (Optional)">
              <SelectInput
                value={debitForm.billId}
                onChange={(e) => setDebitForm((p) => ({ ...p, billId: e.target.value }))}
              >
                <option value="">Unapplied Supplier Debit...</option>
                {bills
                  .filter(
                    (b) =>
                      (!debitForm.supplierId || b.supplier_id === debitForm.supplierId) &&
                      Number(b.balance_due) > 0 &&
                      ['POSTED', 'PARTIALLY_PAID'].includes(b.status)
                  )
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.bill_number} (Bal: {b.balance_due})
                    </option>
                  ))}
              </SelectInput>
            </FormField>
            <FormField label="Net Amount" required>
              <TextInput
                value={debitForm.netAmount}
                onChange={(e) => setDebitForm((p) => ({ ...p, netAmount: e.target.value }))}
              />
            </FormField>
          </div>
          <FormField label="Reason" required>
            <TextInput
              value={debitForm.reason}
              onChange={(e) => setDebitForm((p) => ({ ...p, reason: e.target.value }))}
            />
          </FormField>
          <div className={styles.actionRow}>
            <Button type="submit" variant="primary" disabled={busy}>
              Submit Debit Note for Approval
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>
          Supplier Debit Notes & Credit Adjustments ({debitNotes.length})
        </h3>
        {debitNotes.length === 0 ? (
          <EmptyState
            title="No debit notes yet"
            description="Debit notes and credit adjustments require Maker-Checker approval."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'note_number', header: 'Doc #' },
              { key: 'document_type', header: 'Type' },
              { key: 'supplier_name', header: 'Supplier' },
              { key: 'total_amount', header: 'Total' },
              { key: 'remaining_amount', header: 'Remaining' },
              {
                key: 'status',
                header: 'Status',
                render: (d) => <StatusBadge label={d.status} variant={billVariant(d.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (d) => (
                  <div className={styles.actionRow}>
                    {['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(d.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_DEBIT_APPROVE]}>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => handleApproveDebit(d)}
                        >
                          Approve & Post
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {['POSTED', 'APPLIED'].includes(d.status) ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_AP_REVERSE]}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleReverseDebit(d)}
                        >
                          Reverse
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={debitNotes}
            rowKey={(d) => d.id}
          />
        )}
      </div>
    </div>
  );
}
