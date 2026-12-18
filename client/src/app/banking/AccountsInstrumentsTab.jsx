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

function instrumentVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'CLEARED':
      return 'success';
    case 'ISSUED':
    case 'PRESENTED':
      return 'warning';
    case 'BOUNCED':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function AccountsInstrumentsTab({
  tenantContext,
  glAccounts = [],
  bankAccounts = [],
  instruments = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const assetAccounts = glAccounts.filter(
    (a) => a.account_type === 'ASSET' && (a.status === 'ACTIVE' || a.is_active)
  );

  const [acctForm, setAcctForm] = useState({
    glAccountId: assetAccounts[0]?.id || '',
    accountCode: '',
    accountName: '',
    accountType: 'CHECKING',
    bankName: '',
    accountNumber: '',
    routingOrIban: '',
    currencyCode: 'PKR'
  });

  const [instForm, setInstForm] = useState({
    bankAccountId: bankAccounts[0]?.id || '',
    instrumentType: 'CHECK_ISSUED',
    instrumentNumber: '',
    counterpartyType: 'SUPPLIER',
    counterpartyName: '',
    issueDate: new Date().toISOString().slice(0, 10),
    amount: ''
  });

  async function handleCreateAccount(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.createBankAccount(tenantContext, {
        ...acctForm,
        glAccountId: acctForm.glAccountId || assetAccounts[0]?.id
      });
      notify.success('Cash/Bank account registered cleanly.');
      setAcctForm((prev) => ({
        ...prev,
        accountCode: '',
        accountName: '',
        accountNumber: '',
        routingOrIban: ''
      }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to register cash/bank account.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateInstrument(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await bankingService.createPaymentInstrument(tenantContext, {
        ...instForm,
        bankAccountId: instForm.bankAccountId || bankAccounts[0]?.id
      });
      notify.success('Payment instrument registered.');
      setInstForm((prev) => ({ ...prev, instrumentNumber: '', amount: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to register payment instrument.');
    } finally {
      setBusy(false);
    }
  }

  async function handleTransition(inst, nextStatus) {
    setBusy(true);
    try {
      await bankingService.transitionPaymentInstrument(tenantContext, inst.id, {
        status: nextStatus,
        expectedVersion: inst.version
      });
      notify.success(`Instrument ${inst.instrument_code} transitioned to ${nextStatus}.`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to transition payment instrument.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.stack}>
      <div className={styles.panelGrid}>
        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_ACCOUNT_MANAGE]}>
          <form onSubmit={handleCreateAccount} className={styles.stack}>
            <h3>Register Cash / Bank Account</h3>
            <div className={styles.formGrid}>
              <FormField label="Account Code" required>
                <TextInput
                  value={acctForm.accountCode}
                  onChange={(e) => setAcctForm((p) => ({ ...p, accountCode: e.target.value }))}
                  placeholder="BANK-OPS-01"
                  required
                />
              </FormField>
              <FormField label="Account Name" required>
                <TextInput
                  value={acctForm.accountName}
                  onChange={(e) => setAcctForm((p) => ({ ...p, accountName: e.target.value }))}
                  placeholder="Main Operating Checking"
                  required
                />
              </FormField>
              <FormField label="Type" required>
                <SelectInput
                  value={acctForm.accountType}
                  onChange={(e) => setAcctForm((p) => ({ ...p, accountType: e.target.value }))}
                >
                  <option value="CHECKING">Checking</option>
                  <option value="SAVINGS">Savings</option>
                  <option value="CASH">Cash Box</option>
                  <option value="PETTY_CASH">Petty Cash</option>
                  <option value="MERCHANT_CLEARING">Merchant Clearing</option>
                  <option value="MOBILE_WALLET">Mobile Wallet</option>
                </SelectInput>
              </FormField>
              <FormField label="Linked Asset GL Account" required>
                <SelectInput
                  value={acctForm.glAccountId}
                  onChange={(e) => setAcctForm((p) => ({ ...p, glAccountId: e.target.value }))}
                >
                  <option value="">Select GL Asset...</option>
                  {assetAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code || a.code} - {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Bank Name">
                <TextInput
                  value={acctForm.bankName}
                  onChange={(e) => setAcctForm((p) => ({ ...p, bankName: e.target.value }))}
                  placeholder="First National Bank"
                />
              </FormField>
              <FormField label="Account # (Stored Masked)">
                <TextInput
                  value={acctForm.accountNumber}
                  onChange={(e) => setAcctForm((p) => ({ ...p, accountNumber: e.target.value }))}
                  placeholder="1234567890"
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Register Account
              </Button>
            </div>
          </form>
        </PermissionGate>

        <PermissionGate requiredPermissions={[PERMISSIONS.FINANCE_BANKING_INSTRUMENT_MANAGE]}>
          <form onSubmit={handleCreateInstrument} className={styles.stack}>
            <h3>Issue / Track Payment Instrument</h3>
            <div className={styles.formGrid}>
              <FormField label="Cash/Bank Account" required>
                <SelectInput
                  value={instForm.bankAccountId}
                  onChange={(e) => setInstForm((p) => ({ ...p, bankAccountId: e.target.value }))}
                >
                  <option value="">Select Account...</option>
                  {bankAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} - {a.account_name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Instrument Type" required>
                <SelectInput
                  value={instForm.instrumentType}
                  onChange={(e) => setInstForm((p) => ({ ...p, instrumentType: e.target.value }))}
                >
                  <option value="CHECK_ISSUED">Check Issued</option>
                  <option value="CHECK_RECEIVED">Check Received</option>
                  <option value="WIRE_REF">Wire Reference</option>
                  <option value="ACH_REF">ACH Reference</option>
                  <option value="CARD_BATCH">Card Batch</option>
                  <option value="PROVIDER_TOKEN">Provider Token</option>
                </SelectInput>
              </FormField>
              <FormField label="Instrument #" required>
                <TextInput
                  value={instForm.instrumentNumber}
                  onChange={(e) => setInstForm((p) => ({ ...p, instrumentNumber: e.target.value }))}
                  placeholder="CHK-90042"
                  required
                />
              </FormField>
              <FormField label="Counterparty Name">
                <TextInput
                  value={instForm.counterpartyName}
                  onChange={(e) => setInstForm((p) => ({ ...p, counterpartyName: e.target.value }))}
                  placeholder="Acme Supply Co."
                />
              </FormField>
              <FormField label="Issue Date" required>
                <TextInput
                  type="date"
                  value={instForm.issueDate}
                  onChange={(e) => setInstForm((p) => ({ ...p, issueDate: e.target.value }))}
                  required
                />
              </FormField>
              <FormField label="Amount" required>
                <TextInput
                  value={instForm.amount}
                  onChange={(e) => setInstForm((p) => ({ ...p, amount: e.target.value }))}
                  placeholder="250.00"
                  required
                />
              </FormField>
            </div>
            <div className={styles.actionsRow}>
              <Button type="submit" disabled={busy}>
                Register Instrument
              </Button>
            </div>
          </form>
        </PermissionGate>
      </div>

      <h3>Cash & Bank Accounts ({bankAccounts.length})</h3>
      {bankAccounts.length === 0 ? (
        <EmptyState
          title="No cash or bank accounts yet"
          description="Register checking, petty cash, or clearing accounts mapped to Asset GL accounts."
        />
      ) : (
        <DataTable
          rows={bankAccounts}
          columns={[
            { key: 'account_code', label: 'Code' },
            { key: 'account_name', label: 'Name' },
            { key: 'account_type', label: 'Type' },
            { key: 'account_number_masked', label: 'Account #' },
            { key: 'gl_account_code', label: 'GL Account' },
            { key: 'book_balance', label: 'Book Balance' },
            { key: 'reconciled_balance', label: 'Reconciled' },
            {
              key: 'is_active',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={row.is_active ? 'success' : 'neutral'}>
                  {row.is_active ? 'ACTIVE' : 'INACTIVE'}
                </StatusBadge>
              )
            }
          ]}
        />
      )}

      <h3>Payment Instruments ({instruments.length})</h3>
      {instruments.length === 0 ? (
        <EmptyState
          title="No payment instruments recorded"
          description="Checks, wire references, card batches, and external payment tokens appear here."
        />
      ) : (
        <DataTable
          rows={instruments}
          columns={[
            { key: 'instrument_code', label: 'Code' },
            { key: 'instrument_type', label: 'Type' },
            { key: 'instrument_number', label: 'Reference #' },
            { key: 'counterparty_name', label: 'Counterparty' },
            { key: 'amount', label: 'Amount' },
            {
              key: 'status',
              label: 'Status',
              render: (row) => (
                <StatusBadge variant={instrumentVariant(row.status)}>{row.status}</StatusBadge>
              )
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => (
                <div className={styles.actionsRow}>
                  {row.status === 'ISSUED' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => handleTransition(row, 'PRESENTED')}
                    >
                      Present
                    </Button>
                  )}
                  {(row.status === 'ISSUED' || row.status === 'PRESENTED') && (
                    <>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => handleTransition(row, 'CLEARED')}
                      >
                        Clear
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy}
                        onClick={() => handleTransition(row, 'BOUNCED')}
                      >
                        Bounce
                      </Button>
                    </>
                  )}
                </div>
              )
            }
          ]}
        />
      )}
    </div>
  );
}
