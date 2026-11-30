'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import shared from '@platform/shared';
import { RouteAccessGuard, StatusBadge } from '../../../components';
import { useNotifications } from '../../../hooks/useNotifications';
import { useOrganization } from '../../../hooks/useOrganization';
import { FormWorkspaceTemplate } from '../../../layouts';
import styles from '../../workspace.module.css';

const { createOrganizationSchema } = shared;

export default function ProvisionOrganizationPage() {
  const router = useRouter();
  const { provisionAndSelectOrganization } = useOrganization();
  const { success, error: notifyError } = useNotifications();

  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [defaultCurrency, setDefaultCurrency] = useState('USD');
  const [timezone, setTimezone] = useState('UTC');
  const [locale, setLocale] = useState('en-US');
  const [fiscalYearStartMonth, setFiscalYearStartMonth] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setValidationError(null);

    const parsed = createOrganizationSchema.safeParse({
      code,
      name,
      legalName: legalName.trim() ? legalName.trim() : undefined,
      defaultCurrency,
      timezone,
      locale,
      fiscalYearStartMonth
    });

    if (!parsed.success) {
      setValidationError({
        message: 'Correct highlighted tenant provisioning fields.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      const created = await provisionAndSelectOrganization(parsed.data);
      success(
        'Organization provisioned',
        `${created.organization?.name} initialized with default company, HQ branch, and owner roles.`
      );
      router.push('/');
    } catch (err) {
      setValidationError({
        message: err.message || 'Unable to provision organization.',
        details: err.details || []
      });
      notifyError('Provisioning failed', err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <RouteAccessGuard requiresAuth requiresOrg={false} title="Provision Organization">
      <FormWorkspaceTemplate
        title="Provision New Organization"
        subtitle="Creates an isolated PostgreSQL tenant, default company, HQ branch, initial fiscal calendar, and seeded system roles."
        statusBadge={<StatusBadge label="Tenant Setup" variant="info" />}
        validationError={validationError}
        onSubmit={handleSubmit}
        submitLabel="Provision Organization"
        submitting={submitting}
        secondaryActions={
          <Link href="/" className={styles.secondaryBtn}>
            Cancel
          </Link>
        }
      >
        <div className={styles.formGrid}>
          <div className={styles.fieldGroup}>
            <label htmlFor="org-code" className={styles.label}>
              Organization Code (Slug)
            </label>
            <input
              id="org-code"
              type="text"
              className={styles.input}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="acme-holdings"
              required
            />
            <span className={styles.helpText}>
              Lowercase letters, numbers, hyphens, or underscores.
            </span>
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-name" className={styles.label}>
              Organization Display Name
            </label>
            <input
              id="org-name"
              type="text"
              className={styles.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Global Holdings"
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-legal-name" className={styles.label}>
              Registered Legal Name (Optional)
            </label>
            <input
              id="org-legal-name"
              type="text"
              className={styles.input}
              value={legalName}
              onChange={(e) => setLegalName(e.target.value)}
              placeholder="Acme Global Holdings Inc."
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-currency" className={styles.label}>
              Base Currency
            </label>
            <input
              id="org-currency"
              type="text"
              maxLength={3}
              className={styles.input}
              value={defaultCurrency}
              onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-timezone" className={styles.label}>
              Default Timezone
            </label>
            <input
              id="org-timezone"
              type="text"
              className={styles.input}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-locale" className={styles.label}>
              Default Locale
            </label>
            <input
              id="org-locale"
              type="text"
              className={styles.input}
              value={locale}
              onChange={(e) => setLocale(e.target.value)}
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="org-fy-month" className={styles.label}>
              Fiscal Year Start Month (1–12)
            </label>
            <input
              id="org-fy-month"
              type="number"
              min={1}
              max={12}
              className={styles.input}
              value={fiscalYearStartMonth}
              onChange={(e) => setFiscalYearStartMonth(Number(e.target.value))}
              required
            />
          </div>
        </div>
      </FormWorkspaceTemplate>
    </RouteAccessGuard>
  );
}
