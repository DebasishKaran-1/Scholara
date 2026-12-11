-- Single-use, expiring tokens for email verification and password reset (M6 email). Only the SHA-256 of a token is stored.
create table email_tokens (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  purpose text not null check (purpose in ('verify', 'reset')),
  created_at bigint not null,
  expires_at bigint not null,
  used_at bigint
);
create index email_tokens_user on email_tokens (user_id, purpose);
grant select, insert, update, delete on email_tokens to scholara_auth;
