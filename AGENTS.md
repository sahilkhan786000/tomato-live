# Tomato Live

Read PROBLEM_STATEMENT.md fully. Preserve it unchanged. Check IMPLEMENTATION_STATUS.md and REQUIREMENTS.md before working. Stay within the requested phase.

Use strict TypeScript in npm workspaces. Keep Express thin, validate with Zod, enforce role and resource ownership, sanitize errors and retain request IDs. Preserve evaluator URLs, Idempotency-Key, unwrapped actor and offer responses, order id/status/total and signed raw webhook bytes. Never expose admin provisioning via the eval hook.

PostgreSQL owns correctness. Preserve the custom migration checks and partial indexes. Use Prisma transactions and parameterized SQL for locks. Redis is transient. Dispatch belongs in a separate idempotent worker with bounded retries. Never invent data or claim exactly-once delivery.

Run generate, migrate against disposable services, lint, build and test from root. Update coverage and status with actual results. Never commit secrets, publish or deploy without permission.

