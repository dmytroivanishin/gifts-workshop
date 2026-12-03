// What the post editor's media picker shows. First the media this post already works with (ticked now, or
// saved on it), in the order of `ownIds`, so they can be unticked without searching; then the media no post
// holds, in the list's own order. Media held by other posts is left out.
export function pickerVisibleMedia<T extends { id: string }>(
  allMedia: readonly T[],
  freeIds: ReadonlySet<string>,
  ownIds: ReadonlySet<string>
): T[] {
  const byId = new Map(allMedia.map((media) => [media.id, media]));
  const own = [...ownIds].flatMap((id) => byId.get(id) ?? []);
  const free = allMedia.filter((media) => freeIds.has(media.id) && !ownIds.has(media.id));
  return [...own, ...free];
}
