'use strict';

const { z } = require('zod');

const USER_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  PENDING_VERIFICATION: 'PENDING_VERIFICATION',
  SUSPENDED: 'SUSPENDED',
  LOCKED: 'LOCKED',
  DISABLED: 'DISABLED',
  ARCHIVED: 'ARCHIVED'
});

const EMAIL_SCHEMA = z.string().trim().toLowerCase().email('Enter a valid email address.').max(255);

const STRONG_PASSWORD_SCHEMA = z
  .string()
  .min(10, 'Password must be at least 10 characters long.')
  .max(128, 'Password must not exceed 128 characters.')
  .refine((val) => val.trim() === val && !/\s/.test(val), 'Password must not contain whitespace.')
  .refine(
    (val) => /[a-zA-Z]/.test(val) && /[\d!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(val),
    'Password must include at least one letter and one number or symbol.'
  );

const registerAccountSchema = z.object({
  email: EMAIL_SCHEMA,
  password: STRONG_PASSWORD_SCHEMA,
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(200)
});

const acceptInviteSchema = z.object({
  token: z.string().trim().min(16, 'Invalid invitation token.').max(512),
  password: STRONG_PASSWORD_SCHEMA,
  fullName: z.string().trim().min(2).max(200).optional()
});

const loginSchema = z.object({
  email: EMAIL_SCHEMA,
  password: z.string().min(1, 'Password is required.').max(128),
  totpCode: z.string().trim().min(6).max(32).optional()
});

const verifyEmailSchema = z.object({
  token: z.string().trim().min(16, 'Invalid verification token.').max(512)
});

const forgotPasswordSchema = z.object({
  email: EMAIL_SCHEMA
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token.').max(512),
  newPassword: STRONG_PASSWORD_SCHEMA
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: STRONG_PASSWORD_SCHEMA
});

const refreshSessionSchema = z
  .object({
    refreshToken: z.string().trim().min(16).max(512).optional()
  })
  .optional()
  .default({});

const mfaCodeVerifySchema = z.object({
  code: z.string().trim().min(6, 'MFA code is required.').max(32)
});

const mfaChallengeSchema = z.object({
  mfaToken: z.string().trim().min(16, 'MFA challenge token is required.').max(512),
  code: z.string().trim().min(6, 'MFA or recovery code is required.').max(32)
});

const mfaDisableSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  code: z.string().trim().min(6, 'Valid MFA or recovery code is required.').max(32)
});

module.exports = {
  USER_STATUSES,
  EMAIL_SCHEMA,
  STRONG_PASSWORD_SCHEMA,
  registerAccountSchema,
  acceptInviteSchema,
  loginSchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  changePasswordSchema,
  refreshSessionSchema,
  mfaCodeVerifySchema,
  mfaChallengeSchema,
  mfaDisableSchema
};
