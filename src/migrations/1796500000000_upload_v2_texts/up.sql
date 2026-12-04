-- Data-only migration: messages for the image error codes of the v2 upload and its drop-zone hint. Never overwrites an existing row;
-- fresh installs already get the same rows from the initial seed.

insert into system_texts (id, content, area, code) values ('a24a1c8a-7bf0-4c95-84fd-8485c0e667a2', '{"ru":"Неподдерживаемый формат изображения","en":"Unsupported image format"}'::jsonb, 'admin', 'UNSUPPORTED_IMAGE_FORMAT') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('38db6b4d-4860-4706-b7dc-61fb4795cadd', '{"ru":"Не удалось прочитать изображение","en":"The image could not be read"}'::jsonb, 'admin', 'IMAGE_UNREADABLE') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('2d49634e-e8c4-4e24-b349-188f7405e098', '{"ru":"Слишком большое изображение","en":"The image is too large"}'::jsonb, 'admin', 'IMAGE_TOO_MANY_PIXELS') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('c3a51f6c-a17c-4f23-9e6e-f318d6e73f38', '{"ru":"Не удалось обработать фото","en":"The photo could not be processed"}'::jsonb, 'admin', 'IMAGE_PROCESSING_FAILED') on conflict (code) do nothing;
insert into system_texts (id, content, area, code) values ('355b3411-e34d-4c3d-bd65-167abb24c477', '{"ru":"PNG или JPG до","en":"PNG or JPG up to"}'::jsonb, 'admin', 'media_limits_v2') on conflict (code) do nothing;
