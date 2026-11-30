# ECC subset

A curated, markdown-only slice of [ECC](https://github.com/affaan-m/ECC) (Everything Claude Code, MIT,
`ECC-LICENSE`), copied from commit `4adeee6` on 2026-12-01. Nothing from ECC's hooks, install scripts,
MCP configs or `npx ecc-universal setup` is included, so none of its code runs automatically.

Chosen for this repo's stack (Next.js 16 + Turbopack, TypeScript, React, Expo/React Native, Supabase/Postgres):

- **Agents** (`agents/`): planner, architect, code-architect, code-explorer, code-reviewer, security-reviewer,
  typescript-reviewer, react-reviewer, database-reviewer, build-error-resolver, silent-failure-hunter,
  refactor-cleaner, type-design-analyzer, seo-specialist.
- **Skills** (`skills/`): nextjs-turbopack, typescript-patterns, react-patterns, react-performance,
  react-native-patterns, postgres-patterns, database-migrations, security-review, api-design,
  frontend-patterns, backend-patterns, error-handling, verification-loop, search-first, seo,
  deployment-patterns, coding-standards, mcp-server-patterns, git-workflow.
- **Commands** (`commands/`), prefixed `ecc-` so they don't shadow Claude Code's built-in `/plan` and
  `/code-review`: `/ecc-plan`, `/ecc-feature-dev`, `/ecc-build-fix`, `/ecc-code-review`,
  `/ecc-refactor-clean`, `/ecc-react-review`.

ECC's generic advice yields to `CLAUDE.md`: this repo has no test suite or linter (`npm run build` is the only
check), migrations live in `supabase/migrations/`, and `proxy.ts` is the middleware. Where a skill or agent
suggests `npx eslint`, `knip`, a test runner or a different migration flow, follow `CLAUDE.md` instead.
To pull a newer version, re-copy the same files from the ECC repo; do not run its setup script.
