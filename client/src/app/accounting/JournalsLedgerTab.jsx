'use client';

import { useMemo, useState } from 'react';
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
import { accountingService } from '../../services';
import styles from './accounting.module.css';

const { PERMISSIONS } = shared;

function jVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'POSTED':
    case 'APPROVED':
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

export function JournalsLedgerTab({
  mode = 'journals',
  tenantContext,
  accounts = [],
  journals = [],
  ledgerPostings = [],
  trialBalance = null,
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [postingDate, setPostingDate] = useState(new Date().toISOString().slice(0, 10));
  const [memo, setMemo] = useState('Monthly accrual or adjustment entry');
  const [debitAccountId, setDebitAccountId] = useState('');
  const [creditAccountId, setCreditAccountId] = useState('');
  const [amount, setAmount] = useState('250.0000');

  const previewTotals = useMemo(() => {
    const val = Number.parseFloat(amount || '0') || 0;
    return { debit: val.toFixed(4), credit: val.toFixed(4), balanced: val > 0 };
  }, [amount]);

  const handleCreateDraft = async (e) => {
    e.preventDefault();
    if (!debitAccountId || !creditAccountId) {
      notify.error('Select both Debit and Credit accounts.');
      return;
    }
    setBusy(true);
    try {
      const created = await accountingService.createJournal(tenantContext, {
        postingDate,
        memo,
        lines: [
          {
            accountId: debitAccountId,
            debitAmount: amount,
            creditAmount: '0',
            description: 'Debit line'
          },
          {
            accountId: creditAccountId,
            debitAmount: '0',
            creditAmount: amount,
            description: 'Credit line'
          }
        ]
      });
      notify.success(`Draft journal ${created.entry_number} created`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create journal entry');
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (entry, fnName, label) => {
    setBusy(true);
    try {
      await accountingService[fnName](tenantContext, entry.id, { expectedVersion: entry.version });
      notify.success(`${entry.entry_number} ${label}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || `Failed to ${label} journal`);
    } finally {
      setBusy(false);
    }
  };

  const handleReverse = async (entry) => {
    setBusy(true);
    try {
      const res = await accountingService.reverseJournal(tenantContext, entry.id, {
        reversalReason: 'Approved accounting correction reversal',
        expectedVersion: entry.version
      });
      notify.success(`Reversed via ${res.reversalEntry?.entry_number || ''}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Journal reversal failed');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'ledger') {
    const tbRows = trialBalance?.rows || [];
    return (
      <div className={styles.sectionStack}>
        <div className={styles.panelCard}>
          <div className={styles.actionRow}>
            <h3 className={styles.panelTitle}>Trial Balance (Posted Functional Currency)</h3>
            <StatusBadge
              status={trialBalance?.balanced ? 'BALANCED' : 'UNBALANCED'}
              variant={trialBalance?.balanced ? 'success' : 'danger'}
            />
          </div>
          {tbRows.length === 0 ? (
            <EmptyState
              title="No posted ledger balances yet"
              description="Post a double-entry journal to populate the General Ledger and Trial Balance."
            />
          ) : (
            <>
              <DataTable
                columns={[
                  {
                    key: 'accountCode',
                    header: 'Code',
                    render: (r) => <strong>{r.accountCode}</strong>
                  },
                  { key: 'accountName', header: 'Account', render: (r) => r.accountName },
                  { key: 'accountType', header: 'Type', render: (r) => r.accountType },
                  { key: 'totalDebit', header: 'Debits', render: (r) => r.totalDebit },
                  { key: 'totalCredit', header: 'Credits', render: (r) => r.totalCredit },
                  {
                    key: 'netBalance',
                    header: 'Net Balance',
                    render: (r) => <strong>{r.netBalance}</strong>
                  }
                ]}
                rows={tbRows}
                rowKey={(r) => r.accountId}
              />
              <div className={styles.balanceSummary}>
                <span>
                  Grand Total Debits: <strong>{trialBalance?.grandTotalDebit || '0.0000'}</strong>
                </span>
                <span>
                  Grand Total Credits: <strong>{trialBalance?.grandTotalCredit || '0.0000'}</strong>
                </span>
              </div>
            </>
          )}
        </div>

        <div className={styles.panelCard}>
          <h3 className={styles.panelTitle}>
            Immutable General Ledger Postings ({ledgerPostings.length})
          </h3>
          {ledgerPostings.length > 0 ? (
            <DataTable
              columns={[
                { key: 'posting_sequence', header: 'Seq', render: (p) => `#${p.posting_sequence}` },
                {
                  key: 'account_code',
                  header: 'Account',
                  render: (p) => `${p.account_code} — ${p.account_name}`
                },
                {
                  key: 'posting_date',
                  header: 'Date',
                  render: (p) => String(p.posting_date).slice(0, 10)
                },
                { key: 'functional_debit', header: 'Debit', render: (p) => p.functional_debit },
                { key: 'functional_credit', header: 'Credit', render: (p) => p.functional_credit }
              ]}
              rows={ledgerPostings}
              rowKey={(p) => p.id}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_JOURNAL_CREATE]}>
        <form className={styles.panelCard} onSubmit={handleCreateDraft}>
          <h3 className={styles.panelTitle}>Draft Balanced Double-Entry Journal</h3>
          <div className={styles.formGrid}>
            <FormField label="Posting Date" required>
              <TextInput
                type="date"
                value={postingDate}
                onChange={(e) => setPostingDate(e.target.value)}
              />
            </FormField>
            <FormField label="Debit Account" required>
              <SelectInput
                value={debitAccountId}
                onChange={(e) => setDebitAccountId(e.target.value)}
              >
                <option value="">Select Debit Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Credit Account" required>
              <SelectInput
                value={creditAccountId}
                onChange={(e) => setCreditAccountId(e.target.value)}
              >
                <option value="">Select Credit Account...</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.account_code} — {a.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Amount" required>
              <TextInput value={amount} onChange={(e) => setAmount(e.target.value)} />
            </FormField>
          </div>
          <FormField label="Memo">
            <TextInput value={memo} onChange={(e) => setMemo(e.target.value)} />
          </FormField>
          <div className={styles.balanceSummary}>
            <span>
              Total Debit: <strong>{previewTotals.debit}</strong> | Total Credit:{' '}
              <strong>{previewTotals.credit}</strong>
            </span>
            <Button type="submit" variant="primary" disabled={busy || !previewTotals.balanced}>
              Create Draft Journal
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Journal Entries ({journals.length})</h3>
        {journals.length === 0 ? (
          <EmptyState
            title="No journal entries yet"
            description="Create a balanced draft journal above (ensure an OPEN fiscal period covers the posting date)."
          />
        ) : (
          <DataTable
            columns={[
              {
                key: 'entry_number',
                header: 'Entry #',
                render: (j) => <strong>{j.entry_number}</strong>
              },
              { key: 'journal_type', header: 'Type', render: (j) => j.journal_type },
              {
                key: 'posting_date',
                header: 'Date',
                render: (j) => String(j.posting_date).slice(0, 10)
              },
              {
                key: 'total_debit',
                header: 'Amount',
                render: (j) => `${j.total_debit} ${j.currency_code}`
              },
              {
                key: 'status',
                header: 'Status',
                render: (j) => <StatusBadge status={j.status} variant={jVariant(j.status)} />
              },
              {
                key: 'actions',
                header: 'Workflow Actions',
                render: (j) => (
                  <div className={styles.actionRow}>
                    {j.status === 'DRAFT' ? (
                      <Button
                        size="sm"
                        onClick={() => handleTransition(j, 'submitJournal', 'submitted')}
                        disabled={busy}
                      >
                        Submit
                      </Button>
                    ) : null}
                    {j.status === 'PENDING_APPROVAL' || j.status === 'DRAFT' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_JOURNAL_APPROVE]}>
                        <Button
                          size="sm"
                          onClick={() => handleTransition(j, 'approveJournal', 'approved')}
                          disabled={busy}
                        >
                          Approve (SoD)
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {j.status === 'APPROVED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_JOURNAL_POST]}>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleTransition(j, 'postJournal', 'posted')}
                          disabled={busy}
                        >
                          Post to GL
                        </Button>
                      </PermissionGate>
                    ) : null}
                    {j.status === 'POSTED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_JOURNAL_REVERSE]}>
                        <Button size="sm" onClick={() => handleReverse(j)} disabled={busy}>
                          Reverse Entry
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={journals}
            rowKey={(j) => j.id}
          />
        )}
      </div>
    </div>
  );
}
