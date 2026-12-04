import { z } from "zod";
import { sendSuccess, withErrorHandling } from "@/utils/apiResponse";
import { IMediaService } from "@/interfaces/services";
import { NotFoundError } from "@/common/errors/notFound";
import { validateRequest, parseJsonBody } from "@/utils/validateRequest";
import { mediaSchema, bulkIdsSchema, rotateMediaSchema, preparedUploadSchema } from "@/common/validation/schemas";
import { getUserId } from "@/utils/auth";
import { ValidationError } from "@/common/errors/validation";
import { UnauthorizedError } from "@/common/errors/unauthorized";
import { ConflictError } from "@/common/errors/conflict";
import { MAX_PREPARED_BODY_BYTES, MAX_UPLOAD_BODY_BYTES } from "@/utils/uploadLimits";
import { abortedUploadError, isClientDisconnect } from "@/utils/uploadAbort";
import { getPaginationParams, getSearchParam } from "@/utils/paginationUtils";

async function readUploadForm(request: Request, maxBytes: number): Promise<FormData> {
  // Checked from the header before the body is read: a body over the proxy cap arrives cut, and parsing it
  // would fail with a generic 500 instead of this answer.
  const declaredBytes = Number(request.headers.get("content-length") ?? 0);
  if (declaredBytes > maxBytes) {
    throw new ConflictError("File is too large.", "FILE_TOO_LARGE");
  }
  try {
    return await request.formData();
  } catch (error) {
    // The body is cut short when the client leaves mid-upload; nothing has been stored yet, so only log it.
    if (request.signal.aborted || isClientDisconnect(error)) {
      throw abortedUploadError("reading-body", { contentLength: declaredBytes });
    }
    throw error;
  }
}

export class MediaController {
  constructor(private mediaService: IMediaService) {}

  getMedia = withErrorHandling(async (request: Request) => {
    const { page, limit } = getPaginationParams(request);
    const search = getSearchParam(request);
    const { unused } = await validateRequest(
      z.object({ unused: z.enum(["true", "false"]).optional() }),
      { unused: new URL(request.url).searchParams.get("unused") ?? undefined }
    );
    const result = await this.mediaService.getAllMedia({ page, limit, search, unused: unused === "true" });
    return sendSuccess(result.data, result.meta);
  });

  getMediaById = withErrorHandling(async (request: Request, id: string) => {
    const media = await this.mediaService.getMediaById(id);
    if (!media) {
      throw new NotFoundError("Media not found");
    }
    return sendSuccess(media);
  });

  // Answers with only the id and name of the matching row, never the full media record.
  findByContentHash = withErrorHandling(async (request: Request) => {
    const url = new URL(request.url);
    const { hash } = await validateRequest(
      z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/, "error_invalid_hash") }),
      { hash: url.searchParams.get("hash") ?? "" }
    );
    const match = await this.mediaService.findByContentHash(hash);
    return sendSuccess(match ? { id: match.id, displayName: match.displayName } : null);
  });

  saveMedia = withErrorHandling(async (request: Request, id?: string) => {
    // Check if it's FormData (multipart/form-data)
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await readUploadForm(request, MAX_UPLOAD_BODY_BYTES);
      const file = formData.get("file") as File | null;

      const userId = await getUserId();
      if (!userId) {
        throw new UnauthorizedError("Unauthorized");
      }
      if (!file) {
        throw new ValidationError("No file provided", [{ field: "file", message: "file is required" }]);
      }

      const savedMedia = await this.mediaService.uploadMedia(file, userId, request.signal);
      return sendSuccess(savedMedia);
    } else {
      // Fallback for legacy JSON saving (e.g. updating positions)
      const rawBody = (await parseJsonBody(request)) as Record<string, unknown>;
      if (id) {
        rawBody.id = id;
      }
      const body = await validateRequest(mediaSchema.extend({ id: z.string().uuid().optional() }), rawBody);
      const userId = await getUserId();
      const media = await this.mediaService.saveMedia({ ...body, userId });
      return sendSuccess(media);
    }
  });

  // v2: the browser sends the preview and the thumbnail it has made, and the hash of the original photo.
  savePreparedMedia = withErrorHandling(async (request: Request) => {
    if (!(request.headers.get("content-type") || "").includes("multipart/form-data")) {
      throw new ValidationError("Expected a multipart/form-data body", [{ field: "body", message: "multipart required" }]);
    }
    const formData = await readUploadForm(request, MAX_PREPARED_BODY_BYTES);
    const upload = await validateRequest(preparedUploadSchema, {
      preview: formData.get("preview"),
      thumbnail: formData.get("thumbnail"),
      contentHash: formData.get("contentHash") ?? undefined,
      fileName: formData.get("fileName"),
    });

    const userId = await getUserId();
    if (!userId) {
      throw new UnauthorizedError("Unauthorized");
    }
    const savedMedia = await this.mediaService.uploadPreparedMedia(upload, userId, request.signal);
    return sendSuccess(savedMedia);
  });

  deleteMedia = withErrorHandling(async (request: Request, id: string) => {
    const success = await this.mediaService.deleteMedia(id);
    if (!success) {
      throw new NotFoundError("Media not found");
    }
    return sendSuccess({ success: true });
  });

  rotateMedia = withErrorHandling(async (request: Request, id: string) => {
    const { direction } = await validateRequest(rotateMediaSchema, await parseJsonBody(request));
    return sendSuccess(await this.mediaService.rotateMedia(id, direction));
  });

  bulkDeleteMedia = withErrorHandling(async (request: Request) => {
    const rawBody = (await parseJsonBody(request)) as Record<string, unknown>;
    const { ids } = await validateRequest(bulkIdsSchema, rawBody);

    const result = await this.mediaService.bulkDeleteMedia(ids);
    return sendSuccess(result);
  });
}

