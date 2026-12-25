# Database setup

## Default database

The application opens `data/nova-store.sqlite` unless `NOVA_DB_PATH` is set.

## New database

1. Set `NOVA_DB_PATH` to a new temporary or approved database path.
2. Start the application or run approved migrations.
3. Create the first account and follow the project's role setup.
4. Do not copy real user, payment, or order data into a demo database.

## Backup

Use SQLite's Backup API rather than copying a live database file directly.

Verify with:

```sql
PRAGMA quick_check;
PRAGMA foreign_key_check;
```

Also compare orders, order items, products, users, invoices, and stock counts as relevant.

## Migration order

Do not apply the graduation migration before Product Variants migration `20261207_product_variants`.

The runner is fail-closed and will not record graduation tables if prerequisites or the Variant migration are missing.

## Restoration

1. Stop write operations.
2. Verify the backup in a separate file.
3. Restore the backup to a new database file.
4. Run integrity checks.
5. Never replace an open SQLite database while the server is writing to it.
