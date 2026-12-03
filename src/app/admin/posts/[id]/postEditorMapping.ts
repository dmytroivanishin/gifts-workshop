import type * as z from "zod";
import { postSchema } from "@/common/validation/schemas";
import { LocalizedText, Media, PopulatedCategory, PopulatedPost, PopulatedPostMedia, Tag } from "@/types";

// The API can return a gallery/poster reference as a bare id string instead of the
// fully populated object, depending on which populate() path produced it.
export type LoosePostMedia = Omit<PopulatedPostMedia, "media"> & { media: Media | string };

export interface SelectedMedia {
  mediaId: string;
  url: string;
  position?: { x: number; y: number; zoom: number };
}

export type PostFormValues = z.infer<typeof postSchema>;

const mediaIdOf = (postMedia: LoosePostMedia): string =>
  typeof postMedia.media === "string" ? postMedia.media : postMedia.media.id;

const toLocalizedText = (value: LocalizedText | string | undefined, locale: string): LocalizedText =>
  typeof value === "string" ? { [locale]: value } : value || {};

// Form values for an existing post; gallery order is its position in the list.
export function postToFormValues(post: PopulatedPost, locale: string): Partial<PostFormValues> {
  const category = post.category as PopulatedCategory | string | undefined;
  const collection = post.collection as { id: string } | string | undefined;
  const categoryId = typeof category !== "string" ? category?.id || "" : category;
  const collectionId = typeof collection !== "string" ? collection?.id || "" : collection;
  const poster = post.poster as { id: string } | string | undefined;

  return {
    title: toLocalizedText(post.title, locale),
    description: toLocalizedText(post.description, locale),
    categoryId,
    collectionId: collectionId || post.collectionId || "",
    inStock: post.inStock,
    price: post.price ?? null,
    status: post.status,
    tagsIds: post.tags ? post.tags.map((tagOrId: Tag | string) => (typeof tagOrId === "string" ? tagOrId : tagOrId.id)) : [],
    posterId: poster ? (typeof poster === "string" ? poster : poster.id) : undefined,
    createdAt: post.createdAt ? new Date(post.createdAt).toISOString().slice(0, 16) : undefined,
    media: post.media
      ? (post.media as LoosePostMedia[]).map((postMedia, index) => ({
          order: index + 1,
          mediaId: mediaIdOf(postMedia),
          position: postMedia.position || undefined,
        }))
      : [],
  };
}

export function postToSelectedImages(post: PopulatedPost): SelectedMedia[] {
  return post.media.map((postMedia) => ({
    mediaId: postMedia.media.id,
    url: postMedia.media.thumbnailUrl,
    position: postMedia.position,
  }));
}

// Every media the stored post holds: its gallery and its cover.
export function savedMediaIds(post: PopulatedPost | undefined): string[] {
  if (!post) return [];
  const galleryIds = ((post.media ?? []) as LoosePostMedia[]).map(mediaIdOf);
  const poster = post.poster as { id: string } | string | undefined;
  const posterId = typeof poster === "string" ? poster : poster?.id;
  return posterId ? [...new Set([...galleryIds, posterId])] : galleryIds;
}

// The cover is always one of the gallery photos: the current one while it is there, otherwise the first.
export function coverFor(gallery: readonly SelectedMedia[], coverId: string): SelectedMedia | undefined {
  return gallery.find((image) => image.mediaId === coverId) ?? gallery[0];
}

// Tags the active category suggests go first and get a star; the rest follow alphabetically.
export function buildTagOptions(
  tags: Tag[],
  activeCategory: Pick<PopulatedCategory, "tagsIds"> | undefined,
  resolveTitle: (name: LocalizedText) => string
): { value: string; label: string }[] {
  const isSuggested = (tag: Tag): boolean => !!activeCategory?.tagsIds?.includes(tag.id);
  return [...tags]
    .sort((first, second) => {
      const suggestedDifference = Number(isSuggested(second)) - Number(isSuggested(first));
      if (suggestedDifference !== 0) return suggestedDifference;
      return resolveTitle(first.name).localeCompare(resolveTitle(second.name));
    })
    .map((tag) => {
      const title = resolveTitle(tag.name);
      return { value: tag.id, label: isSuggested(tag) ? `${title} (★)` : title };
    });
}

const isBlank = (value: unknown): boolean => value === undefined || value === "";

// Whether two states of the form hold the same data, which is what "unsaved changes" means in the editor.
// A missing key, undefined and "" are equal: typing into an empty field and erasing it is not a change.
export function sameFormValues(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (isBlank(left) || isBlank(right)) return isBlank(left) && isBlank(right);
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  return [...keys].every((key) => sameFormValues(leftRecord[key], rightRecord[key]));
}
