import { mediaController } from "@/modules/core/container";
import { withAdminAuth } from "@/utils/withAdminAuth";

// Takes the preview and thumbnail already made in the browser. v1 (/api/v1/media) still takes the original.
export const POST = withAdminAuth((request: Request) =>
  mediaController.savePreparedMedia(request)
);
