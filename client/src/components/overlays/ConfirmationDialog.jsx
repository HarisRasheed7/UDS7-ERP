'use client';

import { Button } from '../common/Button';
import { StatusBadge } from '../common/StatusBadge';
import { Modal } from './Modal';

/**
 * Proportional confirmation dialog (`06-UI-UX-SPECIFICATION.md` Sec 34) separating
 * low-risk actions cleanly from destructive or irreversible business confirmations.
 */
export function ConfirmationDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  consequence = null,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  confirming = false
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={confirming ? undefined : onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={confirming}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? 'dangerSolid' : 'primary'}
            onClick={onConfirm}
            loading={confirming}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {destructive ? <StatusBadge label="High-Risk Action" variant="danger" showDot /> : null}
      <p
        style={{ margin: 0, color: 'var(--color-text-primary)', fontSize: 'var(--font-size-body)' }}
      >
        {message}
      </p>
      {consequence ? (
        <p
          style={{
            margin: 0,
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-surface-subtle)',
            border: '1px solid var(--color-border-subtle)',
            color: 'var(--color-text-secondary)',
            fontSize: 'var(--font-size-body-sm)'
          }}
        >
          {consequence}
        </p>
      ) : null}
    </Modal>
  );
}
