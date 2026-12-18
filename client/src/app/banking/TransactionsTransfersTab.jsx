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
import { bankingService } from '../../services';
import styles from './banking.module.css';

const { PERMISSIONS } = shared;

function txVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
      return 'success';
    case 'PENDING_APPROVAL':
    case 'DRAFT':
      return 'warning';
    case 'REVERSED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function TransactionsTransfersTab({
  tenantContext,
  glAccounts = [],
  bankAccounts = [],
  transactions = [],
  transfers = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [txForm, setTxForm] = useState({
    bankAccountId: bankAccounts[0]?.id || '',
    txType: 'DEPOSIT',
    txDate: new Date().toISOString().slice(0, 10),
    amount: '',
    offsetGlAccountId: '',
    referenceNumber: '',
    description: ''
  });

  const [trfForm, setTrfForm] = useState({
    fromBankAccountId: bankAccounts[0]?.id || '',
    toBankAccountId: bankAccounts[1]?.id || '',
    transferDate: new Date().toISOString().slice(0, 10),
    amount: '',
    feeAmount: '0.00',
    feeGlAccountId: '',
    referenceNumber: '',
    memo: ''
  });

  async function handleCreateTx(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.createBankTransaction(tenantContext, {
        ...txForm,
        bankAccountId: txForm.bankAccountId || bankAccounts[0]?.id,
        offsetGlAccountId: txForm.offsetGlAccountId || null
      });
      notify.success('Cash/Bank transaction created for checker approval.');
      setTxForm((p) => ({ ...p, amount: '', referenceNumber: '', description: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to create bank transaction.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveTx(row) {
    setBusy(true);
    try {
      await bankingService.approveAndPostBankTransaction(tenantContext, row.id, {
        expectedVersion: row.version
      });
      notify.success(`Transaction ${row.tx_number} posted to General Ledger.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to approve & post transaction.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReverseTx(row) {
    setBusy(true);
    try {
      await bankingService.reverseBankTransaction(tenantContext, row.id, {
        reversalReason: 'Reversed from Treasury workspace',
        expectedVersion: row.version
      });
      notify.success(`Transaction ${row.tx_number} reversed cleanly.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to reverse bank transaction.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTransfer(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.createBankTransfer(tenantContext, {
        ...trfForm,
        feeGlAccountId: trfForm.feeGlAccountId || null
      });
      notify.success('Internal bank transfer created for SoD approval.');
      setTrfForm((p) => ({ ...p, amount: '', referenceNumber: '', memo: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to create internal transfer.');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveTransfer(row) {
    setBusy(true);
    try {
      await bankingService.approveAndPostBankTransfer(tenantContext, row.id, {
        expectedVersion: row.version
      });
      notify.success(`Internal transfer ${row.transfer_number} posted atomically.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to post internal transfer.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_TX_CREATE]}>
          <form onSubmit={handleCreateTx} className={styles.stack}>
            <h3>Prepare Deposit / Withdrawal / Adjustment</h3>
            <div className={styles.formGrid}>
              <FormField label="Cash/Bank Account" required>
                <SelectInput
                  value={txForm.bankAccountId}
                  onChange={(e) => setTxForm((p) => ({ ...p, bankAccountId: e.target.value }))}
                >
                  <option value="">Select Account...</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} - {a.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Type" required>
                <SelectInput
                  value={txForm.txType}
                  onChange={(e) => setTxForm((p) => ({ ...p, txType: e.target.value }))}
                >
                  <option value="DEPOSIT">Deposit</option>
                  <option value="WITHDRAWAL">Withdrawal</option>
                  <option value="RECEIPT">Receipt</option>
                  <option value="DISBURSEMENT">Disbursement</option>
                  <option value="BANK_FEE">Bank Fee</option>
                  <option value="INTEREST">Interest</option>
                  <option value="ADJUSTMENT">Adjustment</option>
                </SelectInput>
              </FormField>
              <FormField label="Offset GL Account" required>
                <SelectInput
                  value={txForm.offsetGlAccountId}
                  onChange={(e) => setTxForm((p) => ({ ...p, offsetGlAccountId: e.target.value }))}
                >
                  <option value="">Select Offset GL...</option>
                  {glAccounts.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.account_code || g.code} - {g.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Date" required>
                <TextInput
                  type="date"
                  value={txForm.txDate}
                  onChange={(e) => setTxForm((p) => ({ ...p, txDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={txForm.amount}
                  onChange={(e) => setTxForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="500.00"
                  required
                />
              </FormField>
              <FormField label="Description" required>
                <TextInput
                  value={txForm.description}
                  onChange={(e) => setTxForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Customer settlement batch"
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Prepare Transaction
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_TX_CREATE]}>
          <form onSubmit={handleCreateTransfer} className={styles.stack}>
            <h3>Internal Cash / Bank Transfer</h3>
            <div className={styles.formGrid}>
              <FormField label="From Account" required>
                <SelectInput
                  value={trfForm.fromBankAccountId}
                  onChange={(e) => setTrfForm((p) => ({ ...p, fromBankAccountId: e.target.value }))}
                >
                  <option value="">Select Source...</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} - {a.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="To Account" required>
                <SelectInput
                  value={trfForm.toBankAccountId}
                  onChange={(e) => setTrfForm((p) => ({ ...p, toBankAccountId: e.target.value }))}
                >
                  <option value="">Select Destination...</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} - {a.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Transfer Date" required>
                <TextInput
                  type="date"
                  value={trfForm.transferDate}
                  onChange={(e) => setTrfForm((p) => ({ ...p, transferDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={trfForm.amount}
                  onChange={(e) => setTrfForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="1000.00"
                  required
                />
              </FormField>
              <FormField label="Reference">
                <TextInput
                  value={trfForm.referenceNumber}
                  onChange={(e) => setTrfForm((p) => ({ ...p, referenceNumber: e.target.value }))}
                  placeholder="TRF-2026-01"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Prepare Internal Transfer
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <h3>Cash & Bank Transactions ({transactions.length})</h3>
      {transactions.length === 0 ? (
        <EmptyState
          title="No bank transactions posted"
          description="Prepare deposits, withdrawals, receipts, disbursements, or fees."
        />
      ) : (
        <DataTable
          rows={transactions}
          columns={[
            { key: 'tx_number', label: 'Tx #' },
            { key: 'bank_account_code', label: 'Account' },
            { key: 'tx_type', label: 'Type' },
            { key: 'direction', label: 'Direction' },
            { key: 'amount', label: 'Amount' },
            {
              key: 'is_reconciled',
              label: 'Reconciled',
              render: (row) => (row.is_reconciled ? 'Yes' : 'No')
            },
            {
              key: 'status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={txVariant(row.status)}>{row.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => (
                <div className={styles.actionsRow}>
                  {(row.status === 'DRAFT' || row.status === 'PENDING_APPROVAL') && (
                    <Button size="sm" disabled={busy} onClick={() => handleApproveTx(row)}>
                      Approve & Post
                    </Button>
                  )}
                  {row.status === 'POSTED' && !row.is_reconciled && (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() => handleReverseTx(row)}
                    >
                      Reverse
                    </Button>
                  )}
                </div>
              )
            }
          ]}
        />
      )}

      <h3>Internal Transfers ({transfers.length})</h3>
      {transfers.length === 0 ? (
        <EmptyState
          title="No internal transfers yet"
          description="Transfers between cash drawers and bank accounts enforce Maker-Checker approval."
        />
      ) : (
        <DataTable
          rows={transfers}
          columns={[
            { key: 'transfer_number', label: 'Transfer #' },
            { key: 'from_account_code', label: 'From' },
            { key: 'to_account_code', label: 'To' },
            { key: 'amount', label: 'Amount' },
            { key: 'fee_amount', label: 'Fee' },
            {
              key: 'status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={txVariant(row.status)}>{row.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) =>
                row.status === 'PENDING_APPROVAL' || row.status === 'DRAFT' ? (
                  <Button size="sm" disabled={busy} onClick={() => handleApproveTransfer(row)}>
                    Approve & Post
                  </Button>
                ) : null
            }
          ]}
        />
      )}
    </div>
  );
}
