/**
 * Classifies Supabase Auth OTP errors accurately without masking API key,
 * SMTP, or server errors as "invalid email address".
 */
export function classifySignInOtpError(error: { message?: string; status?: number; code?: string }): string {
  const msg = String(error?.message || '').trim();
  const lower = msg.toLowerCase();
  const status = typeof error?.status === 'number' ? error.status : 0;

  if (
    lower.includes('invalid api key') ||
    lower.includes('no api key') ||
    lower.includes('invalid jwt') ||
    status === 401
  ) {
    return 'App backend authentication configuration error (invalid Supabase API key).';
  }

  if (
    lower.includes('sending confirmation email') ||
    lower.includes('error sending') ||
    lower.includes('smtp') ||
    status >= 500
  ) {
    return 'Verification email could not be sent (backend SMTP/email delivery error).';
  }

  if (lower.includes('rate limit') || status === 429) {
    return 'Too many requests. Please wait a minute before requesting another code.';
  }

  if (
    lower.includes('unable to validate email') ||
    lower.includes('invalid format') ||
    lower.includes('invalid email')
  ) {
    return 'Please enter a valid email address.';
  }

  return msg || 'Failed to send verification code.';
}
