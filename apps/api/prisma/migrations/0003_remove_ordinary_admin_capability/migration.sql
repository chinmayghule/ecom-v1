-- 0003_remove_ordinary_admin_capability
--
-- Retire the legacy ordinary ADMIN capability (HIGH-02, SC6/AUTH-05).
-- Administrator authority is exclusively a local AdminAccount row; no
-- ordinary UserCapability row may ever authorize an admin action.
--
-- D-02 retirement record: pre-existing ADMIN capability rows are disposable
-- dev/test data and are deliberately deleted with NO backfill or conversion
-- to another capability. PostgreSQL cannot drop a single enum value, so the
-- type is recreated without ADMIN after those rows are gone.

DELETE FROM "user_capabilities" WHERE "capability" = 'ADMIN';

-- Recreate the Capability enum without ADMIN (mirrors 0002's type rewrite).
CREATE TYPE "capability_new" AS ENUM ('CUSTOMER', 'MERCHANT');
ALTER TABLE "user_capabilities" ALTER COLUMN "capability" TYPE "capability_new" USING ("capability"::text::"capability_new");
DROP TYPE "Capability";
ALTER TYPE "capability_new" RENAME TO "Capability";
