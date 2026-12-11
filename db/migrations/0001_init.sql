-- Scholara schema, version 1. Plain Postgres; no extension required.
-- Every data row carries user_id; primary keys are (user_id, id) so client-generated ids stay valid and cannot collide across users.
-- Timestamps are epoch milliseconds, as in the client types. Deletes are tombstones (deleted_at) so they can sync.
-- rev is a database-wide increasing revision, set by trigger on every insert and update: "everything after revision N".

create sequence scholara_rev;

create function scholara_set_rev() returns trigger language plpgsql as $$
begin
  new.rev := nextval('scholara_rev');
  return new;
end $$;

-- ---------- accounts (reachable only by the auth role) ----------
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  display_name text not null default '',
  email_verified_at bigint,
  created_at bigint not null,
  failed_logins int not null default 0,
  locked_until bigint
);
create unique index users_email_lower on users (lower(email));

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at bigint not null,
  expires_at bigint not null,
  last_seen_at bigint not null
);
create index sessions_user on sessions (user_id);

create table audit_events (
  id bigserial primary key,
  user_id uuid references users(id) on delete set null,
  event text not null,
  at bigint not null,
  detail text not null default ''
);

-- ---------- library ----------
create table projects (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  name text not null,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, id)
);

create table documents (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  project_id text not null,
  title text not null,
  content text not null,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, id),
  foreign key (user_id, project_id) references projects (user_id, id) on delete cascade
);
create index documents_project on documents (user_id, project_id);

create table sources (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  type text not null,
  title text not null,
  authors jsonb not null default '[]',
  container_title text,
  year int,
  doi text,
  url text,
  abstract text,
  volume text,
  issue text,
  pages text,
  page_count int,
  publisher text,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, id)
);

create table document_sources (
  user_id uuid not null references users(id) on delete cascade,
  document_id text not null,
  source_id text not null,
  added_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, document_id, source_id)
);

-- source_id has no foreign key on purpose: a dangling source reference is valid in the client model.
create table evidence (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  source_id text not null,
  type text not null,
  excerpt text not null,
  notes text not null default '',
  pages text,
  section text,
  location text,
  pdf_file_id text,
  pdf_page int,
  tags text[] not null default '{}',
  origin text not null default 'manual',
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, id)
);

create table document_evidence (
  user_id uuid not null references users(id) on delete cascade,
  document_id text not null,
  evidence_id text not null,
  added_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, document_id, evidence_id)
);

-- Metadata only; the bytes live in the object store under u/<user_id>/pdf/<id>.
create table pdf_files (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  source_id text not null,
  filename text not null,
  size bigint not null,
  sha256 text not null,
  page_count int not null,
  imported_at bigint not null,
  extraction jsonb not null,
  object_key text,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  created_batch text,
  primary key (user_id, id)
);

-- ---------- AI conversations ----------
create table conversations (
  user_id uuid not null references users(id) on delete cascade,
  id text not null,
  project_id text not null,
  document_id text not null,
  title text not null,
  schema_version int not null default 1,
  created_at bigint not null,
  updated_at bigint not null,
  deleted_at bigint,
  rev bigint not null default 0,
  primary key (user_id, id)
);

-- body holds the existing StoredMessage JSON unchanged, so the frozen M4-B and M4-C validators keep applying.
create table messages (
  user_id uuid not null references users(id) on delete cascade,
  conversation_id text not null,
  id text not null,
  seq bigserial,
  role text not null,
  created_at bigint not null,
  body jsonb not null,
  primary key (user_id, conversation_id, id),
  foreign key (user_id, conversation_id) references conversations (user_id, id) on delete cascade
);
create index messages_order on messages (user_id, conversation_id, seq);

-- ---------- migration batches ----------
create table import_batches (
  user_id uuid not null references users(id) on delete cascade,
  batch_id text not null,
  started_at bigint not null,
  finished_at bigint,
  status text not null,
  counts jsonb not null default '{}',
  primary key (user_id, batch_id)
);

-- revision triggers
do $$
declare t text;
begin
  foreach t in array array['projects','documents','sources','document_sources','evidence','document_evidence','pdf_files','conversations'] loop
    execute format('create trigger %I_rev before insert or update on %I for each row execute function scholara_set_rev()', t, t);
  end loop;
end $$;

-- ---------- row-level security ----------
-- The application sets app.user_id per transaction (set_config(..., true)). FORCE applies the policies to the table owner too.
create function scholara_current_user() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

do $$
declare t text;
begin
  foreach t in array array['projects','documents','sources','document_sources','evidence','document_evidence','pdf_files','conversations','messages','import_batches'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I_isolation on %I using (user_id = scholara_current_user()) with check (user_id = scholara_current_user())', t, t);
  end loop;
end $$;

-- ---------- roles ----------
-- scholara_app: library and conversations, subject to RLS. scholara_auth: accounts and sessions only, no library access.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'scholara_app') then create role scholara_app login; end if;
  if not exists (select 1 from pg_roles where rolname = 'scholara_auth') then create role scholara_auth login; end if;
end $$;

grant usage on schema public to scholara_app, scholara_auth;
grant select, insert, update, delete on projects, documents, sources, document_sources, evidence, document_evidence, pdf_files, conversations, messages, import_batches to scholara_app;
grant usage, select on sequence scholara_rev to scholara_app;
grant usage, select on sequence messages_seq_seq to scholara_app;
grant select, insert, update, delete on users, sessions to scholara_auth;
grant select, insert on audit_events to scholara_auth;
grant usage, select on sequence audit_events_id_seq to scholara_auth;
