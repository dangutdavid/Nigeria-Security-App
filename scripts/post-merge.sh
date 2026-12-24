#!/bin/bash
set -e
pnpm install --frozen-lockfile
# Apply the hand-written migrations. Never "drizzle-kit push": the schema file
# declares no row-level security, so a push would drop every policy.
pnpm --filter @workspace/db run migrate
