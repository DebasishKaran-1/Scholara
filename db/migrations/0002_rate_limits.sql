-- Persistent, shared request counters (roadmap 3.12). Used by the auth routes now and the AI route later; replaces any in-process limiter.
create table rate_limits (
  bucket text not null,
  window_start bigint not null,
  count int not null default 0,
  primary key (bucket, window_start)
);
grant select, insert, update, delete on rate_limits to scholara_auth;
