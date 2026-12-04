'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  Drawer,
  EmptyState,
  FilterBar,
  FormField,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { configurationService } from '../../services';
import cfgStyles from './configuration.module.css';
import styles from '../workspace.module.css';

const { NUMBERING_RESET_POLICIES, NUMBERING_SCOPES, PERMISSIONS, WRITABLE_CONFIG_SCOPES } = shared;

function parseRawConfigInput(rawText, valueType) {
  if (valueType === 'BOOLEAN') {
    if (rawText === 'true' || rawText === true) return true;
    if (rawText === 'false' || rawText === false) return false;
    return rawText;
  }
  if (valueType === 'INTEGER') {
    return Number(rawText);
  }
  if (valueType === 'JSON') {
    return JSON.parse(String(rawText));
  }
  return rawText;
}

function formatConfigDisplay(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true (Enabled)' : 'false (Disabled)';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function ConfigurationWorkspaceBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('inspector');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [configItems, setConfigItems] = useState([]);
  const [modules, setModules] = useState([]);
  const [featureFlags, setFeatureFlags] = useState([]);
  const [numberingSeries, setNumberingSeries] = useState([]);

  // Inspector & Override Drawer
  const [inspectItem, setInspectItem] = useState(null);
  const [revisions, setRevisions] = useState([]);
  const [entryEtag, setEntryEtag] = useState(null);
  const [overrideScope, setOverrideScope] = useState('ORGANIZATION');
  const [overrideScopeId, setOverrideScopeId] = useState('');
  const [overrideValueText, setOverrideValueText] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideLock, setOverrideLock] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);
  const [overrideError, setOverrideError] = useState(null);

  // Feature Flag Modal
  const [flagOpen, setFlagOpen] = useState(false);
  const [flagForm, setFlagForm] = useState({
    flagKey: '',
    name: '',
    description: '',
    scopeType: 'ORGANIZATION',
    scopeId: '',
    isEnabled: 'true',
    rolloutPercent: '100'
  });
  const [flagSubmitting, setFlagSubmitting] = useState(false);
  const [flagError, setFlagError] = useState(null);

  // Numbering Series Modal
  const [numOpen, setNumOpen] = useState(false);
  const [numForm, setNumForm] = useState({
    documentType: 'INVOICE',
    scopeType: 'ORGANIZATION',
    scopeId: '',
    prefix: 'INV-',
    suffix: '',
    paddingLength: '6',
    nextSequence: '1',
    includeFiscalYear: 'true',
    resetPolicy: 'YEARLY'
  });
  const [numSubmitting, setNumSubmitting] = useState(false);
  const [numError, setNumError] = useState(null);

  const loadAll = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [inspectRes, modRes, flagRes, numRes] = await Promise.all([
        configurationService.inspectConfiguration(),
        configurationService.listModules(),
        configurationService.listFeatureFlags(),
        configurationService.listNumberingSeries()
      ]);
      setConfigItems(inspectRes.data?.items || []);
      setModules(modRes.data?.modules || []);
      setFeatureFlags(flagRes.data?.featureFlags || []);
      setNumberingSeries(numRes.data?.series || []);
    } catch (err) {
      setError(err.message || 'Unable to load configuration & module registry.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function openConfigInspector(item) {
    setInspectItem(item);
    setOverrideScope('ORGANIZATION');
    setOverrideScopeId('');
    setOverrideValueText(
      typeof item.effectiveValue === 'object'
        ? JSON.stringify(item.effectiveValue)
        : String(item.effectiveValue)
    );
    setOverrideReason('');
    setOverrideLock(Boolean(item.isLocked));
    setOverrideError(null);
    setRevisions([]);
    setEntryEtag(null);

    if (item.activeEntryId) {
      try {
        const revRes = await configurationService.listConfigurationRevisions(item.activeEntryId);
        setRevisions(revRes.data?.revisions || []);
        setEntryEtag(revRes.etag || null);
      } catch {
        setRevisions([]);
      }
    }
  }

  async function handleSaveOverride(validateOnly = false) {
    if (!inspectItem) return;
    setSavingOverride(true);
    setOverrideError(null);
    try {
      const parsedVal = parseRawConfigInput(overrideValueText, inspectItem.valueType);
      await configurationService.upsertConfigurationEntry(
        {
          configKey: inspectItem.configKey,
          scopeType: overrideScope,
          scopeId: overrideScope === 'ORGANIZATION' ? null : overrideScopeId.trim() || null,
          value: parsedVal,
          changeReason: overrideReason.trim() || null,
          validateOnly,
          isLocked: overrideLock
        },
        { ifMatch: entryEtag || undefined }
      );

      if (validateOnly) {
        notify.success(
          'Validation passed',
          `"${inspectItem.configKey}" candidate is schema-valid.`
        );
        return;
      }

      notify.success('Configuration updated', `Saved override for "${inspectItem.configKey}".`);
      setInspectItem(null);
      await loadAll();
    } catch (err) {
      setOverrideError({
        message: err.message || 'Configuration validation failed.',
        details: err.details || []
      });
    } finally {
      setSavingOverride(false);
    }
  }

  async function handleRollback(revision) {
    if (!inspectItem?.activeEntryId) return;
    try {
      await configurationService.rollbackConfigurationEntry(
        inspectItem.activeEntryId,
        {
          targetRevisionId: revision.id,
          changeReason: `Rollback to v${revision.versionNumber}`
        },
        { ifMatch: entryEtag || `"v${inspectItem.activeVersion}"` }
      );
      notify.success('Configuration rolled back', `Restored "${inspectItem.configKey}" cleanly.`);
      setInspectItem(null);
      await loadAll();
    } catch (err) {
      notify.error('Rollback blocked', err.message || 'Unable to rollback configuration.');
    }
  }

  async function handleToggleModule(mod, cascadePrerequisites = false) {
    try {
      const targetEnabled = !mod.enabled;
      const res = await configurationService.setModuleStatus(mod.moduleKey, {
        enabled: targetEnabled,
        cascadePrerequisites,
        changeReason: `${targetEnabled ? 'Enabled' : 'Disabled'} via Configuration Console`
      });
      notify.success(
        targetEnabled ? 'Module Enabled' : 'Module Disabled',
        `Updated ${(res.data?.changedModules || [mod.moduleKey]).join(', ')}.`
      );
      await loadAll();
    } catch (err) {
      notify.error('Dependency constraint', err.message || 'Module status change rejected.');
    }
  }

  async function handleSaveFlag(event) {
    event.preventDefault();
    setFlagSubmitting(true);
    setFlagError(null);
    try {
      await configurationService.upsertFeatureFlag({
        flagKey: flagForm.flagKey.trim(),
        name: flagForm.name.trim() || undefined,
        description: flagForm.description.trim() || null,
        scopeType: flagForm.scopeType,
        scopeId: flagForm.scopeType === 'ORGANIZATION' ? null : flagForm.scopeId.trim() || null,
        isEnabled: flagForm.isEnabled === 'true',
        rolloutPercent: Number(flagForm.rolloutPercent || 100)
      });
      notify.success('Feature flag saved', `Updated "${flagForm.flagKey.trim()}".`);
      setFlagOpen(false);
      setFlagForm({
        flagKey: '',
        name: '',
        description: '',
        scopeType: 'ORGANIZATION',
        scopeId: '',
        isEnabled: 'true',
        rolloutPercent: '100'
      });
      await loadAll();
    } catch (err) {
      setFlagError({
        message: err.message || 'Failed to save feature flag.',
        details: err.details || []
      });
    } finally {
      setFlagSubmitting(false);
    }
  }

  async function handleSaveNumbering(event) {
    event.preventDefault();
    setNumSubmitting(true);
    setNumError(null);
    try {
      await configurationService.upsertNumberingSeries({
        documentType: numForm.documentType.trim().toUpperCase(),
        scopeType: numForm.scopeType,
        scopeId: numForm.scopeType === 'ORGANIZATION' ? null : numForm.scopeId.trim() || null,
        prefix: numForm.prefix.trim(),
        suffix: numForm.suffix.trim(),
        paddingLength: Number(numForm.paddingLength || 6),
        nextSequence: Number(numForm.nextSequence || 1),
        includeFiscalYear: numForm.includeFiscalYear === 'true',
        resetPolicy: numForm.resetPolicy
      });
      notify.success('Numbering series saved', `Configured ${numForm.documentType.toUpperCase()}.`);
      setNumOpen(false);
      await loadAll();
    } catch (err) {
      setNumError({
        message: err.message || 'Failed to save numbering series.',
        details: err.details || []
      });
    } finally {
      setNumSubmitting(false);
    }
  }

  async function handleAllocateSample(series) {
    try {
      const res = await configurationService.allocateNextNumber({
        documentType: series.documentType,
        companyId: series.scopeType === 'COMPANY' ? series.scopeId : null,
        branchId: series.scopeType === 'BRANCH' ? series.scopeId : null
      });
      notify.success(
        'Number Allocated',
        `Next ${series.documentType}: ${res.data?.allocation?.formattedNumber}`
      );
      await loadAll();
    } catch (err) {
      notify.error('Allocation failed', err.message || 'Unable to allocate sequence.');
    }
  }

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredConfigs = configItems.filter(
    (item) =>
      !normalizedSearch ||
      item.configKey.toLowerCase().includes(normalizedSearch) ||
      item.label.toLowerCase().includes(normalizedSearch) ||
      item.category.toLowerCase().includes(normalizedSearch)
  );

  const filteredModules = modules.filter(
    (m) =>
      !normalizedSearch ||
      m.moduleKey.toLowerCase().includes(normalizedSearch) ||
      m.name.toLowerCase().includes(normalizedSearch)
  );

  const configColumns = [
    {
      key: 'configKey',
      header: 'Parameter & Key',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.label}</strong>
          <span className={styles.mono}>{row.configKey}</span>
        </div>
      )
    },
    {
      key: 'effectiveValue',
      header: 'Effective Value',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{formatConfigDisplay(row.effectiveValue)}</strong>
          <span className={styles.mutedCopy}>Type: {row.valueType}</span>
        </div>
      )
    },
    {
      key: 'source',
      header: 'Precedence Source',
      render: (row) => (
        <div className={styles.inlineRow}>
          <StatusBadge label={row.resolvedFromScope} variant="info" />
          {row.isSecurityCritical ? (
            <StatusBadge label="Security Invariant" variant="danger" />
          ) : null}
          {row.isLocked ? <StatusBadge label="Locked" variant="warning" /> : null}
        </div>
      )
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <Button size="sm" variant="secondary" onClick={() => openConfigInspector(row)}>
          Inspect / Override
        </Button>
      )
    }
  ];

  const moduleColumns = [
    {
      key: 'name',
      header: 'ERP Module',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.name}</strong>
          <span className={styles.mono}>
            {row.moduleKey} · {row.category}
          </span>
        </div>
      )
    },
    {
      key: 'dependencies',
      header: 'Dependencies',
      render: (row) =>
        row.dependencies?.length > 0 ? (
          <div className={styles.inlineRow}>
            {row.dependencies.map((dep) => (
              <StatusBadge key={dep} label={dep} variant="neutral" />
            ))}
          </div>
        ) : (
          <span className={styles.mutedCopy}>None</span>
        )
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <div className={styles.inlineRow}>
          <StatusBadge label={row.status} variant={row.enabled ? 'success' : 'neutral'} showDot />
          {row.isCore ? <StatusBadge label="Core Required" variant="info" /> : null}
        </div>
      )
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <PermissionGate permission={PERMISSIONS.SYSTEM_MODULES_MANAGE}>
          <div className={styles.inlineRow}>
            <Button
              size="sm"
              variant="secondary"
              disabled={row.isCore}
              onClick={() => handleToggleModule(row, false)}
            >
              {row.enabled ? 'Disable' : 'Enable'}
            </Button>
            {!row.enabled && row.dependencies?.length > 0 ? (
              <Button size="sm" variant="ghost" onClick={() => handleToggleModule(row, true)}>
                Enable + Deps
              </Button>
            ) : null}
          </div>
        </PermissionGate>
      )
    }
  ];

  const flagColumns = [
    {
      key: 'flagKey',
      header: 'Feature Flag',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.name}</strong>
          <span className={styles.mono}>{row.flagKey}</span>
        </div>
      )
    },
    {
      key: 'effective',
      header: 'Effective State',
      render: (row) => (
        <div className={styles.inlineRow}>
          <StatusBadge
            label={row.effectiveEnabled ? 'ENABLED' : 'DISABLED'}
            variant={row.effectiveEnabled ? 'success' : 'neutral'}
            showDot
          />
          <StatusBadge label={`From: ${row.resolvedFromScope}`} variant="info" />
        </div>
      )
    },
    {
      key: 'rollout',
      header: 'Rollout & Overrides',
      render: (row) => (
        <span className={styles.mutedCopy}>
          {row.rolloutPercent}% rollout · {row.overrides?.length || 0} scoped override(s)
        </span>
      )
    }
  ];

  const numberingColumns = [
    {
      key: 'documentType',
      header: 'Document Type',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.documentType}</strong>
          <span className={styles.mutedCopy}>Scope: {row.scopeType}</span>
        </div>
      )
    },
    {
      key: 'pattern',
      header: 'Format & Reset',
      render: (row) => (
        <div className={styles.fieldStack}>
          <span className={styles.mono}>
            {row.prefix}
            {row.includeFiscalYear ? 'YYYY-' : ''}
            {'0'.repeat(row.paddingLength)}
            {row.suffix}
          </span>
          <span className={styles.mutedCopy}>Reset: {row.resetPolicy}</span>
        </div>
      )
    },
    {
      key: 'counters',
      header: 'Latest Counter',
      render: (row) =>
        row.counters?.length > 0 ? (
          <span className={styles.mono}>
            Period {row.counters[0].periodKey}: #{row.counters[0].lastSequence}
          </span>
        ) : (
          <span className={styles.mutedCopy}>Unallocated (0)</span>
        )
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <PermissionGate permission={PERMISSIONS.SYSTEM_NUMBERING_MANAGE}>
          <Button size="sm" variant="secondary" onClick={() => handleAllocateSample(row)}>
            Allocate Next #
          </Button>
        </PermissionGate>
      )
    }
  ];

  return (
    <ListWorkspaceTemplate
      eyebrow="Phase 15 · Governance & Customization"
      title="Configuration, Modules, Flags & Numbering"
      description="Inspect deterministic setting inheritance (Platform -> Org -> Company -> Branch -> Role -> User), enforce module dependency graphs, manage scoped feature flags, and configure atomic numbering."
      actions={
        <div className={styles.inlineRow}>
          <PermissionGate permission={PERMISSIONS.SYSTEM_FEATURES_MANAGE}>
            <Button variant="secondary" onClick={() => setFlagOpen(true)}>
              New Feature Flag
            </Button>
          </PermissionGate>
          <PermissionGate permission={PERMISSIONS.SYSTEM_NUMBERING_MANAGE}>
            <Button variant="primary" onClick={() => setNumOpen(true)}>
              Configure Numbering
            </Button>
          </PermissionGate>
        </div>
      }
      toolbar={
        <div className={styles.fieldStack}>
          <div className={cfgStyles.tabBar} role="tablist" aria-label="Configuration Registry Tabs">
            {[
              { id: 'inspector', label: `Configuration Inspector (${configItems.length})` },
              { id: 'modules', label: `Module Registry (${modules.length})` },
              { id: 'flags', label: `Feature Flags (${featureFlags.length})` },
              { id: 'numbering', label: `Numbering Series (${numberingSeries.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${cfgStyles.tabBtn} ${activeTab === tab.id ? cfgStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <FilterBar
            searchId="cfg-search-input"
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Filter parameters or modules by key, label, or category..."
            hasActiveFilters={Boolean(searchQuery)}
            onResetFilters={() => setSearchQuery('')}
          />
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadAll}
      isEmpty={
        (activeTab === 'inspector' && filteredConfigs.length === 0) ||
        (activeTab === 'modules' && filteredModules.length === 0) ||
        (activeTab === 'flags' && featureFlags.length === 0) ||
        (activeTab === 'numbering' && numberingSeries.length === 0)
      }
      emptyState={
        <EmptyState
          eyebrow="Configuration Registry"
          title="No items in this section yet"
          description="Use the actions above to register scoped feature flags or numbering sequences cleanly."
        />
      }
    >
      {activeTab === 'inspector' ? (
        <DataTable
          caption="Scoped configuration inspector"
          rows={filteredConfigs}
          columns={configColumns}
        />
      ) : null}
      {activeTab === 'modules' ? (
        <DataTable
          caption="ERP module dependency registry"
          rows={filteredModules}
          columns={moduleColumns}
        />
      ) : null}
      {activeTab === 'flags' ? (
        <DataTable caption="Scoped feature flags" rows={featureFlags} columns={flagColumns} />
      ) : null}
      {activeTab === 'numbering' ? (
        <DataTable
          caption="Scoped numbering series"
          rows={numberingSeries}
          columns={numberingColumns}
        />
      ) : null}

      {/* Inspector & Override Drawer */}
      <Drawer
        isOpen={Boolean(inspectItem)}
        onClose={() => setInspectItem(null)}
        title={inspectItem ? inspectItem.label : 'Configuration Inspector'}
        subtitle={inspectItem ? inspectItem.configKey : ''}
      >
        {inspectItem ? (
          <div className={styles.fieldStack}>
            <div className={cfgStyles.panelBox}>
              <strong>Inheritance Chain (Precedence Traceability)</strong>
              <ul className={cfgStyles.chainList}>
                {(inspectItem.inheritanceChain || []).map((step, idx) => (
                  <li key={`${step.scopeType}-${idx}`} className={cfgStyles.chainItem}>
                    <StatusBadge
                      label={step.scopeType}
                      variant={
                        step.scopeType === inspectItem.resolvedFromScope ? 'success' : 'neutral'
                      }
                    />
                    <span className={styles.mono}>{formatConfigDisplay(step.value)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <PermissionGate permission={PERMISSIONS.SYSTEM_SETTINGS_EDIT}>
              <div className={cfgStyles.panelBox}>
                <strong>Set / Validate Scoped Override</strong>
                {overrideError ? (
                  <ValidationSummary
                    message={overrideError.message}
                    details={overrideError.details}
                  />
                ) : null}
                <FormField id="cfg-scope" label="Target Scope">
                  <SelectInput
                    value={overrideScope}
                    onChange={(e) => setOverrideScope(e.target.value)}
                  >
                    {(inspectItem.allowedScopes || WRITABLE_CONFIG_SCOPES).map((sc) => (
                      <option key={sc} value={sc}>
                        {sc}
                      </option>
                    ))}
                  </SelectInput>
                </FormField>
                {overrideScope !== 'ORGANIZATION' ? (
                  <FormField id="cfg-scope-id" label="Target Scope Entity UUID" required>
                    <TextInput
                      placeholder="UUID of Company, Branch, Role, or User"
                      value={overrideScopeId}
                      onChange={(e) => setOverrideScopeId(e.target.value)}
                    />
                  </FormField>
                ) : null}
                <FormField id="cfg-val" label={`Value (${inspectItem.valueType})`} required>
                  <TextInput
                    value={overrideValueText}
                    onChange={(e) => setOverrideValueText(e.target.value)}
                  />
                </FormField>
                <FormField id="cfg-reason" label="Change Reason">
                  <TextInput
                    placeholder="Audit justification"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  />
                </FormField>
                {inspectItem.isLockable ? (
                  <FormField id="cfg-lock" label="Lock Governance">
                    <SelectInput
                      value={overrideLock ? 'true' : 'false'}
                      onChange={(e) => setOverrideLock(e.target.value === 'true')}
                    >
                      <option value="false">Unlocked (Editable)</option>
                      <option value="true">Locked Against Mutation</option>
                    </SelectInput>
                  </FormField>
                ) : null}
                <div className={styles.inlineRow}>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={savingOverride}
                    onClick={() => handleSaveOverride(true)}
                  >
                    Dry-Run Validate
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={savingOverride}
                    onClick={() => handleSaveOverride(false)}
                  >
                    Save Override
                  </Button>
                </div>
              </div>
            </PermissionGate>

            {revisions.length > 0 ? (
              <div className={cfgStyles.panelBox}>
                <strong>Immutable Revision History ({revisions.length})</strong>
                <ul className={cfgStyles.chainList}>
                  {revisions.map((rev) => (
                    <li key={rev.id} className={cfgStyles.chainItem}>
                      <div>
                        <strong>v{rev.versionNumber}</strong> ·{' '}
                        <span className={styles.mono}>{formatConfigDisplay(rev.newValue)}</span>
                        <div className={styles.mutedCopy}>
                          {rev.revisionStatus} · {rev.changeReason || 'Update'}
                        </div>
                      </div>
                      {rev.revisionStatus !== 'ACTIVE' ? (
                        <PermissionGate permission={PERMISSIONS.SYSTEM_SETTINGS_ROLLBACK}>
                          <Button size="sm" variant="ghost" onClick={() => handleRollback(rev)}>
                            Rollback
                          </Button>
                        </PermissionGate>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {/* Feature Flag Modal */}
      <Modal
        isOpen={flagOpen}
        onClose={() => setFlagOpen(false)}
        title="Configure Feature Flag"
        subtitle="Feature flags support org/company/branch/role/user rollout without bypassing permissions."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setFlagOpen(false)}
              disabled={flagSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" form="cfg-flag-form" variant="primary" loading={flagSubmitting}>
              Save Flag
            </Button>
          </>
        }
      >
        <form id="cfg-flag-form" className={styles.fieldStack} onSubmit={handleSaveFlag}>
          {flagError ? (
            <ValidationSummary message={flagError.message} details={flagError.details} />
          ) : null}
          <FormField id="flag-key" label="Flag Key" required>
            <TextInput
              placeholder="e.g. inventory.cycle_count_v2"
              value={flagForm.flagKey}
              onChange={(e) => setFlagForm({ ...flagForm, flagKey: e.target.value })}
              required
            />
          </FormField>
          <FormField id="flag-name" label="Display Name">
            <TextInput
              value={flagForm.name}
              onChange={(e) => setFlagForm({ ...flagForm, name: e.target.value })}
            />
          </FormField>
          <div className={styles.formGrid}>
            <FormField id="flag-scope" label="Scope Type">
              <SelectInput
                value={flagForm.scopeType}
                onChange={(e) => setFlagForm({ ...flagForm, scopeType: e.target.value })}
              >
                {WRITABLE_CONFIG_SCOPES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="flag-enabled" label="Enabled">
              <SelectInput
                value={flagForm.isEnabled}
                onChange={(e) => setFlagForm({ ...flagForm, isEnabled: e.target.value })}
              >
                <option value="true">Enabled</option>
                <option value="false">Disabled</option>
              </SelectInput>
            </FormField>
            <FormField id="flag-rollout" label="Rollout %">
              <TextInput
                type="number"
                min="0"
                max="100"
                value={flagForm.rolloutPercent}
                onChange={(e) => setFlagForm({ ...flagForm, rolloutPercent: e.target.value })}
              />
            </FormField>
          </div>
          {flagForm.scopeType !== 'ORGANIZATION' ? (
            <FormField id="flag-scope-id" label="Target Scope Entity UUID" required>
              <TextInput
                value={flagForm.scopeId}
                onChange={(e) => setFlagForm({ ...flagForm, scopeId: e.target.value })}
                required
              />
            </FormField>
          ) : null}
        </form>
      </Modal>

      {/* Numbering Series Modal */}
      <Modal
        isOpen={numOpen}
        onClose={() => setNumOpen(false)}
        title="Configure Numbering Series"
        subtitle="Collision-free sequences scoped cleanly by organization, company, or branch."
        footer={
          <>
            <Button variant="secondary" onClick={() => setNumOpen(false)} disabled={numSubmitting}>
              Cancel
            </Button>
            <Button type="submit" form="cfg-num-form" variant="primary" loading={numSubmitting}>
              Save Series
            </Button>
          </>
        }
      >
        <form id="cfg-num-form" className={styles.fieldStack} onSubmit={handleSaveNumbering}>
          {numError ? (
            <ValidationSummary message={numError.message} details={numError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="num-doctype" label="Document Type" required>
              <TextInput
                value={numForm.documentType}
                onChange={(e) => setNumForm({ ...numForm, documentType: e.target.value })}
                required
              />
            </FormField>
            <FormField id="num-scope" label="Scope Type">
              <SelectInput
                value={numForm.scopeType}
                onChange={(e) => setNumForm({ ...numForm, scopeType: e.target.value })}
              >
                {NUMBERING_SCOPES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="num-prefix" label="Prefix">
              <TextInput
                value={numForm.prefix}
                onChange={(e) => setNumForm({ ...numForm, prefix: e.target.value })}
              />
            </FormField>
            <FormField id="num-suffix" label="Suffix">
              <TextInput
                value={numForm.suffix}
                onChange={(e) => setNumForm({ ...numForm, suffix: e.target.value })}
              />
            </FormField>
            <FormField id="num-pad" label="Padding Length">
              <TextInput
                type="number"
                min="2"
                max="12"
                value={numForm.paddingLength}
                onChange={(e) => setNumForm({ ...numForm, paddingLength: e.target.value })}
              />
            </FormField>
            <FormField id="num-next" label="Starting Next Sequence">
              <TextInput
                type="number"
                min="1"
                value={numForm.nextSequence}
                onChange={(e) => setNumForm({ ...numForm, nextSequence: e.target.value })}
              />
            </FormField>
            <FormField id="num-fy" label="Include Fiscal Year">
              <SelectInput
                value={numForm.includeFiscalYear}
                onChange={(e) => setNumForm({ ...numForm, includeFiscalYear: e.target.value })}
              >
                <option value="true">Include Year (e.g. 2026-)</option>
                <option value="false">No Year Segment</option>
              </SelectInput>
            </FormField>
            <FormField id="num-reset" label="Reset Policy">
              <SelectInput
                value={numForm.resetPolicy}
                onChange={(e) => setNumForm({ ...numForm, resetPolicy: e.target.value })}
              >
                {NUMBERING_RESET_POLICIES.map((rp) => (
                  <option key={rp} value={rp}>
                    {rp}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          {numForm.scopeType !== 'ORGANIZATION' ? (
            <FormField id="num-scope-id" label="Target Company/Branch UUID" required>
              <TextInput
                value={numForm.scopeId}
                onChange={(e) => setNumForm({ ...numForm, scopeId: e.target.value })}
                required
              />
            </FormField>
          ) : null}
        </form>
      </Modal>
    </ListWorkspaceTemplate>
  );
}

export default function ConfigurationPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Configuration & Registry"
      anyPermissions={[PERMISSIONS.SYSTEM_SETTINGS_VIEW]}
    >
      <ConfigurationWorkspaceBody />
    </RouteAccessGuard>
  );
}
