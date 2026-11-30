'use client';

import { useEffect, useState } from 'react';
import shared from '@platform/shared';
import { RouteAccessGuard, StatusBadge, ValidationSummary } from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { usePermissions } from '../../hooks/usePermissions';
import { useTheme } from '../../hooks/useTheme';
import { SettingsWorkspaceTemplate } from '../../layouts';
import { organizationService } from '../../services';
import styles from '../workspace.module.css';

const { PERMISSIONS, updateOrganizationSettingsSchema } = shared;

const ORG_SETTINGS_SECTIONS = [
  { id: 'localization', label: 'Localization & Currency' },
  { id: 'fiscal', label: 'Fiscal & Structure' },
  { id: 'appearance', label: 'Workspace Appearance' }
];

function OrganizationSettingsBody() {
  const { activeOrganization, settings, settingsEtag, refreshOrganization } = useOrganization();
  const { can } = usePermissions();
  const { theme, setTheme, density, setDensity } = useTheme();
  const { success, error: notifyError } = useNotifications();

  const [activeSection, setActiveSection] = useState('localization');
  const [defaultCurrency, setDefaultCurrency] = useState(settings?.defaultCurrency || 'USD');
  const [timezone, setTimezone] = useState(settings?.timezone || 'UTC');
  const [defaultLanguage, setDefaultLanguage] = useState(settings?.defaultLanguage || 'en-US');
  const [dateFormat, setDateFormat] = useState(settings?.dateFormat || 'YYYY-MM-DD');
  const [fiscalYearStartMonth, setFiscalYearStartMonth] = useState(
    settings?.fiscalYearStartMonth || 1
  );
  const [fiscalYearStartDay, setFiscalYearStartDay] = useState(settings?.fiscalYearStartDay || 1);
  const [multiCompanyEnabled, setMultiCompanyEnabled] = useState(
    Boolean(settings?.multiCompanyEnabled)
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  useEffect(() => {
    if (!settings) return;
    setDefaultCurrency(settings.defaultCurrency || 'USD');
    setTimezone(settings.timezone || 'UTC');
    setDefaultLanguage(settings.defaultLanguage || 'en-US');
    setDateFormat(settings.dateFormat || 'YYYY-MM-DD');
    setFiscalYearStartMonth(settings.fiscalYearStartMonth || 1);
    setFiscalYearStartDay(settings.fiscalYearStartDay || 1);
    setMultiCompanyEnabled(Boolean(settings.multiCompanyEnabled));
  }, [settings]);

  const canManage = can(PERMISSIONS.ORGANIZATION_SETTINGS_MANAGE);

  async function handleSaveSettings(event) {
    event.preventDefault();
    setSaveError(null);

    const parsed = updateOrganizationSettingsSchema.safeParse({
      defaultCurrency,
      timezone,
      defaultLanguage,
      dateFormat,
      fiscalYearStartMonth,
      fiscalYearStartDay,
      multiCompanyEnabled
    });

    if (!parsed.success) {
      setSaveError({
        message: 'Check highlighted organization settings.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    const expectedIfMatch = settingsEtag || (settings?.version ? `"v${settings.version}"` : '"v1"');

    setSaving(true);
    try {
      await organizationService.updateOrganizationSettings(
        { organizationId: activeOrganization.id },
        parsed.data,
        expectedIfMatch
      );
      success('Settings saved', 'Organization configuration updated with optimistic concurrency.');
      await refreshOrganization();
    } catch (err) {
      setSaveError({
        message: err.message || 'Unable to update organization settings.',
        details: err.details || []
      });
      notifyError('Settings update blocked', err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsWorkspaceTemplate
      title="Organization Settings"
      subtitle={`Manage tenant defaults and fiscal preferences for ${activeOrganization?.name || 'Active Organization'}.`}
      statusBadge={
        <StatusBadge
          label={`Version ${settings?.version || 1}`}
          variant={canManage ? 'info' : 'neutral'}
        />
      }
      sections={ORG_SETTINGS_SECTIONS}
      activeSectionId={activeSection}
      onSelectSection={setActiveSection}
    >
      {activeSection === 'appearance' ? (
        <div className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>User Theme &amp; Enterprise Density</h2>
          <p className={styles.mutedCopy}>
            Theme tokens update dynamically without altering business logic or requiring reload.
          </p>

          <div className={styles.formGrid}>
            <div className={styles.fieldGroup}>
              <label htmlFor="pref-theme" className={styles.label}>
                Platform Palette
              </label>
              <select
                id="pref-theme"
                className={styles.select}
                value={theme}
                onChange={(e) => setTheme(e.target.value)}
              >
                <option value="ocean-blue">Ocean Blue (Light Default)</option>
                <option value="midnight-navy">Midnight Navy (Dark)</option>
              </select>
            </div>

            <div className={styles.fieldGroup}>
              <label htmlFor="pref-density" className={styles.label}>
                Workspace Density
              </label>
              <select
                id="pref-density"
                className={styles.select}
                value={density}
                onChange={(e) => setDensity(e.target.value)}
              >
                <option value="comfortable">Standard Enterprise</option>
                <option value="compact">Compact High-Density</option>
              </select>
            </div>
          </div>
        </div>
      ) : (
        <form className={styles.fieldStack} onSubmit={handleSaveSettings} noValidate>
          <h2 className={styles.sectionHeading}>
            {activeSection === 'localization'
              ? 'Localization, Currency & Formatting'
              : 'Fiscal Calendar & Multi-Company Structure'}
          </h2>

          {!canManage ? (
            <StatusBadge
              label="Read-Only Preview (Requires organization.settings.manage to edit)"
              variant="warning"
            />
          ) : null}

          {saveError ? (
            <ValidationSummary message={saveError.message} details={saveError.details} />
          ) : null}

          {activeSection === 'localization' ? (
            <div className={styles.formGrid}>
              <div className={styles.fieldGroup}>
                <label htmlFor="set-currency" className={styles.label}>
                  Base Currency (ISO)
                </label>
                <input
                  id="set-currency"
                  type="text"
                  maxLength={3}
                  className={styles.input}
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
                  disabled={!canManage}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="set-timezone" className={styles.label}>
                  Default Timezone
                </label>
                <input
                  id="set-timezone"
                  type="text"
                  className={styles.input}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  disabled={!canManage}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="set-lang" className={styles.label}>
                  Default Language Locale
                </label>
                <input
                  id="set-lang"
                  type="text"
                  className={styles.input}
                  value={defaultLanguage}
                  onChange={(e) => setDefaultLanguage(e.target.value)}
                  disabled={!canManage}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="set-datefmt" className={styles.label}>
                  Date Format
                </label>
                <input
                  id="set-datefmt"
                  type="text"
                  className={styles.input}
                  value={dateFormat}
                  onChange={(e) => setDateFormat(e.target.value)}
                  disabled={!canManage}
                />
              </div>
            </div>
          ) : (
            <div className={styles.formGrid}>
              <div className={styles.fieldGroup}>
                <label htmlFor="set-fy-month" className={styles.label}>
                  Fiscal Start Month
                </label>
                <input
                  id="set-fy-month"
                  type="number"
                  min={1}
                  max={12}
                  className={styles.input}
                  value={fiscalYearStartMonth}
                  onChange={(e) => setFiscalYearStartMonth(Number(e.target.value))}
                  disabled={!canManage}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="set-fy-day" className={styles.label}>
                  Fiscal Start Day
                </label>
                <input
                  id="set-fy-day"
                  type="number"
                  min={1}
                  max={31}
                  className={styles.input}
                  value={fiscalYearStartDay}
                  onChange={(e) => setFiscalYearStartDay(Number(e.target.value))}
                  disabled={!canManage}
                />
              </div>

              <div className={styles.fieldGroup}>
                <label htmlFor="set-multicompany" className={styles.label}>
                  Multi-Company Accounting Mode
                </label>
                <select
                  id="set-multicompany"
                  className={styles.select}
                  value={multiCompanyEnabled ? 'true' : 'false'}
                  onChange={(e) => setMultiCompanyEnabled(e.target.value === 'true')}
                  disabled={!canManage}
                >
                  <option value="false">Single Primary Entity</option>
                  <option value="true">Multi-Company Enabled</option>
                </select>
              </div>
            </div>
          )}

          {canManage ? (
            <div>
              <button type="submit" className={styles.primaryBtn} disabled={saving}>
                {saving ? 'Saving Settings...' : 'Save Configuration'}
              </button>
            </div>
          ) : null}
        </form>
      )}
    </SettingsWorkspaceTemplate>
  );
}

export default function OrganizationSettingsPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Organization Settings"
      anyPermissions={[PERMISSIONS.ORGANIZATION_SETTINGS_VIEW]}
    >
      <OrganizationSettingsBody />
    </RouteAccessGuard>
  );
}
