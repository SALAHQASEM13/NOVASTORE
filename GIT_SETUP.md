# Git setup

A Git executable is not available in the current shell, so a public repository was not initialized or published.

Before creating a repository, ensure `.gitignore` excludes:

- `.env*` except `.env.example`
- `data/*.sqlite*`
- `node_modules`
- `.next*`
- backup and temporary databases
- private uploads and documents

Do not commit credentials or production database files.
