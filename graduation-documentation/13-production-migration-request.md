# Production migration status

The approved migrations were applied to production on 23 December 2026:

1. `20261207_product_variants`
2. `20261223_graduation_features`
3. `20261223_email_otp`

The sequence was tested on a fresh backup and included:

- Backup API copy.
- `quick_check`.
- `foreign_key_check`.
- Order/item/user/product count comparison.
- Idempotent re-run.
- Protected-data snapshot comparison.
- Rollback plan.
- Stop on any error.
