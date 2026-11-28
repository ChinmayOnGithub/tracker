# Resend password reset template

Tracker sends password-reset emails from the verified domain:

`Tracker OS <no-reply@chinmaypatil.com>`

The application uses the built-in email markup until a published Resend template ID is configured. This keeps password recovery available while the template is being created.

## Create the template in Resend

1. Open the Resend dashboard and go to **Emails → Templates**.
2. Create a template named **Tracker OS Password Reset**.
3. Set the subject to **Reset your Tracker OS password**.
4. Set the sender to **Tracker OS <no-reply@chinmaypatil.com>** if the editor asks for a sender.
5. Add the variables below. Use the exact uppercase keys.

| Variable | Type | Purpose |
| --- | --- | --- |
| `APP_NAME` | String | Product name |
| `RESET_URL` | String | Single-use password reset link |
| `EXPIRY_MINUTES` | Number | Link lifetime in minutes |

## Template HTML

Paste this into the template HTML editor. The triple braces are intentional: they insert the generated URL as an attribute value.

```html
<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 28px; color: #172033;">
  <p style="font-size: 13px; font-weight: 700; letter-spacing: .08em; color: #64748b;">{{{APP_NAME}}}</p>
  <h1 style="font-size: 24px; margin: 24px 0 12px;">Reset your password</h1>
  <p style="line-height: 1.6; color: #475569;">
    We received a request to reset the password for your {{{APP_NAME}}} account.
    Use the button below to choose a new password.
  </p>
  <p style="margin: 28px 0;">
    <a href="{{{RESET_URL}}}" style="display: inline-block; padding: 12px 22px; border-radius: 6px; background: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600;">
      Reset password
    </a>
  </p>
  <p style="font-size: 14px; line-height: 1.6; color: #64748b;">
    This link expires in {{{EXPIRY_MINUTES}}} minutes. It can only be used once.
  </p>
  <p style="font-size: 13px; line-height: 1.6; color: #64748b;">
    If the button does not work, copy this URL into your browser:<br>
    <a href="{{{RESET_URL}}}" style="color: #2563eb; word-break: break-all;">{{{RESET_URL}}}</a>
  </p>
  <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 28px 0;">
  <p style="font-size: 12px; color: #94a3b8;">
    If you did not request this change, you can ignore this email. Your password will not change.
  </p>
</div>
```

If the editor supports a plain-text version, use:

```text
Reset your {{{APP_NAME}}} password

We received a request to reset your password. Open this link to choose a new password:

{{{RESET_URL}}}

This link expires in {{{EXPIRY_MINUTES}}} minutes and can only be used once.
If you did not request this change, you can ignore this email.
```

6. Preview the template with sample values.
7. Publish it. Draft templates cannot be used for sending.
8. Copy the template ID from its details page.

## Configure Vercel

Add this environment variable to the **Production** environment:

`RESEND_PASSWORD_RESET_TEMPLATE_ID=<published-template-id>`

The existing `RESEND_API_KEY` is used by the server. The sender can be overridden with:

`EMAIL_FROM=Tracker OS <no-reply@chinmaypatil.com>`

If `EMAIL_FROM` is not set, Tracker uses that verified-domain sender by default. Do not expose either variable to client-side code.

After changing production variables, redeploy the production deployment.

## Delivery test

Request a password reset for an account with an email address you can access. Confirm:

- Resend shows the request as accepted and then delivered.
- The email arrives in the inbox (check spam if needed).
- The button and fallback URL open Tracker's reset-password page.
- The link works once and expires after 30 minutes.

A successful API response means Resend accepted the request. It does not, by itself, prove inbox delivery.
