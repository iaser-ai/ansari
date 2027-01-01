CREATE TABLE "auth"."email_verification_cleared" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"cleared_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "auth"."email_verification_cleared" ADD CONSTRAINT "email_verification_cleared_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- The two statements below are written by hand (#483). Count first, with
-- apps/auth/scripts/email-verification/counts.sql. Apply with
-- --single-transaction; a second run fails at CREATE TABLE and changes nothing.
-- The guest condition is the one in packages/types/src/guest-address.ts.
--
-- 1. No password account has proven its address, so none keeps the mark. An
-- account with a Google or Apple identity keeps it: the provider vouched.
WITH "cleared" AS (
	UPDATE "auth"."users" AS "u" SET "email_verified" = false
	WHERE "u"."email_verified"
		AND NOT EXISTS (
			SELECT 1 FROM "auth"."account" AS "a"
			WHERE "a"."user_id" = "u"."id" AND "a"."provider_id" IN ('google', 'apple')
		)
		AND NOT translate("u"."email", 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') ~ '^guest_[a-z0-9]{10}@(ansari[.]chat|askansari[.]ai)$'
	RETURNING "u"."id"
)
INSERT INTO "auth"."email_verification_cleared" ("user_id") SELECT "id" FROM "cleared";
--> statement-breakpoint
-- 2. Guests are never asked for a code: nobody reads mail at their addresses.
UPDATE "auth"."users" SET "email_verified" = true
WHERE NOT "email_verified"
	AND translate("email", 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') ~ '^guest_[a-z0-9]{10}@(ansari[.]chat|askansari[.]ai)$';
