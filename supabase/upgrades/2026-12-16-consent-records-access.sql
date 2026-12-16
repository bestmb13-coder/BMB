-- Fix: signed consent forms were not being saved or shown.
-- The consent_records table was missing its permissions, so the server could not save
-- new records and the dashboard could not read them. Adds access only; deletes nothing.
grant select, insert on public.consent_records to service_role;
grant select on public.consent_records to authenticated;
