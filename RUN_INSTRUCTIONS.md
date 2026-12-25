# Running NOVA STORE

## Development

```powershell
cd nova-web
npm.cmd install
npm.cmd run dev
```

Open `http://127.0.0.1:3000`.

Do not start a second server on port 3000 or stop the active server without authorization.

## Tests

```powershell
npm.cmd test
npm.cmd run lint
.\node_modules\.bin\tsc.cmd --noEmit
```

## Isolated build

Set `NOVA_DB_PATH` to a test or backup copy and set `NOVA_NEXT_DIST_DIR` to a directory outside `.next`.

```powershell
$env:NOVA_DB_PATH="C:\absolute\path\to\test.sqlite"
$env:NOVA_NEXT_DIST_DIR=".next-validation"
.\node_modules\.bin\next.cmd build --webpack
```

## Production migration

No production Migration is executed from this document. A migration requires a reviewed test copy, a backup, successful tests, and explicit approval.
