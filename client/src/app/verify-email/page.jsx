'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import shared from '@platform/shared';
import { LoadingState, StatusBadge, ValidationSummary } from '../../components';
import { AuthLayout } from '../../layouts';
import { authService } from '../../services';
import styles from '../workspace.module.css';

const { verifyEmailSchema } = shared;

function VerifyEmailForm() {
  const searchParams = useSearchParams();
  const [token, setToken] = useState(searchParams.get('token') || '');
  const [submitting, setSubmitting] = useState(false);
  const [verified, setVerified] = useState(false);
  const [errorState, setErrorState] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = verifyEmailSchema.safeParse({ token });
    if (!parsed.success) {
      setErrorState({
        message: 'Provide a valid single-use email verification token.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      await authService.verifyEmail(parsed.data.token);
      setVerified(true);
    } catch (err) {
      setErrorState({
        message: err.message || 'Email verification failed.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  return verified ? (
    <div className={styles.fieldStack}>
      <StatusBadge label="Email Verified" variant="success" showDot />
      <p className={styles.mutedCopy}>
        Your email has been verified and your account is now active.
      </p>
      <Link href="/login" className={styles.primaryBtn}>
        Continue to Sign In
      </Link>
    </div>
  ) : (
    <form className={styles.fieldStack} onSubmit={handleSubmit} noValidate>
      {errorState ? (
        <ValidationSummary message={errorState.message} details={errorState.details} />
      ) : null}

      <div className={styles.fieldGroup}>
        <label htmlFor="verify-token" className={styles.label}>
          Verification Token
        </label>
        <input
          id="verify-token"
          type="text"
          className={styles.input}
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
        />
      </div>

      <button type="submit" className={styles.primaryBtn} disabled={submitting}>
        {submitting ? 'Verifying...' : 'Verify Email Address'}
      </button>
    </form>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthLayout
      title="Verify Email Address"
      subtitle="Activate your account with the single-use verification token."
    >
      <Suspense fallback={<LoadingState title="Loading Verification Form" />}>
        <VerifyEmailForm />
      </Suspense>
      <div className={styles.authLinksRow}>
        <Link href="/login">Back to Sign In</Link>
      </div>
    </AuthLayout>
  );
}
