-- Emails are stored lowercase so login lookups are case-insensitive by construction.
ALTER TABLE "users" ADD CONSTRAINT "users_email_lowercase" CHECK (email = lower(email));
