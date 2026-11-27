# Step 00: Readiness Check - Notes

## Tool Versions

- **Node.js**: `v24.14.1`
- **npm**: `11.19.0`
- **Git**: `2.53.0.windows.2`
- **Wrangler**: `4.169.0`

## Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Yes | None needed; verified fork and clone workflow, diff inspection in GitHub Desktop, commit, tag (`step-00-done`), and push origin. |
| 2. The terminal | Yes | None needed; ran CLI checks (`node >= 24`, `npm`, `git`, `npx wrangler`), handled commands, and verified session-scoped environment variables. |
| 3. Reading TypeScript | Yes | None needed; correctly analyzed `checkStock` function, Zod schema validation (`.int().positive()`), `await` on promises, and HTTP 404 response handling. |
| 4. HTTP, JSON and APIs | Yes | None needed; identified HTTP request/response components, status codes (200, 404), `content-type: application/json` header, and parsed JSON payload. |
| 5. SQL basics | Yes | None needed; predicted query output (`Karachi Foods \| 500`), evaluated `WHERE` filtering, `JOIN`, `GROUP BY`, and PK/FK relationships. |
| 6. Keeping secrets safe | Yes | None needed; verified `.gitignore` for `.dev.vars`, local vs production secret configuration (`wrangler secret put`), and key rotation protocol. |
| 7. Working with Claude in a Claude project | Yes | None needed; configured project workspace with local folder, enforced "never commit or push" rules, plan approval, and skill usage. |
