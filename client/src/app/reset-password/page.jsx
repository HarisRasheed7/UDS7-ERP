'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import shared from '@platform/shared';
import { LoadingState, StatusBadge, ValidationSummary } from '../../components';
import { AuthLayout } from '../../layouts';
import { authService } from '../../services';
import styles from '../workspace.module.css';

const { resetPasswordSchema } = shared;

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const [token, setToken] = useState(searchParams.get('token') || '');
  const [newPassword, setNewPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [errorState, setErrorState] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = resetPasswordSchema.safeParse({ token, newPassword });
    if (!parsed.success) {
      setErrorState({
        message: 'Provide a valid reset token and strong new password.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      await authService.confirmPasswordReset(parsed.data);
      setDone(true);
    } catch (err) {
      setErrorState({
        message: err.message || 'Password reset failed.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  return done ? (
    <div className={styles.fieldStack}>
      <StatusBadge label="Password Reset Complete" variant="success" showDot />
      <p className={styles.mutedCopy}>
        Your password has been updated and prior active sessions have been revoked cleanly.
      </p>
      <Link href="/login" className={styles.primaryBtn}>
        Sign In with New Password
      </Link>
    </div>
  ) : (
    <form className={styles.fieldStack} onSubmit={handleSubmit} noValidate>
      {errorState ? (
        <ValidationSummary message={errorState.message} details={errorState.details} />
      ) : null}

      <div className={styles.fieldGroup}>
        <label htmlFor="reset-token" className={styles.label}>
          Reset Token
        </label>
        <input
          id="reset-token"
          type="text"
          className={styles.input}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
      </div>

      <div className={styles.fieldGroup}>
        <label htmlFor="reset-new-password" className={styles.label}>
          New Strong Password
        </label>
        <input
          id="reset-new-password"
          type="password"
          className={styles.input}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          required
        />
      </div>

      <button type="submit" className={styles.primaryBtn} disabled={submitting}>
        {submitting ? 'Updating Password...' : 'Confirm Password Reset'}
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthLayout
      title="Set New Password"
      subtitle="Confirm your single-use password reset token and assign a new password."
    >
      <Suspense fallback={<LoadingState title="Loading Reset Form" />}>
        <ResetPasswordForm />
      </Suspense>
      <div className={styles.authLinksRow}>
        <Link href="/login">Back to Sign In</Link>
      </div>
    </AuthLayout>
  );
}
