'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  FormField,
  PermissionGate,
  SelectInput,
  StatusBadge,
  TextArea,
  TextInput,
  ValidationSummary
} from '../../../components';
import { useNotifications } from '../../../hooks/useNotifications';
import { usePermissions } from '../../../hooks/usePermissions';
import { customizationService } from '../../../services';
import panelStyles from './CustomFieldsPanel.module.css';

const { PERMISSIONS } = shared;

export function CustomFieldsPanel({
  entityType,
  entityId,
  entityStatus = 'ACTIVE',
  entityLabel = 'record'
}) {
  const notify = useNotifications();
  const { hasPermission } = usePermissions();
  const canView = hasPermission(PERMISSIONS.CUSTOMIZATION_FIELDS_VIEW);
  const canEditValues = hasPermission(PERMISSIONS.CUSTOMIZATION_VALUES_EDIT);

  const [fields, setFields] = useState([]);
  const [draftValues, setDraftValues] = useState({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);

  const loadCustomFields = useCallback(async () => {
    if (!entityType || !entityId || !canView) {
      setFields([]);
      setDraftValues({});
      return;
    }
    setLoading(true);
    setFormError(null);
    try {
      const res = await customizationService.getEntityCustomFields(entityType, entityId);
      setFields(res.data?.fields || []);
      setDraftValues(res.data?.values || {});
    } catch (err) {
      notify.error('Custom fields unavailable', err.message || 'Unable to load metadata fields.');
    } finally {
      setLoading(false);
    }
  }, [canView, entityId, entityType, notify]);

  useEffect(() => {
    loadCustomFields();
  }, [loadCustomFields]);

  async function handleSaveCustomValues(event) {
    event.preventDefault();
    if (!entityType || !entityId) return;

    const editablePayload = {};
    for (const def of fields) {
      if (def.fieldType === 'FORMULA' || def.status !== 'ACTIVE') continue;
      if (def.editPermission && !hasPermission(def.editPermission)) continue;
      editablePayload[def.fieldKey] = draftValues[def.fieldKey] ?? null;
    }

    setSaving(true);
    setFormError(null);
    try {
      const res = await customizationService.upsertEntityCustomFields(entityType, entityId, {
        values: editablePayload,
        entityStatus
      });
      setFields(res.data?.fields || []);
      setDraftValues(res.data?.values || {});
      notify.success('Custom fields saved', `Updated metadata for ${entityLabel}.`);
    } catch (err) {
      setFormError({
        message: err.message || 'Custom field validation failed.',
        details: err.details || []
      });
    } finally {
      setSaving(false);
    }
  }

  if (!entityId || !canView) return null;

  return (
    <section className={panelStyles.panel} aria-label="Custom Fields">
      <div className={panelStyles.header}>
        <div>
          <h3 className={panelStyles.heading}>Custom Metadata Fields ({fields.length})</h3>
          <p className={panelStyles.subcopy}>
            Organization-defined metadata rendered with field-level authorization.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={loadCustomFields} disabled={loading}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {fields.length === 0 ? (
        <p className={panelStyles.subcopy}>
          {loading
            ? 'Loading custom fields...'
            : `No active custom fields defined for ${entityType}.`}
        </p>
      ) : (
        <form className={panelStyles.panel} onSubmit={handleSaveCustomValues}>
          {formError ? (
            <ValidationSummary message={formError.message} details={formError.details} />
          ) : null}
          <div className={panelStyles.grid}>
            {fields.map((field) => {
              const currentVal = draftValues[field.fieldKey];
              const userCanEditField =
                canEditValues &&
                field.status === 'ACTIVE' &&
                field.fieldType !== 'FORMULA' &&
                (!field.editPermission || hasPermission(field.editPermission));

              if (field.fieldType === 'FORMULA') {
                return (
                  <FormField
                    key={field.id}
                    id={`cf-${field.fieldKey}`}
                    label={`${field.label} (Formula)`}
                  >
                    <div className={panelStyles.formulaReadout}>
                      {currentVal !== null && currentVal !== undefined ? String(currentVal) : '—'}
                    </div>
                  </FormField>
                );
              }

              if (field.fieldType === 'BOOLEAN') {
                return (
                  <FormField
                    key={field.id}
                    id={`cf-${field.fieldKey}`}
                    label={field.label}
                    required={field.isRequired}
                  >
                    <SelectInput
                      value={currentVal === true ? 'true' : currentVal === false ? 'false' : ''}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDraftValues({
                          ...draftValues,
                          [field.fieldKey]: raw === '' ? null : raw === 'true'
                        });
                      }}
                      disabled={!userCanEditField}
                    >
                      <option value="">Unset</option>
                      <option value="true">Yes (true)</option>
                      <option value="false">No (false)</option>
                    </SelectInput>
                  </FormField>
                );
              }

              if (field.fieldType === 'SELECT') {
                return (
                  <FormField
                    key={field.id}
                    id={`cf-${field.fieldKey}`}
                    label={field.label}
                    required={field.isRequired}
                  >
                    <SelectInput
                      value={currentVal || ''}
                      onChange={(e) =>
                        setDraftValues({
                          ...draftValues,
                          [field.fieldKey]: e.target.value || null
                        })
                      }
                      disabled={!userCanEditField}
                    >
                      <option value="">Select...</option>
                      {(field.options || []).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </SelectInput>
                  </FormField>
                );
              }

              if (field.fieldType === 'LONG_TEXT') {
                return (
                  <FormField
                    key={field.id}
                    id={`cf-${field.fieldKey}`}
                    label={field.label}
                    required={field.isRequired}
                  >
                    <TextArea
                      value={currentVal ?? ''}
                      onChange={(e) =>
                        setDraftValues({ ...draftValues, [field.fieldKey]: e.target.value })
                      }
                      disabled={!userCanEditField}
                    />
                  </FormField>
                );
              }

              const inputType =
                field.fieldType === 'DATE'
                  ? 'date'
                  : field.fieldType === 'INTEGER' ||
                      field.fieldType === 'DECIMAL' ||
                      field.fieldType === 'CURRENCY' ||
                      field.fieldType === 'PERCENTAGE'
                    ? 'number'
                    : field.fieldType === 'EMAIL'
                      ? 'email'
                      : field.fieldType === 'URL'
                        ? 'url'
                        : 'text';

              return (
                <FormField
                  key={field.id}
                  id={`cf-${field.fieldKey}`}
                  label={field.label}
                  required={field.isRequired}
                >
                  <TextInput
                    type={inputType}
                    value={currentVal ?? ''}
                    onChange={(e) =>
                      setDraftValues({ ...draftValues, [field.fieldKey]: e.target.value })
                    }
                    disabled={!userCanEditField}
                  />
                  {field.viewPermission || field.editPermission ? (
                    <StatusBadge label="Permission Guarded" variant="info" />
                  ) : null}
                </FormField>
              );
            })}
          </div>
          <PermissionGate permission={PERMISSIONS.CUSTOMIZATION_VALUES_EDIT}>
            <div>
              <Button type="submit" size="sm" variant="primary" loading={saving}>
                Save Custom Fields
              </Button>
            </div>
          </PermissionGate>
        </form>
      )}
    </section>
  );
}
