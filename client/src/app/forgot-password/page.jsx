'use client';

import Link from 'next/link';
import { useState } from 'react';
import shared from '@platform/shared';
import { StatusBadge, ValidationSummary } from '../../components';
import { AuthLayout } from '../../layouts';
import { authService } from '../../services';
import styles from '../workspace.module.css';

const { forgotPasswordSchema } = shared;

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorState, setErrorState] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setErrorState({
        message: 'Enter a valid work email address.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      await authService.requestPasswordReset(parsed.data.email);
      setSubmitted(true);
    } catch (err) {
      setErrorState({
        message: err.message || 'Unable to process password reset request.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Reset Password"
      subtitle="Request a single-use password reset token if your account exists."
    >
      {submitted ? (
        <div className={styles.fieldStack}>
          <StatusBadge label="Request Accepted" variant="info" showDot />
          <p className={styles.mutedCopy}>
            If an account matches that email address, reset instructions have been issued. Existing
            sessions will be revoked once the password reset completes.
          </p>
          <div className={styles.inlineRow}>
            <Link href="/reset-password" className={styles.primaryBtn}>
              Enter Reset Token
            </Link>
            <Link href="/login" className={styles.secondaryBtn}>
              Back to Sign In
            </Link>
          </div>
        </div>
      ) : (
        <form className={styles.fieldStack} onSubmit={handleSubmit} noValidate>
          {errorState ? (
            <ValidationSummary message={errorState.message} details={errorState.details} />
          ) : null}

          <div className={styles.fieldGroup}>
            <label htmlFor="forgot-email" className={styles.label}>
              Account Email
            </label>
            <input
              id="forgot-email"
              type="email"
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <button type="submit" className={styles.primaryBtn} disabled={submitting}>
            {submitting ? 'Submitting...' : 'Request Reset Link'}
          </button>
        </form>
      )}

      <div className={styles.authLinksRow}>
        <Link href="/login">Return to Sign In</Link>
      </div>
    </AuthLayout>
  );
}
