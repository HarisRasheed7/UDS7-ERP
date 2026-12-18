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
import { accountingService } from '../../services';
import styles from './accounting.module.css';

const { PERMISSIONS } = shared;

function statusVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
    case 'OPEN':
      return 'success';
    case 'SOFT_CLOSED':
      return 'warning';
    case 'LOCKED':
    case 'INACTIVE':
    case 'ARCHIVED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function CoaPeriodsTab({
  tenantContext,
  accounts = [],
  periods = [],
  rates = [],
  rules = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [acctForm, setAcctForm] = useState({
    accountCode: '',
    name: '',
    accountType: 'ASSET',
    currencyCode: 'PKR'
  });

  const [periodForm, setPeriodForm] = useState({
    periodCode: '2026-12',
    name: 'December 2026',
    startDate: '2026-12-01',
    endDate: '2026-12-31'
  });

  const [rateForm, setRateForm] = useState({
    fromCurrency: 'USD',
    toCurrency: 'PKR',
    effectiveDate: new Date().toISOString().slice(0, 10),
    rate: '278.50000000'
  });

  const [ruleForm, setRuleForm] = useState({
    ruleCode: 'SALES_REVENUE_STD',
    name: 'Standard Cash/AR Sale',
    sourceEventType: 'SALES_INVOICE',
    debitAccountId: '',
    creditAccountId: '',
    taxAccountId: ''
  });

  const handleCreateAccount = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await accountingService.createAccount(tenantContext, acctForm);
      notify.success(`Account ${acctForm.accountCode} created`);
      setAcctForm((p) => ({ ...p, accountCode: '', name: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create GL account');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePeriod = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await accountingService.createFiscalPeriod(tenantContext, periodForm);
      notify.success(`Fiscal period ${periodForm.periodCode} created`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create fiscal period');
    } finally {
      setBusy(false);
    }
  };

  const handlePeriodStatus = async (period, nextStatus) => {
    setBusy(true);
    try {
      await accountingService.updateFiscalPeriodStatus(tenantContext, period.id, {
        status: nextStatus,
        expectedVersion: period.version
      });
      notify.success(`Period ${period.period_code} -> ${nextStatus}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Period transition blocked');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRate = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await accountingService.upsertExchangeRate(tenantContext, rateForm);
      notify.success(`Saved FX rate ${rateForm.fromCurrency}/${rateForm.toCurrency}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save exchange rate');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRule = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await accountingService.createPostingRule(tenantContext, {
        ...ruleForm,
        taxAccountId: ruleForm.taxAccountId || null
      });
      notify.success(`Posting rule ${ruleForm.ruleCode} saved`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to save posting rule');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_COA_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreateAccount}>
          <h3 className={styles.panelTitle}>Chart of Accounts Setup ({accounts.length})</h3>
          <div className={styles.formGrid}>
            <FormField label="Account Code" required>
              <TextInput
                value={acctForm.accountCode}
                onChange={(e) => setAcctForm((p) => ({ ...p, accountCode: e.target.value }))}
              />
            </FormField>
            <FormField label="Account Name" required>
              <TextInput
                value={acctForm.name}
                onChange={(e) => setAcctForm((p) => ({ ...p, name: e.target.value }))}
              />
            </FormField>
            <FormField label="Account Type">
              <SelectInput
                value={acctForm.accountType}
                onChange={(e) => setAcctForm((p) => ({ ...p, accountType: e.target.value }))}
              >
                <option value="ASSET">Asset (Debit)</option>
                <option value="LIABILITY">Liability (Credit)</option>
                <option value="EQUITY">Equity (Credit)</option>
                <option value="REVENUE">Revenue (Credit)</option>
                <option value="EXPENSE">Expense (Debit)</option>
              </SelectInput>
            </FormField>
            <FormField label="Currency">
              <TextInput
                value={acctForm.currencyCode}
                onChange={(e) => setAcctForm((p) => ({ ...p, currencyCode: e.target.value }))}
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            Create GL Account
          </Button>
        </form>
      </PermissionGate>

      <div className={styles.panelCard}>
        <h3 className={styles.panelTitle}>Active Chart of Accounts ({accounts.length})</h3>
        {accounts.length === 0 ? (
          <EmptyState
            title="No Chart of Accounts entries yet"
            description="Create Asset, Liability, Equity, Revenue, and Expense accounts above."
          />
        ) : (
          <DataTable
            columns={[
              {
                key: 'account_code',
                header: 'Code',
                render: (a) => <strong>{a.account_code}</strong>
              },
              { key: 'name', header: 'Name', render: (a) => a.name },
              { key: 'account_type', header: 'Type', render: (a) => a.account_type },
              { key: 'normal_balance', header: 'Normal Side', render: (a) => a.normal_balance },
              {
                key: 'status',
                header: 'Status',
                render: (a) => <StatusBadge status={a.status} variant={statusVariant(a.status)} />
              }
            ]}
            rows={accounts}
            rowKey={(a) => a.id}
          />
        )}
      </div>

      <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_PERIOD_MANAGE]}>
        <form className={styles.panelCard} onSubmit={handleCreatePeriod}>
          <h3 className={styles.panelTitle}>
            Fiscal Periods &amp; Closing Controls ({periods.length})
          </h3>
          <div className={styles.formGrid}>
            <FormField label="Period Code" required>
              <TextInput
                value={periodForm.periodCode}
                onChange={(e) => setPeriodForm((p) => ({ ...p, periodCode: e.target.value }))}
              />
            </FormField>
            <FormField label="Period Name" required>
              <TextInput
                value={periodForm.name}
                onChange={(e) => setPeriodForm((p) => ({ ...p, name: e.target.value }))}
              />
            </FormField>
            <FormField label="Start Date" required>
              <TextInput
                type="date"
                value={periodForm.startDate}
                onChange={(e) => setPeriodForm((p) => ({ ...p, startDate: e.target.value }))}
              />
            </FormField>
            <FormField label="End Date" required>
              <TextInput
                type="date"
                value={periodForm.endDate}
                onChange={(e) => setPeriodForm((p) => ({ ...p, endDate: e.target.value }))}
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            Open Fiscal Period
          </Button>
        </form>
      </PermissionGate>

      {periods.length > 0 ? (
        <div className={styles.panelCard}>
          <DataTable
            columns={[
              {
                key: 'period_code',
                header: 'Code',
                render: (p) => <strong>{p.period_code}</strong>
              },
              { key: 'name', header: 'Period', render: (p) => p.name },
              {
                key: 'dates',
                header: 'Range',
                render: (p) =>
                  `${String(p.start_date).slice(0, 10)} → ${String(p.end_date).slice(0, 10)}`
              },
              {
                key: 'status',
                header: 'Status',
                render: (p) => <StatusBadge status={p.status} variant={statusVariant(p.status)} />
              },
              {
                key: 'actions',
                header: 'Close / Lock',
                render: (p) => (
                  <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_PERIOD_MANAGE]}>
                    <div className={styles.actionRow}>
                      {p.status === 'OPEN' ? (
                        <Button
                          size="sm"
                          onClick={() => handlePeriodStatus(p, 'SOFT_CLOSED')}
                          disabled={busy}
                        >
                          Soft Close
                        </Button>
                      ) : null}
                      {p.status === 'SOFT_CLOSED' ? (
                        <Button
                          size="sm"
                          onClick={() => handlePeriodStatus(p, 'OPEN')}
                          disabled={busy}
                        >
                          Reopen
                        </Button>
                      ) : null}
                      {p.status !== 'LOCKED' ? (
                        <Button
                          size="sm"
                          onClick={() => handlePeriodStatus(p, 'LOCKED')}
                          disabled={busy}
                        >
                          Lock Permanently
                        </Button>
                      ) : (
                        'Locked'
                      )}
                    </div>
                  </PermissionGate>
                )
              }
            ]}
            rows={periods}
            rowKey={(p) => p.id}
          />
        </div>
      ) : null}

      <div className={styles.formGrid}>
        <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_COA_MANAGE]}>
          <form className={styles.panelCard} onSubmit={handleSaveRate}>
            <h3 className={styles.panelTitle}>FX Rates ({rates.length})</h3>
            <div className={styles.formGrid}>
              <FormField label="From Currency">
                <TextInput
                  value={rateForm.fromCurrency}
                  onChange={(e) => setRateForm((p) => ({ ...p, fromCurrency: e.target.value }))}
                />
              </FormField>
              <FormField label="To Currency">
                <TextInput
                  value={rateForm.toCurrency}
                  onChange={(e) => setRateForm((p) => ({ ...p, toCurrency: e.target.value }))}
                />
              </FormField>
              <FormField label="Effective Date">
                <TextInput
                  type="date"
                  value={rateForm.effectiveDate}
                  onChange={(e) => setRateForm((p) => ({ ...p, effectiveDate: e.target.value }))}
                />
              </FormField>
              <FormField label="Rate">
                <TextInput
                  value={rateForm.rate}
                  onChange={(e) => setRateForm((p) => ({ ...p, rate: e.target.value }))}
                />
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Save FX Rate
            </Button>
          </form>
        </PermissionGate>

        <PermissionGate anyPermissions={[PERMISSIONS.FINANCE_COA_MANAGE]}>
          <form className={styles.panelCard} onSubmit={handleCreateRule}>
            <h3 className={styles.panelTitle}>Automated Posting Rules ({rules.length})</h3>
            <div className={styles.formGrid}>
              <FormField label="Rule Code">
                <TextInput
                  value={ruleForm.ruleCode}
                  onChange={(e) => setRuleForm((p) => ({ ...p, ruleCode: e.target.value }))}
                />
              </FormField>
              <FormField label="Rule Name">
                <TextInput
                  value={ruleForm.name}
                  onChange={(e) => setRuleForm((p) => ({ ...p, name: e.target.value }))}
                />
              </FormField>
              <FormField label="Debit Account">
                <SelectInput
                  value={ruleForm.debitAccountId}
                  onChange={(e) => setRuleForm((p) => ({ ...p, debitAccountId: e.target.value }))}
                >
                  <option value="">Select Account...</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Credit Account">
                <SelectInput
                  value={ruleForm.creditAccountId}
                  onChange={(e) => setRuleForm((p) => ({ ...p, creditAccountId: e.target.value }))}
                >
                  <option value="">Select Account...</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.account_code} — {a.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
            </div>
            <Button type="submit" disabled={busy}>
              Save Posting Rule
            </Button>
          </form>
        </PermissionGate>
      </div>
    </div>
  );
}
