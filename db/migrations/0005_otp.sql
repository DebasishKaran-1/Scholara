-- Email sign-in by one-time code (M-OTP). A code is tiny (6 digits) and short-lived, unlike the long-lived email_tokens, so it
-- gets its own table with its own attempt counter. Only an HMAC of the code is stored, keyed by SCHOLARA_OTP_SECRET.
-- An account signed up this way has no password and no Google subject; it keeps at least one way to sign in because Google
-- already requires one of the other two, so the constraint also accepts a verified email (set once the first code is confirmed).
create table otp_codes (
  id bigserial primary key,
  email text not null,
  code_hash text not null,
  created_at bigint not null,
  expires_at bigint not null,
  attempts int not null default 0,
  consumed_at bigint
);
create index otp_codes_email on otp_codes (email, created_at desc);
grant select, insert, update, delete on otp_codes to scholara_auth;
grant usage, select on sequence otp_codes_id_seq to scholara_auth;

alter table users drop constraint users_auth_method;
alter table users add constraint users_auth_method check (password_hash is not null or google_sub is not null or email_verified_at is not null);
