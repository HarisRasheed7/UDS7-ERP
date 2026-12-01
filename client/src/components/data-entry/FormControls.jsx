'use client';

import { cloneElement, isValidElement } from 'react';
import styles from './FormControls.module.css';

function buildControlClassName({ error, warning, readOnly, className = '' }) {
  return [
    styles.control,
    error ? styles.controlError : warning ? styles.controlWarning : '',
    readOnly ? styles.controlReadOnly : '',
    className
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Accessible form field wrapper linking `<label>`, required mark, help text, and error/warning states.
 */
export function FormField({
  id,
  label,
  required = false,
  hint = null,
  error = null,
  warning = null,
  loading = false,
  children
}) {
  const hintId = hint ? `${id}-hint` : null;
  const feedbackId = error ? `${id}-error` : warning ? `${id}-warning` : null;
  const describedBy = [feedbackId, hintId].filter(Boolean).join(' ') || undefined;

  const enhancedChild = isValidElement(children)
    ? cloneElement(children, {
        id,
        'aria-invalid': error ? 'true' : undefined,
        'aria-describedby': describedBy,
        error,
        warning
      })
    : children;

  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label htmlFor={id} className={styles.label}>
          {label}
          {required ? (
            <span className={styles.requiredMark} aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      </div>

      <div className={styles.controlWrap}>
        {enhancedChild}
        {loading ? <span className={styles.loadingTag}>Loading...</span> : null}
      </div>

      {error ? (
        <p id={feedbackId} className={styles.errorText} role="alert">
          {error}
        </p>
      ) : warning ? (
        <p id={feedbackId} className={styles.warningText}>
          {warning}
        </p>
      ) : null}

      {hint ? (
        <p id={hintId} className={styles.hintText}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput({
  error = null,
  warning = null,
  readOnly = false,
  className = '',
  ...props
}) {
  return (
    <input
      readOnly={readOnly}
      className={buildControlClassName({ error, warning, readOnly, className })}
      {...props}
    />
  );
}

export function SelectInput({ error = null, warning = null, className = '', children, ...props }) {
  return (
    <select className={buildControlClassName({ error, warning, className })} {...props}>
      {children}
    </select>
  );
}

export function TextArea({
  error = null,
  warning = null,
  readOnly = false,
  className = '',
  ...props
}) {
  return (
    <textarea
      readOnly={readOnly}
      className={`${buildControlClassName({ error, warning, readOnly, className })} ${styles.textarea}`}
      {...props}
    />
  );
}

export function Checkbox({ id, label, checked, onChange, disabled = false }) {
  return (
    <label htmlFor={id} className={styles.checkboxRow}>
      <input
        id={id}
        type="checkbox"
        className={styles.checkboxInput}
        checked={Boolean(checked)}
        onChange={onChange}
        disabled={disabled}
      />
      <span>{label}</span>
    </label>
  );
}
