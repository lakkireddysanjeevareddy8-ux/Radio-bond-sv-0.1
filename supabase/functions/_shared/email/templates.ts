// Responsive, WCAG-accessible branded HTML and plain-text email templates for WSG-01

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface CaregiverInviteTemplateParams {
  ownerLabel: string;
  deviceName: string;
  roomLabel: string;
  roleLabel: string;
  inviteDeepLink: string;
  inviteToken: string;
  expiresHours?: number;
}

export function renderCaregiverInvitationEmail(params: CaregiverInviteTemplateParams): {
  subject: string;
  html: string;
  text: string;
} {
  const hours = params.expiresHours ?? 24;
  const ownerSafe = escapeHtml(params.ownerLabel || 'A WSG-01 device owner');
  const deviceSafe = escapeHtml(params.deviceName || 'WSG-01 Washroom Guardian');
  const roomSafe = escapeHtml(params.roomLabel || 'Washroom');
  const roleSafe = escapeHtml(params.roleLabel || 'Emergency Responder');
  const linkSafe = escapeHtml(params.inviteDeepLink);
  const tokenSafe = escapeHtml(params.inviteToken);

  const subject = `You're invited as a WSG-01 Caregiver for ${params.deviceName || 'Washroom Safety Guardian'}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F1F5F9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #CBD5E1;">
          <tr>
            <td style="background-color:#0F172A;padding:24px 28px;">
              <p style="margin:0;font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:#38BDF8;font-weight:700;">WSG-01 Washroom Safety Guardian</p>
              <h1 style="margin:8px 0 0 0;font-size:22px;line-height:28px;color:#FFFFFF;font-weight:700;">Caregiver Safety Invitation</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 16px 0;font-size:16px;line-height:24px;color:#1E293B;">
                <strong>${ownerSafe}</strong> has invited you to receive remote emergency alerts and assist with safety monitoring for their washroom guardian device.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;margin:0 0 24px 0;">
                <tr>
                  <td style="padding:16px 18px;font-size:14px;line-height:22px;color:#334155;">
                    <div><strong>Device:</strong> ${deviceSafe}</div>
                    <div><strong>Location Label:</strong> ${roomSafe}</div>
                    <div><strong>Assigned Role:</strong> ${roleSafe}</div>
                    <div><strong>Expiration:</strong> Valid for ${hours} hours (single-use)</div>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px 0;">
                <tr>
                  <td style="border-radius:8px;background-color:#1D4ED8;">
                    <a href="${linkSafe}" style="display:inline-block;padding:14px 24px;font-size:16px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">
                      Accept Caregiver Invitation
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 12px 0;font-size:14px;line-height:21px;color:#475569;">
                No Bluetooth pairing is required. Sign in with <strong>this exact email address</strong> (or create a WSG-01 account with this email), and access will activate automatically once accepted.
              </p>
              <p style="margin:0 0 16px 0;font-size:13px;line-height:20px;color:#475569;word-break:break-all;">
                If the button does not open the app automatically, open the WSG-01 app and enter invitation code:<br />
                <code style="display:inline-block;margin-top:6px;padding:8px 10px;background-color:#F1F5F9;border:1px solid #CBD5E1;border-radius:6px;color:#0F172A;font-size:12px;">${tokenSafe}</code>
              </p>
              <hr style="border:none;border-top:1px solid #E2E8F0;margin:20px 0;" />
              <p style="margin:0;font-size:12px;line-height:18px;color:#64748B;">
                Security notice: Your account is not linked unless you sign in, verify your email, and accept this invitation. If you did not expect this request, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    'WSG-01 Washroom Safety Guardian — Caregiver Invitation',
    '',
    `${params.ownerLabel || 'A WSG-01 device owner'} has invited you to help monitor emergency alerts.`,
    `Device: ${params.deviceName || 'WSG-01'}`,
    `Location Label: ${params.roomLabel || 'Washroom'}`,
    `Assigned Role: ${params.roleLabel || 'Emergency Responder'}`,
    `Expiration: Single-use, valid for ${hours} hours`,
    '',
    `Accept in app: ${params.inviteDeepLink}`,
    `Or paste invitation code inside the WSG-01 app after signing in with this email: ${params.inviteToken}`,
    '',
    'No Bluetooth pairing is required. If you did not expect this invitation, ignore this email.',
  ].join('\n');

  return { subject, html, text };
}

export function renderSupabaseAuthEmailTemplate(
  kind: 'otp' | 'confirmation' | 'magic_link' | 'recovery'
): { subject: string; html: string; text: string } {
  const copy: Record<typeof kind, { title: string; lead: string; subject: string; cta?: string; tokenHint: string }> = {
    otp: {
      subject: 'Your WSG-01 Verification Code',
      title: 'One-Time Sign-In Code',
      lead: 'Enter this 6-digit code in your WSG-01 Washroom Safety Guardian app to sign in securely.',
      tokenHint: '{{ .Token }}',
    },
    confirmation: {
      subject: 'Confirm Your WSG-01 Account Email',
      title: 'Verify Your Email Address',
      lead: 'Confirm your email address to activate account security and remote caregiver emergency notifications.',
      cta: 'Verify Email Address',
      tokenHint: '{{ .ConfirmationURL }}',
    },
    magic_link: {
      subject: 'Sign In to WSG-01 Washroom Safety Guardian',
      title: 'Sign-In Link',
      lead: 'Use the link below or enter the verification code to sign in to your WSG-01 account.',
      cta: 'Sign In to WSG-01',
      tokenHint: '{{ .ConfirmationURL }}',
    },
    recovery: {
      subject: 'Reset Your WSG-01 Password',
      title: 'Password Recovery Request',
      lead: 'We received a request to reset your WSG-01 account password. This link expires automatically and works once.',
      cta: 'Reset Password',
      tokenHint: '{{ .ConfirmationURL }}',
    },
  };

  const c = copy[kind];
  const actionBlock = c.cta
    ? `<p style="margin:20px 0;"><a href="${c.tokenHint}" style="display:inline-block;padding:14px 22px;background:#1D4ED8;color:#FFFFFF;text-decoration:none;border-radius:8px;font-weight:700;">${c.cta}</a></p>`
    : `<p style="margin:20px 0;font-size:28px;letter-spacing:6px;font-weight:800;color:#0F172A;background:#F8FAFC;padding:14px 20px;border:1px solid #CBD5E1;border-radius:8px;display:inline-block;">{{ .Token }}</p>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:24px;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:12px;border:1px solid #CBD5E1;overflow:hidden;">
    <tr><td style="background:#0F172A;padding:22px 26px;color:#FFFFFF;"><div style="font-size:12px;color:#38BDF8;font-weight:700;">WSG-01 SAFETY GUARDIAN</div><h1 style="margin:6px 0 0 0;font-size:20px;">${c.title}</h1></td></tr>
    <tr><td style="padding:26px;"><p style="margin:0 0 12px 0;font-size:15px;line-height:22px;">${c.lead}</p>${actionBlock}<p style="margin:18px 0 0 0;font-size:12px;color:#64748B;">If you did not initiate this request, secure your email account and ignore this message.</p></td></tr>
  </table>
</body>
</html>`;

  const text = `${c.title}\n\n${c.lead}\n\n${c.cta ? c.tokenHint : 'Code: {{ .Token }}'}\n`;
  return { subject: c.subject, html, text };
}
