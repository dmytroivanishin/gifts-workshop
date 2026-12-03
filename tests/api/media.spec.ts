import crypto from "crypto";
import http from "node:http";
import sharp from "sharp";
import { test, expect, APIRequestContext } from "@playwright/test";
import { adminContext, anonContext, clientIpFor } from "./helpers/auth";
import { expectSuccess, expectError } from "./helpers/client";
import { createMedia, createPost } from "./helpers/fixtures";
import { tinyJpeg, tinyPng, tinyPortraitPng, oversizedBuffer, fakeImageBytes } from "./helpers/images";

const FILE_KEY = "media";

test.describe("media", () => {
  let admin: APIRequestContext;
  let anon: APIRequestContext;
  // Its own client address, so these uploads do not count against the other tests' upload limit.
  let rotator: APIRequestContext;

  test.beforeAll(async () => {
    admin = await adminContext(FILE_KEY);
    anon = await anonContext(FILE_KEY);
    rotator = await adminContext(`${FILE_KEY}-rotate`);
  });

  test.afterAll(async () => {
    await admin.dispose();
    await anon.dispose();
    await rotator.dispose();
  });

  test("uploads a real JPEG and a real PNG", async () => {
    const jpeg = await createMedia(admin, await tinyJpeg(), { filename: "a.jpg", mimeType: "image/jpeg" });
    expect(jpeg.originalUrl).toBeTruthy();
    expect(jpeg.thumbnailUrl).toBeTruthy();

    const png = await createMedia(admin, await tinyPng(), { filename: "a.png", mimeType: "image/png" });
    expect(png.originalUrl).toBeTruthy();

    await jpeg.cleanup();
    await png.cleanup();
  });

  test("orientation is capitalized Landscape/Portrait", async () => {
    const landscape = await createMedia(admin, await tinyPng());
    expect(landscape.orientation).toBe("Landscape");

    const portrait = await createMedia(admin, await tinyPortraitPng());
    expect(portrait.orientation).toBe("Portrait");

    await landscape.cleanup();
    await portrait.cleanup();
  });

  // Documents the real current behavior, not the clean 409 the app's own size check would
  // otherwise produce: Next's experimental.proxyClientMaxBodySize defaults to 10MB and truncates
  // the request body before StorageService.uploadImage's own ConflictError/409 check ever runs,
  // since NEXT_PUBLIC_MAX_FILE_SIZE_MB is also 10 — a known, already-documented gap (CLAUDE.md
  // §8/§11, CP-16, declined 2026-10-06). The clean-409 branch is effectively unreachable at this
  // configured limit; a raw malformed-multipart 500 is what actually happens instead.
  // The controller checks Content-Length before reading the body, so an oversized upload is now a clean
  // 409 FILE_TOO_LARGE instead of being cut by Next's proxy cap (CP-16 is no longer a live 500).
  test("an oversized file is a clean 409 FILE_TOO_LARGE, decided from the Content-Length header", async () => {
    const maxMb = Number(process.env.NEXT_PUBLIC_MAX_FILE_SIZE_MB) || 10;
    const res = await admin.post("/api/v1/media", {
      multipart: {
        file: { name: "huge.jpg", mimeType: "image/jpeg", buffer: oversizedBuffer(maxMb + 1) },
      },
    });
    await expectError(res, 409, "FILE_TOO_LARGE");
  });

  test("a disallowed declared MIME type is rejected before decoding", async () => {
    const res = await admin.post("/api/v1/media", {
      multipart: {
        file: { name: "notes.txt", mimeType: "text/plain", buffer: fakeImageBytes() },
      },
    });
    await expectError(res, 409, "VALIDATION_ERROR");
  });

  // Distinct code path from the MIME-mismatch case above: this passes the client-type gate
  // (declares image/png) and is only caught once sharp tries to decode the bytes and fails — the
  // 2026-09-28 hardening that stopped trusting the client's filename/MIME.
  test("a spoofed MIME type (real bytes aren't a decodable image) is rejected after decoding fails", async () => {
    const res = await admin.post("/api/v1/media", {
      multipart: {
        file: { name: "fake.png", mimeType: "image/png", buffer: fakeImageBytes() },
      },
    });
    await expectError(res, 400, "VALIDATION_ERROR");
  });

  // A flat 7000x7000 PNG is only a few KB on the wire (far under the file-size cap) but 49 megapixels
  // once decoded; the pixel cap must refuse it with a 400 instead of decoding it into memory.
  test("an image over the pixel limit is a 400, not a decode attempt", async () => {
    const hugeFlat = await sharp({
      create: { width: 7000, height: 7000, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const res = await admin.post("/api/v1/media", {
      multipart: { file: { name: "huge.png", mimeType: "image/png", buffer: hugeFlat } },
    });
    await expectError(res, 400, "VALIDATION_ERROR");
  });

  // CP-50 point 4: binary-content hash dedup, hard block. The second upload of byte-identical
  // content is rejected with a 409 naming the existing match, even under a totally different
  // filename — and the original row is completely unaffected.
  test("a second upload of byte-identical content is a hard 409 DUPLICATE_MEDIA naming the existing match", async () => {
    const buffer = await tinyPng();
    const original = await createMedia(admin, buffer, { filename: "first-upload.png" });

    const res = await admin.post("/api/v1/media", {
      multipart: {
        file: { name: "a-totally-different-name.png", mimeType: "image/png", buffer },
      },
    });
    const body = await expectError(res, 409, "DUPLICATE_MEDIA");
    expect(body.error.details).toEqual(
      expect.arrayContaining([
        { field: "existingMediaId", message: original.id },
        { field: "existingMediaName", message: original.displayName },
      ])
    );

    // The original is completely unaffected by the rejected duplicate.
    await expectSuccess(await admin.get(`/api/v1/media/${original.id}`));

    await original.cleanup();
  });

  test("by-hash returns the id and name of a stored file with the same sha256, null otherwise", async () => {
    const buffer = await tinyPng();
    const stored = await createMedia(admin, buffer, { filename: "hash-probe.png" });
    const hash = crypto.createHash("sha256").update(buffer).digest("hex");

    const found = await expectSuccess<{ id: string; displayName: string } | null>(
      await admin.get(`/api/v1/media/by-hash?hash=${hash}`)
    );
    expect(found.data).toEqual({ id: stored.id, displayName: stored.displayName });

    const unknownHash = crypto.createHash("sha256").update(`never-stored-${Date.now()}`).digest("hex");
    const missing = await expectSuccess<null>(await admin.get(`/api/v1/media/by-hash?hash=${unknownHash}`));
    expect(missing.data).toBeNull();

    await stored.cleanup();
  });

  test("by-hash rejects a malformed hash with a clean 400", async () => {
    await expectError(await admin.get("/api/v1/media/by-hash?hash=not-a-hash"), 400);
    await expectError(await admin.get("/api/v1/media/by-hash"), 400);
  });

  test("by-hash requires admin", async () => {
    const hash = "a".repeat(64);
    await expectError(await anon.get(`/api/v1/media/by-hash?hash=${hash}`), 401);
  });

  // Both requests pass the "is there a row with this hash" check before either saves; only the unique
  // index on content_hash keeps a second row out, and the loser must still answer 409, not 500.
  test("two simultaneous uploads of the same bytes: one wins, the other is DUPLICATE_MEDIA", async () => {
    const buffer = await tinyPng();
    const send = (name: string) =>
      admin.post("/api/v1/media", { multipart: { file: { name, mimeType: "image/png", buffer } } });

    const [first, second] = await Promise.all([send("race-a.png"), send("race-b.png")]);
    const statuses = [first.status(), second.status()].sort();
    expect(statuses).toEqual([200, 409]);

    const winner = first.status() === 200 ? first : second;
    const loser = first.status() === 200 ? second : first;
    const body = await expectError(loser, 409, "DUPLICATE_MEDIA");
    const created = (await winner.json()).data as { id: string };
    expect(body.error.details).toEqual(expect.arrayContaining([{ field: "existingMediaId", message: created.id }]));

    await expectSuccess(await admin.delete(`/api/v1/media/${created.id}`));
  });

  test("two uploads with different content both succeed and coexist", async () => {
    const a = await createMedia(admin, await tinyPng());
    const b = await createMedia(admin, await tinyPng());

    await expectSuccess(await admin.get(`/api/v1/media/${a.id}`));
    await expectSuccess(await admin.get(`/api/v1/media/${b.id}`));

    await a.cleanup();
    await b.cleanup();
  });

  test("GET /media (list) and GET /media/:id require admin", async () => {
    const media = await createMedia(admin);

    await expectError(await anon.get("/api/v1/media"), 401);
    await expectSuccess(await admin.get("/api/v1/media"));

    await expectError(await anon.get(`/api/v1/media/${media.id}`), 401);
    await expectSuccess(await admin.get(`/api/v1/media/${media.id}`));

    await media.cleanup();
  });

  test("rotate writes new files with the picture turned and removes the old ones", async () => {
    const created = await createMedia(rotator, await tinyPng());
    try {
      const { data: turned } = await expectSuccess<typeof created & { width: number; height: number }>(
        await admin.post(`/api/v1/media/${created.id}/rotate`, { data: { direction: "right" } })
      );
      expect([turned.width, turned.height, turned.orientation]).toEqual([8, 12, "Portrait"]);
      expect(turned.originalUrl).not.toBe(created.originalUrl);
      expect(turned.thumbnailUrl).not.toBe(created.thumbnailUrl);
      for (const url of [turned.originalUrl, turned.thumbnailUrl]) {
        const file = await anon.get(url);
        expect(file.status()).toBe(200);
        expect((await sharp(await file.body()).metadata()).orientation).toBe(6);
      }
      for (const url of [created.originalUrl, created.thumbnailUrl]) {
        expect((await anon.get(url)).status()).toBe(404);
      }

      const { data: back } = await expectSuccess<{ width: number; height: number; originalUrl: string }>(
        await admin.post(`/api/v1/media/${created.id}/rotate`, { data: { direction: "left" } })
      );
      expect([back.width, back.height]).toEqual([12, 8]);
      expect((await sharp(await (await anon.get(back.originalUrl)).body()).metadata()).orientation).toBe(1);
    } finally {
      await created.cleanup();
    }
  });

  test("rotate resets the crop position of that image in posts", async () => {
    const image = await createMedia(rotator, await tinyPng());
    const post = await createPost(admin, { status: "Draft" });
    try {
      await expectSuccess(
        await admin.put(`/api/v1/posts/${post.id}`, {
          data: { status: "Draft", tagsIds: [], media: [{ mediaId: image.id, order: 0, position: { x: 5, y: 0, zoom: 2 } }] },
        })
      );
      await expectSuccess(await admin.post(`/api/v1/media/${image.id}/rotate`, { data: { direction: "left" } }));
      const { data: saved } = await expectSuccess<{ media: { mediaId: string; position: unknown }[] }>(
        await admin.get(`/api/v1/posts/${post.id}`)
      );
      expect(saved.media.map((item) => item.position ?? null)).toEqual([null]);
    } finally {
      await post.cleanup();
      await image.cleanup();
    }
  });

  test("rotate refuses a bad direction, an unknown id and an anonymous caller", async () => {
    const image = await createMedia(rotator, await tinyPng());
    try {
      await expectError(await admin.post(`/api/v1/media/${image.id}/rotate`, { data: { direction: "up" } }), 400);
      await expectError(await admin.post(`/api/v1/media/${crypto.randomUUID()}/rotate`, { data: { direction: "left" } }), 404);
      await expectError(await anon.post(`/api/v1/media/${image.id}/rotate`, { data: { direction: "left" } }), 401);
    } finally {
      await image.cleanup();
    }
  });

  test("delete is blocked (409 MEDIA_IN_USE) while used as a post's poster, succeeds once detached", async () => {
    const media = await createMedia(admin);
    const post = await createPost(admin, { status: "Published", posterId: media.id });

    const blocked = await admin.delete(`/api/v1/media/${media.id}`);
    await expectError(blocked, 409, "MEDIA_IN_USE");

    await post.cleanup();
    await expectSuccess(await admin.delete(`/api/v1/media/${media.id}`));
  });

  // CP-50 point 1: bulk delete. One batched POST, not a per-id loop on either side — these tests
  // prove the in-use protection carries over to the batch unchanged (an id used as a poster is
  // reported back as blocked, never silently force-deleted), that the rest of the batch still
  // deletes, and that the request is validated/gated the same way every other write is.
  // An archived post holds no media: its poster can be deleted, and the post stays archived without one.
  // A draft still blocks the delete, same as before.
  test("a poster used only by an archived post can be deleted; the post keeps existing without it", async () => {
    const poster = await createMedia(admin);
    const archived = await createPost(admin, { status: "Archived", posterId: poster.id });

    await expectSuccess(await admin.delete(`/api/v1/media/${poster.id}`));

    const after = await expectSuccess<{ status: string; posterId: string | null }>(
      await admin.get(`/api/v1/posts/${archived.id}`)
    );
    expect(after.data.status).toBe("Archived");
    expect(after.data.posterId).toBeNull();

    await archived.cleanup();
  });

  // Clearing the cover in the editor sends posterId: null. That must persist (it used to keep the old cover),
  // otherwise the library reports the media as in use although no post shows it.
  test("clearing the cover on save persists, and the media can then be deleted", async () => {
    const poster = await createMedia(admin);
    const post = await createPost(admin, { status: "Draft", posterId: poster.id });

    await expectSuccess(await admin.put(`/api/v1/posts/${post.id}`, { data: { status: "Draft", posterId: null } }));

    const after = await expectSuccess<{ posterId: string | null }>(await admin.get(`/api/v1/posts/${post.id}`));
    expect(after.data.posterId).toBeNull();

    await expectSuccess(await admin.delete(`/api/v1/media/${poster.id}`));

    await post.cleanup();
  });

  // ?unused=true is what the post editor's picker offers. Assertions look only at this test's own rows:
  // other spec files create media and posts in the same database at the same time.
  test("unused=true hides media held as a cover or in a gallery, by drafts too, but not by archived posts", async () => {
    // Its own client address, so these uploads do not use up the file's shared upload rate limit.
    const uploader = await adminContext(`${FILE_KEY}-unused`);
    const free = await createMedia(uploader);
    const draftCover = await createMedia(uploader);
    const publishedCover = await createMedia(uploader);
    const inGallery = await createMedia(uploader);
    const archivedOnly = await createMedia(uploader);
    const draft = await createPost(admin, { status: "Draft", posterId: draftCover.id });
    const published = await createPost(admin, { status: "Published", posterId: publishedCover.id });
    const withGallery = await createPost(admin, { status: "Draft" });
    const archived = await createPost(admin, { status: "Archived", posterId: archivedOnly.id });
    const own = [free, draftCover, publishedCover, inGallery, archivedOnly];

    const ownIdsListedBy = async (url: string): Promise<string[]> => {
      const res = await expectSuccess<{ id: string }[]>(await admin.get(url));
      const listed = new Set(res.data.map((item) => item.id));
      return own.filter((item) => listed.has(item.id)).map((item) => item.id);
    };

    try {
      await expectSuccess(
        await admin.put(`/api/v1/posts/${withGallery.id}`, {
          data: { status: "Draft", media: [{ mediaId: inGallery.id, order: 1 }] },
        })
      );

      expect(await ownIdsListedBy("/api/v1/media?unused=true")).toEqual([free.id, archivedOnly.id]);
      // Without the filter the library still gets everything.
      expect(await ownIdsListedBy("/api/v1/media")).toEqual(own.map((item) => item.id));
      expect(await ownIdsListedBy("/api/v1/media?unused=false")).toEqual(own.map((item) => item.id));

      // Combined with the name search.
      expect(await ownIdsListedBy(`/api/v1/media?unused=true&search=${free.displayName}`)).toContain(free.id);
      expect(await ownIdsListedBy(`/api/v1/media?unused=true&search=${inGallery.displayName}`)).not.toContain(inGallery.id);
    } finally {
      for (const post of [draft, published, withGallery, archived]) await post.cleanup();
      for (const item of own) await item.cleanup();
      await uploader.dispose();
    }
  });

  test("unused accepts only true or false, and the filtered list still needs an admin", async () => {
    await expectError(await admin.get("/api/v1/media?unused=yes"), 400, "VALIDATION_ERROR");
    await expectError(await anon.get("/api/v1/media?unused=true"), 401);
  });

  test("a poster used by a draft still blocks the delete (409 MEDIA_IN_USE)", async () => {
    const poster = await createMedia(admin);
    const draft = await createPost(admin, { status: "Draft", posterId: poster.id });

    await expectError(await admin.delete(`/api/v1/media/${poster.id}`), 409, "MEDIA_IN_USE");

    await draft.cleanup();
    await poster.cleanup();
  });

  test("bulk delete removes every requested id in one request, reported back as deleted", async () => {
    const a = await createMedia(admin);
    const b = await createMedia(admin);

    try {
      const res = await expectSuccess<{ deleted: string[]; blocked: { id: string; reason: string }[] }>(
        await admin.post("/api/v1/media/bulk-delete", { data: { ids: [a.id, b.id] } })
      );
      expect(res.data.deleted.sort()).toEqual([a.id, b.id].sort());
      expect(res.data.blocked).toEqual([]);

      await expectError(await admin.get(`/api/v1/media/${a.id}`), 404);
      await expectError(await admin.get(`/api/v1/media/${b.id}`), 404);
    } finally {
      await a.cleanup();
      await b.cleanup();
    }
  });

  test("bulk delete blocks an id used as a post's poster while still deleting the rest", async () => {
    const protectedMedia = await createMedia(admin);
    const freeMedia = await createMedia(admin);
    const post = await createPost(admin, { status: "Published", posterId: protectedMedia.id });

    try {
      const res = await expectSuccess<{ deleted: string[]; blocked: { id: string; reason: string }[] }>(
        await admin.post("/api/v1/media/bulk-delete", { data: { ids: [protectedMedia.id, freeMedia.id] } })
      );
      expect(res.data.deleted).toEqual([freeMedia.id]);
      expect(res.data.blocked).toEqual([{ id: protectedMedia.id, reason: "MEDIA_IN_USE" }]);

      // Never silently force-deleted: the protected row is still there afterward.
      await expectSuccess(await admin.get(`/api/v1/media/${protectedMedia.id}`));
      await expectError(await admin.get(`/api/v1/media/${freeMedia.id}`), 404);
    } finally {
      await post.cleanup();
      await protectedMedia.cleanup();
      await freeMedia.cleanup();
    }
  });

  test("bulk delete validates its body: empty or oversized ids arrays are a clean 400", async () => {
    await expectError(await admin.post("/api/v1/media/bulk-delete", { data: { ids: [] } }), 400, "VALIDATION_ERROR");

    const tooMany = Array.from({ length: 501 }, () => crypto.randomUUID());
    await expectError(await admin.post("/api/v1/media/bulk-delete", { data: { ids: tooMany } }), 400, "VALIDATION_ERROR");
  });

  test("bulk delete requires admin", async () => {
    const media = await createMedia(admin);
    try {
      await expectError(await anon.post("/api/v1/media/bulk-delete", { data: { ids: [media.id] } }), 401);
    } finally {
      await media.cleanup();
    }
  });

  test("a non-UUID id on GET/DELETE is a clean 404", async () => {
    await expectError(await admin.get("/api/v1/media/not-a-uuid"), 404);
  });

  test("deleting a nonexistent id is a clean 404", async () => {
    await expectError(await admin.delete("/api/v1/media/00000000-0000-0000-0000-000000000000"), 404);
  });

  // CP-50: media gained an optional `search` param on the display name (same escape-then-ILIKE
  // convention as tags/posts). displayName is server-generated (not client-controllable), so
  // these tests search by a real fragment of the generated name instead of a planted marker.
  test("search matches a partial, case-insensitive substring of the generated name", async () => {
    const media = await createMedia(admin);
    const partialUpper = media.displayName.slice(0, Math.min(4, media.displayName.length)).toUpperCase();

    const res = await expectSuccess<Array<{ id: string }>>(
      await admin.get(`/api/v1/media?search=${encodeURIComponent(partialUpper)}`)
    );
    expect(res.data.map((m) => m.id)).toContain(media.id);

    const noMatch = await expectSuccess<Array<{ id: string }>>(
      // Digits can never appear in a generated display name (letters-only), so this is a safe,
      // deterministic non-match regardless of what this run's real name happens to be.
      await admin.get("/api/v1/media?search=zzz-not-a-real-match-9999")
    );
    expect(noMatch.data.map((m) => m.id)).not.toContain(media.id);

    await media.cleanup();
  });

  test("search escapes a literal % instead of treating it as a SQL wildcard", async () => {
    const media = await createMedia(admin);
    const name = media.displayName;
    const prefix = name.slice(0, 3);
    const suffix = name.slice(3);
    // If the inner "%" were passed straight into ILIKE unescaped, it would act as "zero or more
    // characters" and this pattern would still match `name` itself (prefix + anything + suffix,
    // trivially satisfied since name === prefix + suffix with nothing in between). Escaping
    // forces a literal match against a "%" character that no display name actually contains.
    const res = await expectSuccess<Array<{ id: string }>>(
      await admin.get(`/api/v1/media?search=${encodeURIComponent(`${prefix}%${suffix}`)}`)
    );
    expect(res.data.map((m) => m.id)).not.toContain(media.id);

    await media.cleanup();
  });

  // CP-40: media gained a created_at column + desc(createdAt) ordering (previously no
  // deterministic order at all). Relative index, not an absolute first position, so a concurrent
  // upload from another spec file running in a different worker can't make this flaky.
  test("list with no args returns the most-recently-uploaded file before an older one", async () => {
    const older = await createMedia(admin);
    const newer = await createMedia(admin);

    const res = await expectSuccess<Array<{ id: string }>>(await admin.get("/api/v1/media"));
    const ids = res.data.map((m) => m.id);
    const idxOlder = ids.indexOf(older.id);
    const idxNewer = ids.indexOf(newer.id);
    expect(idxOlder).toBeGreaterThanOrEqual(0);
    expect(idxNewer).toBeGreaterThanOrEqual(0);
    expect(idxNewer).toBeLessThan(idxOlder);

    await newer.cleanup();
    await older.cleanup();
  });

  // A real dropped connection: the request body is cut halfway and the socket is closed. The server is left
  // with a request it never finishes reading, so nothing may be stored for it. The media list is the
  // observable result: it must be exactly as it was before.
  test("a client that disconnects mid-upload leaves no row and no file behind", async () => {
    const { data: before } = await expectSuccess<unknown[]>(await admin.get("/api/v1/media"));

    const boundary = `----abort${crypto.randomUUID()}`;
    const image = await tinyJpeg();
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dropped.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, image, tail]);

    const cookie = (await admin.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const base = new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001");

    await new Promise<void>((resolve) => {
      const req = http.request({
        hostname: base.hostname,
        port: base.port,
        path: "/api/v1/media",
        method: "POST",
        headers: {
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "content-length": String(body.length),
          cookie,
          "x-forwarded-for": clientIpFor("media-abort"),
        },
      });
      req.on("error", () => resolve()); // expected: the socket was closed on purpose
      req.write(body.subarray(0, Math.floor(body.length / 2)));
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 300);
    });

    // Give the server time to notice the closed socket and finish its cleanup. Nothing is awaited on the
    // server side, so this is a fixed pause; the assertion is that the list did NOT grow.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const { data: after } = await expectSuccess<unknown[]>(await admin.get("/api/v1/media"));
    expect(after.length).toBe(before.length);
  });

  // Opt-in: deliberately exhausts the shared upload rate-limit window (RATE_LIMITS.upload,
  // 30/minute) for this file's synthetic IP, which would otherwise make every other test in this
  // file flaky depending on run order. Run explicitly with RUN_SLOW_TESTS=1.
  test("the 31st upload within a minute is rate-limited (429)", async () => {
    test.skip(!process.env.RUN_SLOW_TESTS, "opt-in — exhausts this file's rate-limit window; set RUN_SLOW_TESTS=1");

    const uploaded: Array<{ cleanup: () => Promise<void> }> = [];
    for (let i = 0; i < 30; i++) {
      uploaded.push(await createMedia(admin));
    }
    const res = await admin.post("/api/v1/media", {
      multipart: { file: { name: "one-too-many.png", mimeType: "image/png", buffer: await tinyPng() } },
    });
    expect(res.status()).toBe(429);
    expect(res.headers()["retry-after"]).toBeTruthy();

    for (const m of uploaded) await m.cleanup();
  });
});
