---
description: Run this workflow at the end of a coding session to sync docs, verify npm run check, and prepare a topic branch commit.
---
# Session Wrap-up Workflow

1. **Sync Specs**: Update the relevant spec under `docs/` (`ARCHITECTURE.md`, `TECH_STACK.md`, `API_AND_DOMAIN_CONTRACT.md`) and `README.md` if contracts or scripts changed.
2. **Verify Gate**: Run `npm run check` (`lint && typecheck && test && build`) and confirm exit code `0`.
3. **Branch Check**: Confirm changes are on a topic branch (`feat/*`, `fix/*`, `chore/*`), never directly on `main`.
4. **Independent Review**: Hand off diff, test results, and known limitations for independent Codex review before pushing or opening a PR.
