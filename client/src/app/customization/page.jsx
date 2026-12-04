'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  ConfirmationDialog,
  DataTable,
  EmptyState,
  FilterBar,
  FormField,
  Modal,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { customizationService } from '../../services';
import custStyles from './customization.module.css';
import styles from '../workspace.module.css';

const { CUSTOM_FIELD_ENTITY_TYPES, CUSTOM_FIELD_TYPES, FORM_LAYOUT_MODES, PERMISSIONS } = shared;

function parseOptionsCsv(raw) {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [value, label] = entry.includes(':') ? entry.split(':') : [entry, entry];
      return { value: value.trim().toUpperCase().replace(/\s+/g, '_'), label: label.trim() };
    });
}

function CustomizationStudioBody() {
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('fields');
  const [entityFilter, setEntityFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ACTIVE');
  const [searchQuery, setSearchQuery] = useState('');

  const [fields, setFields] = useState([]);
  const [forms, setForms] = useState([]);
  const [searchMatches, setSearchMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Create Field Modal
  const [fieldModalOpen, setFieldModalOpen] = useState(false);
  const [fieldForm, setFieldForm] = useState({
    entityType: 'PRODUCT',
    fieldKey: '',
    label: '',
    fieldType: 'TEXT',
    sectionName: 'Additional Information',
    isRequired: 'false',
    optionsCsv: '',
    formulaExpression: '',
    viewPermission: '',
    editPermission: '',
    helpText: ''
  });
  const [formulaPreviewResult, setFormulaPreviewResult] = useState(null);
  const [fieldSubmitting, setFieldSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState(null);

  // Publish Form Layout Modal
  const [formModalOpen, setFormModalOpen] = useState(false);
  const [layoutForm, setLayoutForm] = useState({
    entityType: 'PRODUCT',
    formKey: 'default_form',
    name: 'Product Customization Layout',
    layoutMode: 'TWO_COLUMN',
    sectionTitle: 'Technical Specifications',
    fieldKeysCsv: '',
    changeNote: ''
  });
  const [layoutSubmitting, setLayoutSubmitting] = useState(false);
  const [layoutError, setLayoutError] = useState(null);

  // Search Explorer
  const [searchEntityType, setSearchEntityType] = useState('PRODUCT');
  const [searchValueTerm, setSearchValueTerm] = useState('');

  // Archive / Restore dialog
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const loadStudio = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [fieldsRes, formsRes] = await Promise.all([
        customizationService.listCustomFields({
          entityType: entityFilter || undefined,
          status: statusFilter || undefined,
          includeRestricted: 'true'
        }),
        customizationService.listFormLayouts({
          entityType: entityFilter || undefined
        })
      ]);
      setFields(fieldsRes.data?.fields || []);
      setForms(formsRes.data?.forms || []);
    } catch (err) {
      setError(err.message || 'Unable to load customization metadata studio.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, entityFilter, statusFilter]);

  useEffect(() => {
    loadStudio();
  }, [loadStudio]);

  async function handlePreviewFormula() {
    if (!fieldForm.formulaExpression.trim()) return;
    try {
      const res = await customizationService.previewSafeFormula({
        formulaExpression: fieldForm.formulaExpression.trim(),
        sampleValues: { sellingPrice: 120, standardCost: 80, quantity: 5 }
      });
      setFormulaPreviewResult(String(res.data?.result ?? 'null'));
      setFieldError(null);
    } catch (err) {
      setFormulaPreviewResult(null);
      setFieldError({
        message: err.message || 'Unsafe or invalid formula expression.',
        details: []
      });
    }
  }

  async function handleCreateField(event) {
    event.preventDefault();
    setFieldSubmitting(true);
    setFieldError(null);
    try {
      const needsOptions =
        fieldForm.fieldType === 'SELECT' || fieldForm.fieldType === 'MULTI_SELECT';
      const options = needsOptions ? parseOptionsCsv(fieldForm.optionsCsv) : [];

      await customizationService.createCustomField({
        entityType: fieldForm.entityType,
        fieldKey: fieldForm.fieldKey.trim().toLowerCase(),
        label: fieldForm.label.trim(),
        fieldType: fieldForm.fieldType,
        sectionName: fieldForm.sectionName.trim() || 'Additional Information',
        isRequired: fieldForm.isRequired === 'true',
        options,
        formulaExpression:
          fieldForm.fieldType === 'FORMULA' ? fieldForm.formulaExpression.trim() : null,
        viewPermission: fieldForm.viewPermission.trim() || null,
        editPermission: fieldForm.editPermission.trim() || null,
        helpText: fieldForm.helpText.trim() || null
      });
      notify.success('Custom field added', `Defined "${fieldForm.label.trim()}".`);
      setFieldModalOpen(false);
      setFieldForm({
        entityType: 'PRODUCT',
        fieldKey: '',
        label: '',
        fieldType: 'TEXT',
        sectionName: 'Additional Information',
        isRequired: 'false',
        optionsCsv: '',
        formulaExpression: '',
        viewPermission: '',
        editPermission: '',
        helpText: ''
      });
      setFormulaPreviewResult(null);
      await loadStudio();
    } catch (err) {
      setFieldError({
        message: err.message || 'Failed to define custom field.',
        details: err.details || []
      });
    } finally {
      setFieldSubmitting(false);
    }
  }

  async function handlePublishLayout(event) {
    event.preventDefault();
    setLayoutSubmitting(true);
    setLayoutError(null);
    try {
      const fieldKeys = layoutForm.fieldKeysCsv
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      await customizationService.upsertFormLayout({
        entityType: layoutForm.entityType,
        formKey: layoutForm.formKey.trim(),
        name: layoutForm.name.trim(),
        layoutMode: layoutForm.layoutMode,
        sections: [
          {
            key: 'primary_section',
            title: layoutForm.sectionTitle.trim() || 'Custom Details',
            columns: 2,
            collapsible: true,
            fieldKeys
          }
        ],
        changeNote: layoutForm.changeNote.trim() || null
      });
      notify.success('Form layout published', `Saved new version for ${layoutForm.entityType}.`);
      setFormModalOpen(false);
      await loadStudio();
    } catch (err) {
      setLayoutError({
        message: err.message || 'Could not publish metadata form layout.',
        details: err.details || []
      });
    } finally {
      setLayoutSubmitting(false);
    }
  }

  async function handleRunSearch(event) {
    event.preventDefault();
    try {
      const res = await customizationService.searchCustomFields({
        entityType: searchEntityType,
        q: searchValueTerm.trim() || undefined
      });
      setSearchMatches(res.data?.matches || []);
    } catch (err) {
      notify.error('Search failed', err.message || 'Unable to query custom field index.');
    }
  }

  async function handleExportCsv() {
    try {
      await customizationService.downloadCustomFieldsCsv(searchEntityType);
      notify.success('Export ready', `Downloaded ${searchEntityType} custom fields CSV.`);
    } catch (err) {
      notify.error('Export denied', err.message || 'Unable to export custom field dataset.');
    }
  }

  async function handleArchiveOrRestore() {
    if (!confirmTarget) return;
    setConfirmBusy(true);
    try {
      if (confirmTarget.status === 'ARCHIVED') {
        await customizationService.restoreCustomField(confirmTarget.id, {
          ifMatch: `"v${confirmTarget.version}"`
        });
        notify.success('Field restored', `"${confirmTarget.label}" is active again.`);
      } else {
        await customizationService.archiveCustomField(confirmTarget.id, {
          ifMatch: `"v${confirmTarget.version}"`
        });
        notify.success(
          'Field archived',
          `"${confirmTarget.label}" archived cleanly with data preserved.`
        );
      }
      setConfirmTarget(null);
      await loadStudio();
    } catch (err) {
      notify.error('Action failed', err.message || 'Unable to update custom field lifecycle.');
    } finally {
      setConfirmBusy(false);
    }
  }

  const normalizedFilter = searchQuery.trim().toLowerCase();
  const filteredFields = fields.filter(
    (f) =>
      !normalizedFilter ||
      f.fieldKey.toLowerCase().includes(normalizedFilter) ||
      f.label.toLowerCase().includes(normalizedFilter) ||
      f.entityType.toLowerCase().includes(normalizedFilter)
  );

  const fieldColumns = [
    {
      key: 'fieldKey',
      header: 'Field Definition',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.label}</strong>
          <span className={styles.mono}>
            {row.entityType} · {row.fieldKey}
          </span>
        </div>
      )
    },
    {
      key: 'type',
      header: 'Type & Validation',
      render: (row) => (
        <div className={styles.fieldStack}>
          <StatusBadge label={row.fieldType} variant="info" />
          <span className={styles.mutedCopy}>
            {row.isRequired ? 'Required' : 'Optional'} · Section: {row.sectionName}
          </span>
        </div>
      )
    },
    {
      key: 'security',
      header: 'Security & Lifecycle',
      render: (row) => (
        <div className={custStyles.chipRow}>
          <StatusBadge
            label={row.status}
            variant={row.status === 'ACTIVE' ? 'success' : 'neutral'}
            showDot
          />
          {row.viewPermission ? (
            <StatusBadge label={`View: ${row.viewPermission}`} variant="warning" />
          ) : null}
          {row.editPermission ? (
            <StatusBadge label={`Edit: ${row.editPermission}`} variant="warning" />
          ) : null}
        </div>
      )
    },
    {
      key: 'actions',
      header: 'Actions',
      render: (row) => (
        <PermissionGate permission={PERMISSIONS.CUSTOMIZATION_FIELDS_ARCHIVE}>
          <Button size="sm" variant="ghost" onClick={() => setConfirmTarget(row)}>
            {row.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
          </Button>
        </PermissionGate>
      )
    }
  ];

  const formColumns = [
    {
      key: 'name',
      header: 'Form Layout',
      render: (row) => (
        <div className={styles.fieldStack}>
          <strong>{row.name}</strong>
          <span className={styles.mono}>
            {row.entityType} · {row.formKey}
          </span>
        </div>
      )
    },
    {
      key: 'layoutMode',
      header: 'Mode & Version',
      render: (row) => (
        <div className={styles.inlineRow}>
          <StatusBadge label={row.layoutMode} variant="neutral" />
          <StatusBadge label={`v${row.currentVersion}`} variant="info" />
        </div>
      )
    },
    {
      key: 'sections',
      header: 'Sections',
      render: (row) => (
        <span className={styles.mutedCopy}>
          {(row.sections || []).map((s) => `${s.title} (${s.fieldKeys?.length || 0})`).join(', ')}
        </span>
      )
    }
  ];

  const matchColumns = [
    {
      key: 'entityId',
      header: 'Entity Record ID',
      render: (row) => <span className={styles.mono}>{row.entityId}</span>
    },
    {
      key: 'fieldKey',
      header: 'Field Key',
      render: (row) => <StatusBadge label={row.fieldKey} variant="info" />
    },
    {
      key: 'value',
      header: 'Matched Value',
      render: (row) => <strong>{String(row.value ?? '')}</strong>
    }
  ];

  return (
    <ListWorkspaceTemplate
      eyebrow="Phase 16 · Metadata Customization Studio"
      title="Custom Fields, Form Layouts & Formulas"
      description="Extend ERP entities cleanly with typed validation, permission-enforced visibility, versioned forms, AST-sandboxed formulas, and authorized exports."
      actions={
        <div className={styles.inlineRow}>
          <PermissionGate permission={PERMISSIONS.CUSTOMIZATION_FORMS_MANAGE}>
            <Button variant="secondary" onClick={() => setFormModalOpen(true)}>
              Publish Form Layout
            </Button>
          </PermissionGate>
          <PermissionGate permission={PERMISSIONS.CUSTOMIZATION_FIELDS_MANAGE}>
            <Button variant="primary" onClick={() => setFieldModalOpen(true)}>
              Add Custom Field
            </Button>
          </PermissionGate>
        </div>
      }
      toolbar={
        <div className={styles.fieldStack}>
          <div className={custStyles.tabBar} role="tablist" aria-label="Customization Studio Tabs">
            {[
              { id: 'fields', label: `Custom Fields (${fields.length})` },
              { id: 'forms', label: `Metadata Form Layouts (${forms.length})` },
              { id: 'search', label: 'Search & Export Explorer' }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${custStyles.tabBtn} ${activeTab === tab.id ? custStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab !== 'search' ? (
            <FilterBar
              searchId="cust-search-input"
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Filter custom fields by key, label, or entity..."
              hasActiveFilters={Boolean(searchQuery || entityFilter || statusFilter !== 'ACTIVE')}
              onResetFilters={() => {
                setSearchQuery('');
                setEntityFilter('');
                setStatusFilter('ACTIVE');
              }}
              filters={
                <div className={styles.inlineRow}>
                  <SelectInput
                    aria-label="Entity Filter"
                    value={entityFilter}
                    onChange={(e) => setEntityFilter(e.target.value)}
                  >
                    <option value="">All Entities</option>
                    {CUSTOM_FIELD_ENTITY_TYPES.map((et) => (
                      <option key={et} value={et}>
                        {et}
                      </option>
                    ))}
                  </SelectInput>
                  <SelectInput
                    aria-label="Status Filter"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                  >
                    <option value="ACTIVE">Active Fields</option>
                    <option value="DISABLED">Disabled Fields</option>
                    <option value="ARCHIVED">Archived Fields</option>
                  </SelectInput>
                </div>
              }
            />
          ) : (
            <form className={custStyles.box} onSubmit={handleRunSearch}>
              <div className={styles.inlineRow}>
                <SelectInput
                  aria-label="Search Entity"
                  value={searchEntityType}
                  onChange={(e) => setSearchEntityType(e.target.value)}
                >
                  {CUSTOM_FIELD_ENTITY_TYPES.map((et) => (
                    <option key={et} value={et}>
                      {et}
                    </option>
                  ))}
                </SelectInput>
                <TextInput
                  placeholder="Search authorized custom field values..."
                  value={searchValueTerm}
                  onChange={(e) => setSearchValueTerm(e.target.value)}
                />
                <Button type="submit" variant="primary">
                  Search Values
                </Button>
                <PermissionGate permission={PERMISSIONS.CUSTOMIZATION_VALUES_EXPORT}>
                  <Button type="button" variant="secondary" onClick={handleExportCsv}>
                    Export Safe CSV
                  </Button>
                </PermissionGate>
              </div>
            </form>
          )}
        </div>
      }
      loading={loading}
      error={error}
      onRetry={loadStudio}
      isEmpty={
        (activeTab === 'fields' && filteredFields.length === 0) ||
        (activeTab === 'forms' && forms.length === 0) ||
        (activeTab === 'search' && searchMatches.length === 0)
      }
      emptyState={
        <EmptyState
          eyebrow="Customization Engine"
          title="No custom metadata records yet"
          description="Define typed custom fields, sandboxed formulas, or layout sections cleanly without schema DDL changes."
        />
      }
    >
      {activeTab === 'fields' ? (
        <DataTable
          caption="Custom field definitions"
          rows={filteredFields}
          columns={fieldColumns}
        />
      ) : null}
      {activeTab === 'forms' ? (
        <DataTable caption="Metadata form layouts" rows={forms} columns={formColumns} />
      ) : null}
      {activeTab === 'search' ? (
        <DataTable
          caption="Custom field search matches"
          rows={searchMatches}
          columns={matchColumns}
        />
      ) : null}

      {/* Add Custom Field Modal */}
      <Modal
        isOpen={fieldModalOpen}
        onClose={() => setFieldModalOpen(false)}
        title="Define Custom Field"
        subtitle="Creates a typed, permission-aware metadata field cleanly across APIs, forms, search, and exports."
        size="lg"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setFieldModalOpen(false)}
              disabled={fieldSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="cust-field-create-form"
              variant="primary"
              loading={fieldSubmitting}
            >
              Create Custom Field
            </Button>
          </>
        }
      >
        <form
          id="cust-field-create-form"
          className={styles.fieldStack}
          onSubmit={handleCreateField}
        >
          {fieldError ? (
            <ValidationSummary message={fieldError.message} details={fieldError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="cf-entity" label="Target Entity" required>
              <SelectInput
                value={fieldForm.entityType}
                onChange={(e) => setFieldForm({ ...fieldForm, entityType: e.target.value })}
              >
                {CUSTOM_FIELD_ENTITY_TYPES.map((et) => (
                  <option key={et} value={et}>
                    {et}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="cf-key" label="Stable Field Key (snake_case)" required>
              <TextInput
                placeholder="e.g. hazard_classification"
                value={fieldForm.fieldKey}
                onChange={(e) => setFieldForm({ ...fieldForm, fieldKey: e.target.value })}
                required
              />
            </FormField>
            <FormField id="cf-label" label="Display Label" required>
              <TextInput
                placeholder="e.g. Hazard Classification"
                value={fieldForm.label}
                onChange={(e) => setFieldForm({ ...fieldForm, label: e.target.value })}
                required
              />
            </FormField>
            <FormField id="cf-type" label="Field Type" required>
              <SelectInput
                value={fieldForm.fieldType}
                onChange={(e) => setFieldForm({ ...fieldForm, fieldType: e.target.value })}
              >
                {CUSTOM_FIELD_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {ft}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="cf-req" label="Required">
              <SelectInput
                value={fieldForm.isRequired}
                onChange={(e) => setFieldForm({ ...fieldForm, isRequired: e.target.value })}
              >
                <option value="false">Optional</option>
                <option value="true">Required on Create/Edit</option>
              </SelectInput>
            </FormField>
            <FormField id="cf-sec" label="Form Section">
              <TextInput
                value={fieldForm.sectionName}
                onChange={(e) => setFieldForm({ ...fieldForm, sectionName: e.target.value })}
              />
            </FormField>
            <FormField id="cf-view-perm" label="View Permission (optional)">
              <TextInput
                placeholder="e.g. products.cost.view"
                value={fieldForm.viewPermission}
                onChange={(e) => setFieldForm({ ...fieldForm, viewPermission: e.target.value })}
              />
            </FormField>
            <FormField id="cf-edit-perm" label="Edit Permission (optional)">
              <TextInput
                placeholder="e.g. products.cost.edit"
                value={fieldForm.editPermission}
                onChange={(e) => setFieldForm({ ...fieldForm, editPermission: e.target.value })}
              />
            </FormField>
          </div>

          {fieldForm.fieldType === 'SELECT' || fieldForm.fieldType === 'MULTI_SELECT' ? (
            <FormField
              id="cf-opts"
              label="Allowed Options (comma-separated, e.g. LOW:Low Risk, HIGH:High Risk)"
              required
            >
              <TextInput
                value={fieldForm.optionsCsv}
                onChange={(e) => setFieldForm({ ...fieldForm, optionsCsv: e.target.value })}
                required
              />
            </FormField>
          ) : null}

          {fieldForm.fieldType === 'FORMULA' ? (
            <div className={custStyles.box}>
              <FormField id="cf-formula" label="Sandboxed Formula Expression" required>
                <TextInput
                  placeholder="e.g. ROUND(sellingPrice - standardCost, 2)"
                  value={fieldForm.formulaExpression}
                  onChange={(e) =>
                    setFieldForm({ ...fieldForm, formulaExpression: e.target.value })
                  }
                  required
                />
              </FormField>
              <div className={styles.inlineRow}>
                <Button type="button" size="sm" variant="secondary" onClick={handlePreviewFormula}>
                  Test Safe Formula
                </Button>
                {formulaPreviewResult !== null ? (
                  <span className={styles.mono}>Sample result: {formulaPreviewResult}</span>
                ) : null}
              </div>
            </div>
          ) : null}

          <FormField id="cf-help" label="Help Text / Description">
            <TextArea
              value={fieldForm.helpText}
              onChange={(e) => setFieldForm({ ...fieldForm, helpText: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      {/* Publish Form Layout Modal */}
      <Modal
        isOpen={formModalOpen}
        onClose={() => setFormModalOpen(false)}
        title="Publish Metadata Form Layout"
        subtitle="Groups defined custom fields into accessible layout versions."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setFormModalOpen(false)}
              disabled={layoutSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="cust-layout-form"
              variant="primary"
              loading={layoutSubmitting}
            >
              Publish Version
            </Button>
          </>
        }
      >
        <form id="cust-layout-form" className={styles.fieldStack} onSubmit={handlePublishLayout}>
          {layoutError ? (
            <ValidationSummary message={layoutError.message} details={layoutError.details} />
          ) : null}
          <div className={styles.formGrid}>
            <FormField id="lf-entity" label="Entity Type" required>
              <SelectInput
                value={layoutForm.entityType}
                onChange={(e) => setLayoutForm({ ...layoutForm, entityType: e.target.value })}
              >
                {CUSTOM_FIELD_ENTITY_TYPES.map((et) => (
                  <option key={et} value={et}>
                    {et}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField id="lf-mode" label="Layout Mode">
              <SelectInput
                value={layoutForm.layoutMode}
                onChange={(e) => setLayoutForm({ ...layoutForm, layoutMode: e.target.value })}
              >
                {FORM_LAYOUT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </SelectInput>
            </FormField>
          </div>
          <FormField id="lf-name" label="Form Display Name" required>
            <TextInput
              value={layoutForm.name}
              onChange={(e) => setLayoutForm({ ...layoutForm, name: e.target.value })}
              required
            />
          </FormField>
          <FormField id="lf-section" label="Section Heading" required>
            <TextInput
              value={layoutForm.sectionTitle}
              onChange={(e) => setLayoutForm({ ...layoutForm, sectionTitle: e.target.value })}
              required
            />
          </FormField>
          <FormField id="lf-keys" label="Ordered Field Keys (comma-separated)" required>
            <TextInput
              placeholder="e.g. hazard_classification, warranty_months"
              value={layoutForm.fieldKeysCsv}
              onChange={(e) => setLayoutForm({ ...layoutForm, fieldKeysCsv: e.target.value })}
              required
            />
          </FormField>
          <FormField id="lf-note" label="Version Change Note">
            <TextInput
              value={layoutForm.changeNote}
              onChange={(e) => setLayoutForm({ ...layoutForm, changeNote: e.target.value })}
            />
          </FormField>
        </form>
      </Modal>

      <ConfirmationDialog
        isOpen={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        onConfirm={handleArchiveOrRestore}
        title={
          confirmTarget?.status === 'ARCHIVED' ? 'Restore Custom Field' : 'Archive Custom Field'
        }
        message={
          confirmTarget?.status === 'ARCHIVED'
            ? `Restore "${confirmTarget?.label}" (${confirmTarget?.fieldKey}) back to active status?`
            : `Archive "${confirmTarget?.label}" instead of deleting so saved historical business values remain intact?`
        }
        confirmLabel={confirmTarget?.status === 'ARCHIVED' ? 'Restore Field' : 'Archive Field'}
        destructive={confirmTarget?.status !== 'ARCHIVED'}
        confirming={confirmBusy}
      />
    </ListWorkspaceTemplate>
  );
}

export default function CustomizationPage() {
  return (
    <RouteAccessGuard
      requiresAuth
      requiresOrg
      title="Custom Fields & Forms"
      anyPermissions={[PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW]}
    >
      <CustomizationStudioBody />
    </RouteAccessGuard>
  );
}
