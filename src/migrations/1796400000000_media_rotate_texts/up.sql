-- Data-only migration: the rotate buttons in the media library and their one error message.
-- Touches only these three system_texts rows and never overwrites a row that already exists.
-- Applied once (tracked in schema_migrations); fresh installs already get the same rows from the initial seed.

insert into system_texts (id, content, area, code) values ('fb988ee5-906a-431f-a17e-04f149239497', '{"ru":"Повернуть влево","en":"Rotate left"}'::jsonb, 'admin', 'rotate_left') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('c458628d-c536-4326-b2c4-157eb4995c87', '{"ru":"Повернуть вправо","en":"Rotate right"}'::jsonb, 'admin', 'rotate_right') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('0cfaaa9a-8f48-4fa4-9bd4-5c65113a31d6', '{"ru":"Изображение изменилось, попробуйте ещё раз","en":"The image changed meanwhile, try again"}'::jsonb, 'admin', 'MEDIA_CHANGED') on conflict (code) do nothing;
