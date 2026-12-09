-- 0004_drop_deprecated_lifecycle_labels
--
-- IN-02 (LOW-02 enum drift): migration 0002 rewrote the PG
-- "UserLifecycleStatus" type retaining the Clerk-era labels
-- CLOSURE_REQUESTED/CLOSURE_ACCEPTED as unused deprecated values because
-- PostgreSQL cannot drop enum values in place. D-08 removed those states
-- from the root identity, and application code never references them, so
-- rewrite the type once more without them. The schema enum and the PG
-- type now agree exactly (checked by `prisma migrate diff` in
-- scripts/verify-phase-01.sh).
--
-- Disposable-data note (D-02): this cast fails if any row still carries a
-- deprecated label. All identity rows are disposable dev/test data (D-02)
-- and no code path writes those labels, so no data remediation is needed;
-- a populated database with such a row must be remediated before deploy.

ALTER TABLE "users" ALTER COLUMN "lifecycle_status" DROP DEFAULT;
CREATE TYPE "UserLifecycleStatus_new" AS ENUM ('ACTIVE', 'DELETION_PENDING', 'ANONYMIZED');
ALTER TABLE "users" ALTER COLUMN "lifecycle_status" TYPE "UserLifecycleStatus_new" USING ("lifecycle_status"::text::"UserLifecycleStatus_new");
DROP TYPE "UserLifecycleStatus";
ALTER TYPE "UserLifecycleStatus_new" RENAME TO "UserLifecycleStatus";
ALTER TABLE "users" ALTER COLUMN "lifecycle_status" SET DEFAULT 'ACTIVE';
