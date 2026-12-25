-- Emails are matched in any letter case. Not UNIQUE: accounts created before that may differ only in case.
CREATE INDEX IF NOT EXISTS users_email_lower_idx ON users (lower(email));
