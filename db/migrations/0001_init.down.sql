drop table if exists import_batches, messages, conversations, pdf_files, document_evidence, evidence, document_sources, sources, documents, projects, audit_events, sessions, users cascade;
drop function if exists scholara_current_user();
drop function if exists scholara_set_rev();
drop sequence if exists scholara_rev;
-- roles scholara_app and scholara_auth are cluster-wide and are left in place.
