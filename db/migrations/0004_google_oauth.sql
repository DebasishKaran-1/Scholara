-- Google sign-in (M-OAuth): an account made this way has no password, so password_hash becomes optional. An account
-- keeps at least one way to sign in: a password, a linked Google subject, or both.
alter table users alter column password_hash drop not null;
alter table users add column google_sub text;
create unique index users_google_sub on users (google_sub) where google_sub is not null;
alter table users add constraint users_auth_method check (password_hash is not null or google_sub is not null);
