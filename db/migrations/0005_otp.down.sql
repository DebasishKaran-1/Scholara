alter table users drop constraint users_auth_method;
alter table users add constraint users_auth_method check (password_hash is not null or google_sub is not null);
drop table otp_codes;
