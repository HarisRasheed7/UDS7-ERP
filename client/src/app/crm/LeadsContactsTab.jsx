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

function crmBadgeVariant(status) {
  switch (String(status || '').toUpperCase()) {
    case 'QUALIFIED':
    case 'CONVERTED':
    case 'ACTIVE':
    case 'WON':
    case 'COMPLETED':
      return 'success';
    case 'CONTACTED':
    case 'PROPOSAL':
    case 'NEGOTIATION':
    case 'PLANNED':
      return 'warning';
    case 'DISQUALIFIED':
    case 'LOST':
    case 'CANCELLED':
    case 'INACTIVE':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function LeadsContactsTab({
  tenantContext,
  leads = [],
  contacts = [],
  customers = [],
  onRefresh
}) {
  const notify = useNotifications();
  const [busy, setBusy] = useState(false);

  const [leadForm, setLeadForm] = useState({
    fullName: '',
    companyName: '',
    email: '',
    phone: '',
    source: 'INBOUND',
    estimatedValue: '5000.00',
    consentEmail: true,
    doNotContact: false
  });

  const [contactForm, setContactForm] = useState({
    customerId: '',
    fullName: '',
    jobTitle: '',
    email: '',
    phone: '',
    consentEmail: true,
    consentSms: false,
    doNotContact: false
  });

  const handleCreateLead = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await crmService.createLead(tenantContext, {
        ...leadForm,
        email: leadForm.email || null,
        phone: leadForm.phone || null,
        companyName: leadForm.companyName || null
      });
      notify.success(`Captured lead ${created.lead_number}`);
      setLeadForm((p) => ({ ...p, fullName: '', companyName: '', email: '', phone: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to capture lead');
    } finally {
      setBusy(false);
    }
  };

  const handleQualifyLead = async (lead) => {
    setBusy(true);
    try {
      await crmService.updateLead(tenantContext, lead.id, {
        status: 'QUALIFIED',
        qualificationScore: Math.max(75, Number(lead.qualification_score || 0)),
        expectedVersion: lead.version
      });
      notify.success(`Lead ${lead.lead_number} marked QUALIFIED`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to qualify lead');
    } finally {
      setBusy(false);
    }
  };

  const handleConvertLead = async (lead) => {
    setBusy(true);
    try {
      const res = await crmService.convertLead(tenantContext, lead.id, {
        createCustomerIfMissing: true,
        createOpportunity: true,
        expectedVersion: lead.version
      });
      notify.success(
        `Converted ${lead.lead_number} (${res.resolutionMode}) -> ${res.opportunity?.opportunity_number || 'Customer Linked'}`
      );
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Lead conversion failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateContact = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await crmService.createContact(tenantContext, {
        ...contactForm,
        customerId: contactForm.customerId || null,
        email: contactForm.email || null,
        phone: contactForm.phone || null
      });
      notify.success('CRM contact added');
      setContactForm((p) => ({ ...p, fullName: '', jobTitle: '', email: '', phone: '' }));
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to create CRM contact');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDnc = async (contact) => {
    setBusy(true);
    try {
      await crmService.updateContact(tenantContext, contact.id, {
        doNotContact: !contact.do_not_contact,
        expectedVersion: contact.version
      });
      notify.success(`Updated Do-Not-Contact preference for ${contact.full_name}`);
      await onRefresh();
    } catch (err) {
      notify.error(err?.message || 'Unable to update consent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={crmStyles.sectionStack}>
      <PermissionGate anyPermissions={[PERMISSIONS.CRM_LEAD_MANAGE]}>
        <form className={crmStyles.panelCard} onSubmit={handleCreateLead}>
          <h3 className={crmStyles.panelTitle}>Capture New Commercial Lead</h3>
          <div className={crmStyles.formGrid}>
            <FormField label="Full Name" required>
              <TextInput
                value={leadForm.fullName}
                onChange={(e) => setLeadForm((p) => ({ ...p, fullName: e.target.value }))}
              />
            </FormField>
            <FormField label="Company Name">
              <TextInput
                value={leadForm.companyName}
                onChange={(e) => setLeadForm((p) => ({ ...p, companyName: e.target.value }))}
              />
            </FormField>
            <FormField label="Email">
              <TextInput
                type="email"
                value={leadForm.email}
                onChange={(e) => setLeadForm((p) => ({ ...p, email: e.target.value }))}
              />
            </FormField>
            <FormField label="Phone">
              <TextInput
                value={leadForm.phone}
                onChange={(e) => setLeadForm((p) => ({ ...p, phone: e.target.value }))}
              />
            </FormField>
            <FormField label="Source">
              <SelectInput
                value={leadForm.source}
                onChange={(e) => setLeadForm((p) => ({ ...p, source: e.target.value }))}
              >
                <option value="INBOUND">Inbound</option>
                <option value="OUTBOUND">Outbound</option>
                <option value="REFERRAL">Referral</option>
                <option value="WEB">Web</option>
                <option value="EVENT">Event</option>
                <option value="PARTNER">Partner</option>
              </SelectInput>
            </FormField>
            <FormField label="Estimated Value">
              <TextInput
                value={leadForm.estimatedValue}
                onChange={(e) => setLeadForm((p) => ({ ...p, estimatedValue: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={crmStyles.actionRow}>
            <label className={crmStyles.checkboxLabel}>
              <input
                type="checkbox"
                checked={leadForm.consentEmail}
                onChange={(e) => setLeadForm((p) => ({ ...p, consentEmail: e.target.checked }))}
              />
              Email Opt-In Consent
            </label>
            <Button type="submit" variant="primary" disabled={busy}>
              Save Lead
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={crmStyles.panelCard}>
        <h3 className={crmStyles.panelTitle}>Leads Pipeline ({leads.length})</h3>
        {leads.length === 0 ? (
          <EmptyState
            title="No CRM leads captured yet"
            description="Capture an inbound or outbound lead above to begin qualification."
          />
        ) : (
          <DataTable
            columns={[
              {
                key: 'lead_number',
                header: 'Lead #',
                render: (r) => <strong>{r.lead_number}</strong>
              },
              { key: 'full_name', header: 'Contact', render: (r) => r.full_name },
              { key: 'company_name', header: 'Company', render: (r) => r.company_name || '—' },
              { key: 'email', header: 'Email', render: (r) => r.email || '—' },
              {
                key: 'estimated_value',
                header: 'Est. Value',
                render: (r) => `${r.estimated_value} ${r.currency_code}`
              },
              {
                key: 'status',
                header: 'Status',
                render: (r) => <StatusBadge status={r.status} variant={crmBadgeVariant(r.status)} />
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (r) => (
                  <div className={crmStyles.actionRow}>
                    {r.status !== 'CONVERTED' && r.status !== 'QUALIFIED' ? (
                      <Button size="sm" onClick={() => handleQualifyLead(r)} disabled={busy}>
                        Qualify
                      </Button>
                    ) : null}
                    {r.status !== 'CONVERTED' && r.status !== 'DISQUALIFIED' ? (
                      <PermissionGate anyPermissions={[PERMISSIONS.CRM_LEAD_CONVERT]}>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => handleConvertLead(r)}
                          disabled={busy}
                        >
                          Convert to Customer/Deal
                        </Button>
                      </PermissionGate>
                    ) : null}
                  </div>
                )
              }
            ]}
            rows={leads}
            rowKey={(r) => r.id}
          />
        )}
      </div>

      <PermissionGate anyPermissions={[PERMISSIONS.CRM_CONTACT_MANAGE]}>
        <form className={crmStyles.panelCard} onSubmit={handleCreateContact}>
          <h3 className={crmStyles.panelTitle}>Add Customer Contact &amp; Consent Record</h3>
          <div className={crmStyles.formGrid}>
            <FormField label="Shared Customer">
              <SelectInput
                value={contactForm.customerId}
                onChange={(e) => setContactForm((p) => ({ ...p, customerId: e.target.value }))}
              >
                <option value="">Unlinked Contact</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode} — {c.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label="Full Name" required>
              <TextInput
                value={contactForm.fullName}
                onChange={(e) => setContactForm((p) => ({ ...p, fullName: e.target.value }))}
              />
            </FormField>
            <FormField label="Job Title">
              <TextInput
                value={contactForm.jobTitle}
                onChange={(e) => setContactForm((p) => ({ ...p, jobTitle: e.target.value }))}
              />
            </FormField>
            <FormField label="Email">
              <TextInput
                type="email"
                value={contactForm.email}
                onChange={(e) => setContactForm((p) => ({ ...p, email: e.target.value }))}
              />
            </FormField>
          </div>
          <div className={crmStyles.actionRow}>
            <label className={crmStyles.checkboxLabel}>
              <input
                type="checkbox"
                checked={contactForm.consentEmail}
                onChange={(e) => setContactForm((p) => ({ ...p, consentEmail: e.target.checked }))}
              />
              Email Opt-In
            </label>
            <label className={crmStyles.checkboxLabel}>
              <input
                type="checkbox"
                checked={contactForm.doNotContact}
                onChange={(e) => setContactForm((p) => ({ ...p, doNotContact: e.target.checked }))}
              />
              Do Not Contact
            </label>
            <Button type="submit" variant="primary" disabled={busy}>
              Save Contact
            </Button>
          </div>
        </form>
      </PermissionGate>

      <div className={crmStyles.panelCard}>
        <h3 className={crmStyles.panelTitle}>
          CRM Contacts &amp; Privacy Preferences ({contacts.length})
        </h3>
        {contacts.length === 0 ? (
          <EmptyState
            title="No CRM contacts recorded yet"
            description="Add a customer contact directly or convert a qualified lead."
          />
        ) : (
          <DataTable
            columns={[
              { key: 'full_name', header: 'Name', render: (c) => <strong>{c.full_name}</strong> },
              { key: 'job_title', header: 'Role', render: (c) => c.job_title || '—' },
              { key: 'email', header: 'Email', render: (c) => c.email || '—' },
              {
                key: 'consent',
                header: 'Privacy',
                render: (c) => (
                  <StatusBadge
                    status={
                      c.do_not_contact
                        ? 'DO_NOT_CONTACT'
                        : c.consent_email
                          ? 'OPTED_IN'
                          : 'EMAIL_OPT_OUT'
                    }
                    variant={c.do_not_contact ? 'danger' : c.consent_email ? 'success' : 'warning'}
                  />
                )
              },
              {
                key: 'actions',
                header: 'Consent',
                render: (c) => (
                  <Button size="sm" onClick={() => handleToggleDnc(c)} disabled={busy}>
                    {c.do_not_contact ? 'Clear DNC' : 'Set DNC'}
                  </Button>
                )
              }
            ]}
            rows={contacts}
            rowKey={(c) => c.id}
          />
        )}
      </div>
    </div>
  );
}
