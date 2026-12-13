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
import { crmService } from '../../services';
import crmStyles from './crm.module.css';

const { PERMISSIONS } = shared;

function oppVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'WON':
    case 'COMPLETED':
    case 'ACTIVE':
      return 'success';
    case 'OPEN':
    case 'PROPOSAL':
    case 'NEGOTIATION':
    case 'PLANNED':
      return 'warning';
    case 'LOST':
    case 'CANCELLED':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function OpportunitiesActivitiesTab({
  mode = 'opportunities',
  tenantContext,
  opportunities = [],
  activities = [],
  segments = [],
  customers = [],
  products = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [oppForm, setOppForm] = useState({
    title: '',
    customerId: '',
    stage: 'QUALIFICATION',
    expectedAmount: '12000.00'
  });

  const [actForm, setActForm] = useState({
    activityType: 'CALL',
    subject: '',
    customerId: '',
    opportunityId: ''
  });

  const [segForm, setSegForm] = useState({
    segmentCode: 'VIP-RETAIL',
    name: 'VIP Enterprise Accounts',
    segmentType: 'CAMPAIGN'
  });

  const [historyCustomerId, setHistoryCustomerId] = useState('');
  const [customerHistory, setCustomerHistory] = useState(null);

  const handleCreateOpp = async (e) => {
    e.preventDefault();
    if (!oppForm.customerId) {
      notify.error('Select a shared customer first.');
      return;
    }
    setBusy(true);
    try {
      const created = await crmService.createOpportunity(tenantContext, oppForm);
      notify.success(`Created opportunity ${created.opportunity_number}`);
      setOppForm((p) => ({ ...p, title: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create opportunity');
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceStage = async (opp, nextStage) => {
    setBusy(true);
    try {
      await crmService.updateOpportunity(tenantContext, opp.id, {
        stage: nextStage,
        expectedVersion: opp.version
      });
      notify.success(`${opp.opportunity_number} -> ${nextStage}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to advance stage');
    } finally {
      setBusy(false);
    }
  };

  const handleHandoffToQuote = async (opp) => {
    const firstProd = products[0];
    if (!firstProd) {
      notify.error(
        'At least one active catalog product is required to generate a Sales Quotation.'
      );
      return;
    }
    setBusy(true);
    try {
      const res = await crmService.convertOpportunityToQuotation(tenantContext, opp.id, {
        notes: `Generated from CRM Deal ${opp.opportunity_number}`,
        lines: [
          {
            productId: firstProd.id,
            uomId: firstProd.defaultUomId,
            quantity: '1',
            unitPrice: opp.expected_amount || '100.0000'
          }
        ]
      });
      notify.success(`Sales Quotation ${res.quotation?.quotationNumber || ''} created`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Quotation handoff failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLogActivity = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await crmService.createActivity(tenantContext, {
        ...actForm,
        customerId: actForm.customerId || null,
        opportunityId: actForm.opportunityId || null
      });
      notify.success('CRM activity logged');
      setActForm((p) => ({ ...p, subject: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Failed to log activity');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteActivity = async (act) => {
    setBusy(true);
    try {
      await crmService.completeActivity(tenantContext, act.id, {
        status: 'COMPLETED',
        outcome: 'Completed with next follow-up scheduled',
        expectedVersion: act.version
      });
      notify.success('Activity completed');
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to complete activity');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSegment = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await crmService.createSegment(tenantContext, segForm);
      notify.success(`Segment ${segForm.segmentCode} created`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create segment');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadHistory360 = async () => {
    if (!historyCustomerId) return;
    setBusy(true);
    try {
      const res = await crmService.getCustomerHistory360(tenantContext, historyCustomerId);
      setCustomerHistory(res);
    } catch (err) {
      notify.error(err?.message || 'Unable to fetch customer 360 history');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'activities') {
    return (
      <div className={crmStyles.sectionStack}>
        <PermissionGate anyPermissions={[PERMISSIONS.CRM_ACTIVITY_MANAGE]}>
          <form className={crmStyles.panelCard} onSubmit={handleLogActivity}>
            <h3 className={crmStyles.panelTitle}>Schedule / Log Commercial Activity</h3>
            <div className={crmStyles.formGrid}>
              <FormField label="Activity Type">
                <SelectInput
                  value={actForm.activityType}
                  onChange={(e) => setActForm((p) => ({ ...p, activityType: e.target.value }))}
                >
                  <option value="CALL">Call</option>
                  <option value="MEETING">Meeting</option>
                  <option value="EMAIL">Email</option>
                  <option value="FOLLOW_UP">Follow-Up</option>
                  <option value="NOTE">Note</option>
                </SelectInput>
              </FormField>
              <FormField label="Subject" required>
                <TextInput
                  value={actForm.subject}
                  onChange={(e) => setActForm((p) => ({ ...p, subject: e.target.value }))}
                />
              </FormField>
              <FormField label="Customer">
                <SelectInput
                  value={actForm.customerId}
                  onChange={(e) => setActForm((p) => ({ ...p, customerId: e.target.value }))}
                >
                  <option value="">Select Customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customerCode} — {c.name}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
              <FormField label="Opportunity">
                <SelectInput
                  value={actForm.opportunityId}
                  onChange={(e) => setActForm((p) => ({ ...p, opportunityId: e.target.value }))}
                >
                  <option value="">Optional Deal</option>
                  {opportunities.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.opportunity_number} — {o.title}
                    </option>
                  ))}
                </SelectInput>
              </FormField>
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              Log Activity
            </Button>
          </form>
        </PermissionGate>

        <div className={crmStyles.panelCard}>
          <h3 className={crmStyles.panelTitle}>Commercial Activities ({activities.length})</h3>
          {activities.length === 0 ? (
            <EmptyState
              title="No commercial activities logged yet"
              description="Log a call, meeting, or follow-up linked to a lead, customer, or opportunity."
            />
          ) : (
            <DataTable
              columns={[
                {
                  key: 'activity_type',
                  header: 'Type',
                  render: (a) => <strong>{a.activity_type}</strong>
                },
                { key: 'subject', header: 'Subject', render: (a) => a.subject },
                {
                  key: 'status',
                  header: 'Status',
                  render: (a) => <StatusBadge status={a.status} variant={oppVariant(a.status)} />
                },
                {
                  key: 'actions',
                  header: 'Complete',
                  render: (a) =>
                    a.status === 'PLANNED' ? (
                      <Button size="sm" onClick={() => handleCompleteActivity(a)} disabled={busy}>
                        Mark Completed
                      </Button>
                    ) : (
                      a.outcome || 'Done'
                    )
                }
              ]}
              rows={activities}
              rowKey={(a) => a.id}
            />
          )}
        </div>
      </div>
    );
  }

  if (mode === 'segmentsHistory') {
    return (
      <div className={crmStyles.sectionStack}>
        <PermissionGate anyPermissions={[PERMISSIONS.CRM_SEGMENT_MANAGE]}>
          <form className={crmStyles.panelCard} onSubmit={handleCreateSegment}>
            <h3 className={crmStyles.panelTitle}>
              Customer &amp; Campaign Segmentation ({segments.length})
            </h3>
            <div className={crmStyles.formGrid}>
              <FormField label="Segment Code" required>
                <TextInput
                  value={segForm.segmentCode}
                  onChange={(e) => setSegForm((p) => ({ ...p, segmentCode: e.target.value }))}
                />
              </FormField>
              <FormField label="Segment Name" required>
                <TextInput
                  value={segForm.name}
                  onChange={(e) => setSegForm((p) => ({ ...p, name: e.target.value }))}
                />
              </FormField>
              <FormField label="Segment Type">
                <SelectInput
                  value={segForm.segmentType}
                  onChange={(e) => setSegForm((p) => ({ ...p, segmentType: e.target.value }))}
                >
                  <option value="CAMPAIGN">Campaign (Consent-Enforced)</option>
                  <option value="STATIC">Static List</option>
                  <option value="DYNAMIC">Dynamic Rule</option>
                </SelectInput>
              </FormField>
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              Create Segment
            </Button>
          </form>
        </PermissionGate>

        <div className={crmStyles.panelCard}>
          <h3 className={crmStyles.panelTitle}>Customer 360 Commercial Timeline</h3>
          <div className={crmStyles.actionRow}>
            <SelectInput
              value={historyCustomerId}
              onChange={(e) => setHistoryCustomerId(e.target.value)}
            >
              <option value="">Select Shared Customer...</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customerCode} — {c.name}
                </option>
              ))}
            </SelectInput>
            <Button
              variant="primary"
              onClick={handleLoadHistory360}
              disabled={busy || !historyCustomerId}
            >
              Load 360 History
            </Button>
          </div>
          {customerHistory ? (
            <DataTable
              columns={[
                {
                  key: 'metric',
                  header: 'CRM / Sales Domain',
                  render: (r) => <strong>{r.metric}</strong>
                },
                { key: 'count', header: 'Records Linked', render: (r) => r.count }
              ]}
              rows={[
                { metric: 'Linked Contacts', count: customerHistory.contacts?.length || 0 },
                { metric: 'Opportunities', count: customerHistory.opportunities?.length || 0 },
                { metric: 'Commercial Activities', count: customerHistory.activities?.length || 0 },
                { metric: 'Phase 25 Sales Orders', count: customerHistory.salesOrders?.length || 0 }
              ]}
              rowKey={(r) => r.metric}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={crmStyles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.CRM_OPPORTUNITY_MANAGE]}>
        <form className={crmStyles.panelCard} onSubmit={handleCreateOpp}>
          <h3 className={crmStyles.panelTitle}>Create Sales Pipeline Opportunity</h3>
          <div className={crmStyles.formGrid}>
            <FormField label="Opportunity Title" required>
              <TextInput
                value={oppForm.title}
                onChange={(e) => setOppForm((p) => ({ ...p, title: e.target.value }))}
              />
            </FormField>
            <FormField label="Shared Customer" required>
              <SelectInput
                value={oppForm.customerId}
                onChange={(e) => setOppForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                <option value="">Select Customer...</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Initial Stage">
              <SelectInput
                value={oppForm.stage}
                onChange={(e) => setOppForm((p) => ({ ...p, stage: e.target.value }))}
              >
                <option value="QUALIFICATION">Qualification (20%)</option>
                <option value="PROPOSAL">Proposal (50%)</option>
                <option value="NEGOTIATION">Negotiation (75%)</option>
              </SelectInput>
            </FormField>
            <FormField label="Expected Value">
              <TextInput
                value={oppForm.expectedAmount}
                onChange={(e) => setOppForm((p) => ({ ...p, expectedAmount: e.target.value }))}
              />
            </FormField>
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            Create Opportunity
          </Button>
        </form>
      </PermissionGate>

      <div className={crmStyles.panelCard}>
        <h3 className={crmStyles.panelTitle}>Sales Pipeline ({opportunities.length})</h3>
        {opportunities.length === 0 ? (
          <EmptyState
            title="No open CRM opportunities yet"
            description="Create an opportunity above or convert a qualified lead."
          />
        ) : (
          <DataTable
            columns={[
              {
                key: 'opportunity_number',
                header: 'Deal #',
                render: (o) => <strong>{o.opportunity_number}</strong>
              },
              { key: 'title', header: 'Title', render: (o) => o.title },
              {
                key: 'stage',
                header: 'Stage',
                render: (o) => `${o.stage} (${Number(o.probability_pct)}%)`
              },
              {
                key: 'weighted_amount',
                header: 'Weighted Forecast',
                render: (o) => `${o.weighted_amount} ${o.currency_code}`
              },
              {
                key: 'status',
                header: 'Status',
                render: (o) => <StatusBadge status={o.status} variant={oppVariant(o.status)} />
              },
              {
                key: 'actions',
                header: 'Pipeline & Sales Handoff',
                render: (o) => (
                  <div className={crmStyles.actionRow}>
                    {o.status === 'OPEN' && o.stage === 'QUALIFICATION' ? (
                      <Button
                        size="sm"
                        onClick={() => handleAdvanceStage(o, 'PROPOSAL')}
                        disabled={busy}
                      >
                        Move to Proposal
                      </Button>
                    ) : null}
                    {o.status === 'OPEN' && o.stage === 'PROPOSAL' ? (
                      <Button
                        size="sm"
                        onClick={() => handleAdvanceStage(o, 'WON')}
                        disabled={busy}
                      >
                        Mark Won
                      </Button>
                    ) : null}
                    {!o.sales_quotation_id && o.status !== 'LOST' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.CRM_OPPORTUNITY_HANDOFF]}>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleHandoffToQuote(o)}
                          disabled={busy}
                        >
                          Send to Sales Quote
                        </Button>
                      </PermissionGate>
                    ) : o.sales_quotation_id ? (
                      'Quoted'
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={opportunities}
            rowKey={(o) => o.id}
          />
        )}
      </div>
    </div>
  );
}
