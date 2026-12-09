-- 0002_firebase_identity
--
-- Firebase identity migration (Plan 01.2-02, D-02/D-08/D-09/D-10/D-17).
-- Hand-reviewed on top of the Prisma schema diff, following the 0001
-- hand-SQL precedent (trigger function appended below).
--
-- D-02 retirement record: all pre-existing identity rows are disposable
-- dev/test data. This migration deliberately retires them with NO backfill
-- and NO email-based reconnection (U-18): the clerk_subject column (and any
-- values in it) is dropped, and the identity_tombstones table (keyed HMAC
-- digests of Clerk subjects) is dropped. The DO block below logs the counts
-- present at apply time so the retirement is recorded, not silent.
DO $$
DECLARE
  tombstone_count BIGINT;
  clerk_count BIGINT;
BEGIN
  SELECT count(*) INTO tombstone_count FROM "identity_tombstones";
  SELECT count("clerk_subject") INTO clerk_count FROM "users";
  RAISE NOTICE '0002 retiring identity_tombstones rows: %, users.clerk_subject values: %', tombstone_count, clerk_count;
END $$;

-- UserLifecycleStatus: Prisma now exposes ACTIVE/DELETION_PENDING/ANONYMIZED
-- only (D-08). PostgreSQL cannot drop enum values in place, so the PG type is
-- rewritten and the two Clerk-era labels are retained as unused deprecated
-- values; application code must never reference them.
ALTER TABLE "users" ALTER COLUMN "lifecycle_status" DROP DEFAULT;
CREATE TYPE "UserLifecycleStatus_new" AS ENUM ('ACTIVE', 'CLOSURE_REQUESTED', 'CLOSURE_ACCEPTED', 'DELETION_PENDING', 'ANONYMIZED');
ALTER TABLE "users" ALTER COLUMN "lifecycle_status" TYPE "UserLifecycleStatus_new" USING ("lifecycle_status"::text::"UserLifecycleStatus_new");
DROP TYPE "UserLifecycleStatus";
ALTER TYPE "UserLifecycleStatus_new" RENAME TO "UserLifecycleStatus";
ALTER TABLE "users" ALTER COLUMN "lifecycle_status" SET DEFAULT 'ACTIVE';

-- firebase_uid replaces clerk_subject (nullable unique: multiple NULLs allowed).
ALTER TABLE "users" DROP COLUMN "clerk_subject";
ALTER TABLE "users" ADD COLUMN "firebase_uid" VARCHAR(255);
CREATE UNIQUE INDEX "users_firebase_uid_key" ON "users"("firebase_uid");

-- Permanent HMAC tombstone retired; replaced by temporary PendingDeletion.
DROP TABLE "identity_tombstones";
DROP TYPE "TombstoneRevocationOutcome";

-- CreateEnum
CREATE TYPE "PendingDeletionStatus" AS ENUM ('PENDING', 'FAILED');

-- CreateEnum
CREATE TYPE "AdminAccountStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateTable
CREATE TABLE "admin_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "firebase_uid" VARCHAR(255) NOT NULL,
    "email" VARCHAR(320),
    "status" "AdminAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_deletions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error_code" VARCHAR(128),
    "next_attempt_at" TIMESTAMPTZ(6),
    "status" "PendingDeletionStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_deletions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_accounts_firebase_uid_key" ON "admin_accounts"("firebase_uid");

-- CreateIndex
CREATE UNIQUE INDEX "pending_deletions_user_id_key" ON "pending_deletions"("user_id");

-- AddForeignKey
ALTER TABLE "pending_deletions" ADD CONSTRAINT "pending_deletions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- D-10 disjointness (hand-added, 0001 precedent): a firebase_uid must never
-- exist in both users and admin_accounts. The advisory xact lock serializes
-- concurrent opposite-table inserts for the same uid so exactly one commits.
-- NULL uids (anonymized rows) are exempt and multiple NULLs remain allowed
-- via the nullable unique indexes above.
CREATE FUNCTION reject_cross_identity_uid() RETURNS trigger AS $$
BEGIN
  IF NEW."firebase_uid" IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW."firebase_uid"));
  IF TG_TABLE_NAME = 'users' THEN
    IF EXISTS (SELECT 1 FROM "admin_accounts" WHERE "firebase_uid" = NEW."firebase_uid") THEN
      RAISE EXCEPTION 'firebase_uid already exists as an administrator identity';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM "users" WHERE "firebase_uid" = NEW."firebase_uid") THEN
      RAISE EXCEPTION 'firebase_uid already exists as an ordinary identity';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_uid_disjoint
  BEFORE INSERT OR UPDATE OF "firebase_uid" ON "users"
  FOR EACH ROW EXECUTE FUNCTION reject_cross_identity_uid();

CREATE TRIGGER admin_accounts_uid_disjoint
  BEFORE INSERT OR UPDATE OF "firebase_uid" ON "admin_accounts"
  FOR EACH ROW EXECUTE FUNCTION reject_cross_identity_uid();
