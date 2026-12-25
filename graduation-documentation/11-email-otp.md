# Email verification and OTP

## State

The project contains an OTP implementation prepared for registration, login, and password reset.

An SMTP adapter is included without credentials. It is not possible to test actual delivery until the owner supplies SMTP configuration locally.

The configured Gmail attempt returned SMTP login denied. Actual email delivery is therefore not confirmed.

## Environment

Use `.env.example` as the template. Never commit:

- SMTP_PASS
- provider API keys
- user passwords
- live database files

## OTP controls

- 6 numeric digits.
- 5-minute expiry.
- 60-second resend cooldown.
- 5 failed attempts.
- SHA-256 hash storage.
- one-time challenge use.
- previous challenge invalidated before issuing another.

## Activation

1. Apply `20261223_email_otp.sql` to an isolated test database first.
2. Configure SMTP locally with environment variables.
3. Test registration, login, resend, expiry, and password reset.
4. Apply migration to production only with explicit approval.

## Registration and login policy

Customer and independent seller registration do not require SMTP. They can sign in immediately, and their email remains unverified (`email_verified=0`). Missing OTP tables or SMTP configuration do not block public registration.

Independent seller accounts are activated immediately and do not require administrator approval; existing pending independent sellers are activated when they next sign in. Company accounts continue through company-document verification. Administrator accounts continue to require email verification. `NOVA_REQUIRE_LOGIN_OTP=1` separately enables OTP at every login. Any enabled OTP policy requires the OTP migration and working SMTP delivery. Public registration never grants an administrator role.

## External provider

No SMTP credentials, paid email provider, or external account are configured. Actual delivery is not claimed until tested with a real inbox.
