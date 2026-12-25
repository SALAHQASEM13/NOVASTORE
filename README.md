# NOVA STORE

NOVA STORE is an Arabic multi-vendor e-commerce project for graduation delivery.

## Features

- User, seller, company, and administrator roles.
- Product catalog, search, filters, variants, SKU, and inventory.
- Shopping cart, COD orders, purchase history, and invoices.
- NOVA TRACK shipments and return workflows.
- Saved addresses, recently viewed products, compare, notifications, and stock watch.
- Local Ollama AI integration with an explicit fallback.
- Virtual Try-On is disabled until a real local model or engine is connected.

## Requirements

- Windows with Node.js 20 or newer.
- npm.
- SQLite and Better SQLite are included through project dependencies.
- Optional: Ollama on loopback for local AI.

## Install

```powershell
cd nova-web
npm.cmd install
```

## Run

The approved preview is `http://127.0.0.1:3000`.

Do not start a second preview on port 3000 or stop an existing server without approval.

```powershell
npm.cmd run dev
```

## Validation

```powershell
npm.cmd test
npm.cmd run lint
.\node_modules\.bin\tsc.cmd --noEmit
```

For an isolated production build:

```powershell
$env:NOVA_DB_PATH="C:\absolute\path\to\graduation-backup.sqlite"
$env:NOVA_NEXT_DIST_DIR=".next-graduation-readiness"
.\node_modules\.bin\next.cmd build --webpack
```

## Database

The default database is `data/nova-store.sqlite`.

The approved production migrations have already been applied: Variants, Graduation features, and Email OTP.
For later migrations, always use a fresh SQLite Backup API copy and do not apply them unless reviewed and explicitly approved.

Before applying production migrations:

1. Create a unique backup.
2. Verify `quick_check` and `foreign_key_check`.
3. Apply migrations to a copied database first.
4. Re-run migrations and verify idempotency.
5. Keep a rollback copy and stop the process on any error.

The graduation migration requires the `20261207_product_variants` migration to be recorded first.

## External integrations

The project does not claim real integrations for:

- electronic payments,
- carrier tracking,
- email,
- SMS,
- Virtual Try-On.

COD remains pending collection until a real collection is recorded.

## Email OTP

Email OTP code is implemented as a migration-backed feature. SMTP delivery uses environment variables documented in `.env.example`.

No SMTP credentials are stored. Actual email delivery remains unverified until local SMTP settings are supplied and tested.

Customer and independent seller registration do not require SMTP; accounts can sign in immediately while email remains unverified. Independent sellers are activated immediately, including existing pending sellers when they next sign in. Company accounts continue through company-document verification, and administrator accounts continue to require email verification. Public registration never grants an administrator role.
