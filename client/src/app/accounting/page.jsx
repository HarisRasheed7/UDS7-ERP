'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { accountingService } from '../../services';
import { CoaPeriodsTab } from './CoaPeriodsTab';
import { JournalsLedgerTab } from './JournalsLedgerTab';
import styles from './accounting.module.css';

const { DEFAULT_CURRENCY_CODE, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function AccountingWorkspaceBody() {
  const { activeOrganization, activeScope } = useOrganization();
  const notify = useNotifications();

  const tenantContext = useMemo(
    () =>
      activeOrganization
        ? {
            organizationId: activeOrganization.id,
            companyId: activeScope?.companyId || null,
            branchId: activeScope?.branchId || null
          }
        : null,
    [activeOrganization, activeScope]
  );

  const [activeTab, setActiveTab] = useState('journals');
  const [accounts, setAccounts] = useState([]);
  const [periods, setPeriods] = useState([]);
  const [rates, setRates] = useState([]);
  const [rules, setRules] = useState([]);
  const [journals, setJournals] = useState([]);
  const [ledgerPostings, setLedgerPostings] = useState([]);
  const [trialBalance, setTrialBalance] = useState(null);

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const [aRes, pRes, rRes, ruleRes, jRes, lRes, tbRes] = await Promise.all([
        accountingService.listAccounts(tenantContext, { limit: 100 }),
        accountingService.listFiscalPeriods(tenantContext, { limit: 50 }),
        accountingService.listExchangeRates(tenantContext, { limit: 50 }),
        accountingService.listPostingRules(tenantContext, { limit: 50 }),
        accountingService.listJournals(tenantContext, { limit: 100 }),
        accountingService.listLedgerPostings(tenantContext, { limit: 100 }),
        accountingService.getTrialBalance(tenantContext)
      ]);
      setAccounts(unwrapList(aRes));
      setPeriods(unwrapList(pRes));
      setRates(unwrapList(rRes));
      setRules(unwrapList(ruleRes));
      setJournals(unwrapList(jRes));
      setLedgerPostings(unwrapList(lRes));
      setTrialBalance(tbRes?.data || tbRes || null);
    } catch (err) {
      notify.error(err?.message || 'Unable to load Accounting & GL data');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  return (
    <ListWorkspaceTemplate
      title="Accounting Core & General Ledger"
      subtitle="Chart of Accounts, fiscal period controls, double-entry journals, reversals, and Trial Balance."
    >
      <div className={styles.acctWrap}>
        <div className={styles.metricsRow}>
          <MetricCard label="GL Accounts" value={String(accounts.length)} />
          <MetricCard label="Fiscal Periods" value={String(periods.length)} />
          <MetricCard label="Journal Entries" value={String(journals.length)} />
          <MetricCard
            label="Trial Balance Debits"
            value={formatCurrencyDisplay(
              trialBalance?.grandTotalDebit || '0.0000',
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
        </div>

        <div className={styles.tabBar} role="tablist" aria-label="Accounting GL tabs">
          {[
            { id: 'journals', label: `Journals & Posting (${journals.length})` },
            { id: 'ledger', label: `General Ledger & Trial Balance (${ledgerPostings.length})` },
            { id: 'coaPeriods', label: `COA, Periods & FX (${accounts.length})` }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className={`${styles.tabBtn} ${activeTab === t.id ? styles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'coaPeriods' ? (
          <CoaPeriodsTab
            tenantContext={tenantContext}
            accounts={accounts}
            periods={periods}
            rates={rates}
            rules={rules}
            onRefresh={refreshAll}
          />
        ) : (
          <JournalsLedgerTab
            mode={activeTab}
            tenantContext={tenantContext}
            accounts={accounts}
            journals={journals}
            ledgerPostings={ledgerPostings}
            trialBalance={trialBalance}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function AccountingPage() {
  return (
    <RouteAccessGuard routePath="/accounting">
      <AccountingWorkspaceBody />
    </RouteAccessGuard>
  );
}
