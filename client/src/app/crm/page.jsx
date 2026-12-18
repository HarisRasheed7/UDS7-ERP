'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import shared from '@platform/shared';
import { MetricCard, RouteAccessGuard } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { crmService, masterDataService } from '../../services';
import { LeadsContactsTab } from './LeadsContactsTab';
import { OpportunitiesActivitiesTab } from './OpportunitiesActivitiesTab';
import crmStyles from './crm.module.css';

const { DEFAULT_CURRENCY_CODE, formatCurrencyDisplay } = shared;

function unwrapList(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  return [];
}

function CrmWorkspaceBody() {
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

  const [activeTab, setActiveTab] = useState('leads');
  const [leads, setLeads] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [opportunities, setOpportunities] = useState([]);
  const [activities, setActivities] = useState([]);
  const [segments, setSegments] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [products, setProducts] = useState([]);

  const refreshAll = useCallback(async () => {
    if (!tenantContext?.organizationId) return;
    try {
      const [lRes, cRes, oRes, aRes, sRes, custRes, prodRes] = await Promise.all([
        crmService.listLeads(tenantContext, { limit: 100 }),
        crmService.listContacts(tenantContext, { limit: 100 }),
        crmService.listOpportunities(tenantContext, { limit: 100 }),
        crmService.listActivities(tenantContext, { limit: 100 }),
        crmService.listSegments(tenantContext, { limit: 50 }),
        masterDataService.listCustomers(tenantContext, { limit: 100 }),
        masterDataService.listProducts(tenantContext, { limit: 50 })
      ]);
      setLeads(unwrapList(lRes));
      setContacts(unwrapList(cRes));
      setOpportunities(unwrapList(oRes));
      setActivities(unwrapList(aRes));
      setSegments(unwrapList(sRes));
      setCustomers(unwrapList(custRes));
      setProducts(unwrapList(prodRes));
    } catch (err) {
      notify.error(err?.message || 'Unable to load CRM workspace data');
    }
  }, [tenantContext, notify]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const openDealsTotal = useMemo(
    () =>
      opportunities
        .filter((o) => o.status === 'OPEN')
        .reduce((sum, o) => sum + (Number.parseFloat(o.weighted_amount || '0') || 0), 0)
        .toFixed(2),
    [opportunities]
  );

  return (
    <ListWorkspaceTemplate
      title="Customer Relationship Management (CRM)"
      subtitle="Manage leads, duplicate-safe customer conversions, opportunities, activities, consent, and sales handoffs."
    >
      <div className={crmStyles.crmWrap}>
        <div className={crmStyles.metricsRow}>
          <MetricCard label="Active Leads" value={String(leads.length)} />
          <MetricCard label="CRM Contacts" value={String(contacts.length)} />
          <MetricCard label="Pipeline Opportunities" value={String(opportunities.length)} />
          <MetricCard
            label="Weighted Forecast"
            value={formatCurrencyDisplay(
              openDealsTotal,
              activeOrganization?.defaultCurrency || DEFAULT_CURRENCY_CODE
            )}
          />
        </div>

        <div className={crmStyles.tabBar} role="tablist" aria-label="CRM workspace tabs">
          {[
            { id: 'leads', label: `Leads & Contacts (${leads.length})` },
            { id: 'opportunities', label: `Opportunities Pipeline (${opportunities.length})` },
            { id: 'activities', label: `Activities (${activities.length})` },
            { id: 'segmentsHistory', label: 'Segments & 360 History' }
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeTab === t.id}
              className={`${crmStyles.tabBtn} ${activeTab === t.id ? crmStyles.tabBtnActive : ''}`}
              onClick={() => setActiveTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'leads' ? (
          <LeadsContactsTab
            tenantContext={tenantContext}
            leads={leads}
            contacts={contacts}
            customers={customers}
            onRefresh={refreshAll}
          />
        ) : (
          <OpportunitiesActivitiesTab
            mode={activeTab}
            tenantContext={tenantContext}
            opportunities={opportunities}
            activities={activities}
            segments={segments}
            customers={customers}
            products={products}
            onRefresh={refreshAll}
          />
        )}
      </div>
    </ListWorkspaceTemplate>
  );
}

export default function CrmPage() {
  return (
    <RouteAccessGuard routePath="/crm">
      <CrmWorkspaceBody />
    </RouteAccessGuard>
  );
}
