-- Data-only migration: the post editor's unsaved-changes dialog and the "draft saved" toast.
-- Touches only these four system_texts rows and never overwrites a row that already exists.
-- Applied once (tracked in schema_migrations); fresh installs already get the same rows from the initial seed.

insert into system_texts (id, content, area, code) values ('c894b7dc-f479-46d4-90ff-abdced547ab1', '{"ru":"Перед уходом","en":"Before you leave"}'::jsonb, 'admin', 'unsaved_leave_title') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('dff2dc45-6cd4-483f-8c43-a011d87a515b', '{"ru":"Есть несохранённая информация. Обновить работу перед уходом?","en":"There is unsaved information. Update the work before leaving?"}'::jsonb, 'admin', 'unsaved_leave_message') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('162c374b-1288-4b03-96bf-8dca30b140d2', '{"ru":"Уйти без сохранения","en":"Leave without saving"}'::jsonb, 'admin', 'unsaved_leave_discard') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('9a1a9dc5-0e3a-4d0b-98e1-8ca9571d84f0', '{"ru":"Черновик сохранён","en":"Draft saved"}'::jsonb, 'admin', 'draft_saved') on conflict (code) do nothing;
