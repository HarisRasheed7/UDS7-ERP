'use client';

import { useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  FormField,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextInput,
  ValidationSummary
} from '../../components';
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
  const {
    theme,
    availableThemes,
    appearanceMode,
    contrast,
    density,
    setTheme,
    setAppearanceMode,
    setContrast,
    setDensity
  } = useTheme();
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
          <h2 className={styles.sectionHeading}>User Theme, Mode &amp; Accessibility</h2>
          <p className={styles.mutedCopy}>
            All built-in palettes and contrast profiles apply dynamically through CSS variables
            without modifying domain business logic.
          </p>

          <div className={styles.formGrid}>
            <FormField id="pref-theme" label="Platform Palette">
              <SelectInput value={theme} onChange={(e) => setTheme(e.target.value)}>
                {availableThemes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </SelectInput>
            </FormField>

            <FormField id="pref-mode" label="Light / Dark Mode">
              <SelectInput
                value={appearanceMode}
                onChange={(e) => setAppearanceMode(e.target.value)}
              >
                <option value="light">Light Variant</option>
                <option value="dark">Dark Variant</option>
                <option value="system">System Preference (OS)</option>
              </SelectInput>
            </FormField>

            <FormField id="pref-density" label="Workspace Density">
              <SelectInput value={density} onChange={(e) => setDensity(e.target.value)}>
                <option value="comfortable">Standard Enterprise</option>
                <option value="compact">Compact High-Density</option>
              </SelectInput>
            </FormField>

            <FormField id="pref-contrast" label="Accessibility Contrast">
              <SelectInput value={contrast} onChange={(e) => setContrast(e.target.value)}>
                <option value="standard">Standard Contrast (WCAG AA)</option>
                <option value="high">High-Contrast Focus &amp; Borders</option>
              </SelectInput>
            </FormField>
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
              <FormField id="set-currency" label="Base Currency (ISO)" required>
                <TextInput
                  maxLength={3}
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value.toUpperCase())}
                  disabled={!canManage}
                  readOnly={!canManage}
                />
              </FormField>

              <FormField id="set-timezone" label="Default Timezone" required>
                <TextInput
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  disabled={!canManage}
                  readOnly={!canManage}
                />
              </FormField>

              <FormField id="set-lang" label="Default Language Locale" required>
                <TextInput
                  value={defaultLanguage}
                  onChange={(e) => setDefaultLanguage(e.target.value)}
                  disabled={!canManage}
                  readOnly={!canManage}
                />
              </FormField>

              <FormField id="set-datefmt" label="Date Format" required>
                <TextInput
                  value={dateFormat}
                  onChange={(e) => setDateFormat(e.target.value)}
                  disabled={!canManage}
                  readOnly={!canManage}
                />
              </FormField>
            </div>
          ) : (
            <div className={styles.formGrid}>
              <FormField id="set-fy-month" label="Fiscal Start Month" required>
                <TextInput
                  type="number"
                  min={1}
                  max={12}
                  value={fiscalYearStartMonth}
                  onChange={(e) => setFiscalYearStartMonth(Number(e.target.value))}
                  disabled={!canManage}
                />
              </FormField>

              <FormField id="set-fy-day" label="Fiscal Start Day" required>
                <TextInput
                  type="number"
                  min={1}
                  max={31}
                  value={fiscalYearStartDay}
                  onChange={(e) => setFiscalYearStartDay(Number(e.target.value))}
                  disabled={!canManage}
                />
              </FormField>

              <FormField id="set-multicompany" label="Multi-Company Accounting Mode">
                <SelectInput
                  value={multiCompanyEnabled ? 'true' : 'false'}
                  onChange={(e) => setMultiCompanyEnabled(e.target.value === 'true')}
                  disabled={!canManage}
                >
                  <option value="false">Single Primary Entity</option>
                  <option value="true">Multi-Company Enabled</option>
                </SelectInput>
              </FormField>
            </div>
          )}

          {canManage ? (
            <div>
              <Button type="submit" variant="primary" loading={saving}>
                {saving ? 'Saving Settings...' : 'Save Configuration'}
              </Button>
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
