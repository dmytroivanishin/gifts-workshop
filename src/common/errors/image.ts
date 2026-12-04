import { BaseError } from "./base";

// Why a picture was refused. The admin page raises the same codes for what it finds before sending, so the
// user sees one set of messages wherever the problem was noticed.
export type ImageErrorCode =
  | "UNSUPPORTED_IMAGE_FORMAT"
  | "IMAGE_UNREADABLE"
  | "IMAGE_TOO_MANY_PIXELS"
  | "IMAGE_PROCESSING_FAILED";

export class ImageError extends BaseError {
  readonly statusCode = 400;

  constructor(
    readonly errorCode: ImageErrorCode,
    message: string,
    private readonly details: Array<{ field?: string; message: string }> = []
  ) {
    super(message);
  }

  serialize(): { code: string; message: string; details: Array<{ field?: string; message: string }> } {
    return { code: this.errorCode, message: this.message, details: this.details };
  }
}
