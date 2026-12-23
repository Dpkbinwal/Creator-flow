-- G27 (docs/35): changing the sign-in email goes through a link sent to the new address; the token row carries it.
ALTER TABLE "auth_tokens" ADD COLUMN IF NOT EXISTS "new_email" TEXT;
