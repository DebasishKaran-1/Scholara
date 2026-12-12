alter table users drop constraint users_auth_method;
drop index users_google_sub;
alter table users drop column google_sub;
alter table users alter column password_hash set not null;
