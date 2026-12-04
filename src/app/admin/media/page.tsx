"use client";

import { cn } from "@/utils/cn";
import { useRef, useState } from "react";
import { MAX_UPLOAD_FILE_BYTES } from "@/utils/uploadLimits";
import { prepareImage, type PreparedImage } from "@/utils/prepareImage";
import { ImageError } from "@/common/errors/image";
import { Upload, Trash2, Loader2, AlertTriangle, Copy, X, ZoomIn, RotateCcw, RotateCw } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { useTranslation } from "@/i18n";
import ConfirmModal from "@/components/shared/ConfirmModal";
import { useUploadLeaveGuard } from "@/hooks/useUploadLeaveGuard";
import SearchInput from "@/components/shared/SearchInput";
import { SelectionMark } from "@/components/shared/SelectionMark";
import { FullscreenGallery } from "@/components/shared/FullscreenGallery";
import { useMediaClipboard } from "@/hooks/useMediaClipboard";
import { useDispatch } from "react-redux";
import { addNotification } from "@/store/slices/notificationSlice";
import {
  useGetMediaQuery,
  useUploadMediaMutation,
  useRotateMediaMutation,
  useBulkDeleteMediaMutation,
  useLazyGetMediaByHashQuery,
} from "@/store/api";
import { ApiMutationError } from "@/types";
import { handleImageLoadError } from "@/utils/mediaPlaceholder";
import { BLOCK_HEADER_CLASS, SELECTION_COUNT_CLASS } from "@/utils/designTokens";
import { BUTTON_M_SIZE } from "@/utils/designTokens";

// A single upload's outcome once it didn't simply succeed: either the server found this file's
// content already stored under a different name (CP-50 point 4 — a hard 409 block, not just a
// warning) or the upload genuinely failed for some other reason (bad type, too large, network).
// Rendered as one unified list so clicking a duplicate's name can jump straight to it via search.
interface UploadIssue {
  fileName: string;
  kind: "duplicate" | "failed";
  existingMediaName?: string;
  // Translation key of why it failed; the same codes whether the browser or the server refused.
  reasonKey?: string;
}

interface MediaItem {
  id: string;
  url: string;
  originalUrl: string;
  name: string;
  size: string;
}

// POST /media takes one file per request now, so there's nothing left for the server to cap —
// this guards the UI's own sequential batch instead: RATE_LIMITS.upload (src/utils/rateLimit.ts)
// allows 30 requests/minute, so a larger selection would just start failing with 429s partway
// through the loop.
const MAX_FILES_PER_UPLOAD = Number(process.env.NEXT_PUBLIC_MAX_FILES_PER_UPLOAD) || 30;

// One file's request is abandoned after this long, so a stalled mobile connection cannot freeze the whole batch.
const UPLOAD_TIMEOUT_MS = 30_000;

// Types the picker reports for what is accepted. An empty type is let through: the first bytes decide.
const ACCEPTED_TYPES: readonly string[] = ["", "image/jpeg", "image/jpg", "image/png"];

// sha256 of the original photo: the identity used to recognise a repeat upload.
// Returns null when crypto.subtle is unavailable (plain-http LAN): the server then hashes the prepared preview.
async function sha256Hex(file: File): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

// A media card's three buttons, M height: on a phone they share the row equally; from sm up each is a square.
const CARD_BUTTON_SIZE = "min-w-0 flex-1 px-0 sm:w-8 sm:flex-none";

export default function AdminMedia() {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const [dragActive, setDragActive] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  // Leaving mid-batch: an in-app link asks with our own dialog, and a confirmed leave stops the remaining
  // files. Closing or reloading the tab still gets the browser's prompt (see useUploadLeaveGuard).
  const cancelUploadRef = useRef(false);
  const leaveGuard = useUploadLeaveGuard(isUploading, () => {
    cancelUploadRef.current = true;
  });
  const [uploadStats, setUploadStats] = useState({ total: 0, current: 0 });
  const [uploadIssues, setUploadIssues] = useState<UploadIssue[]>([]);
  const [search, setSearch] = useState("");
  const [rawSelectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  // Set while the confirmation is about one card's trash button.
  const [cardDeleteId, setCardDeleteId] = useState<string | null>(null);
  // Index (in the list as currently shown) of the image open in the full-size viewer.
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const clipboard = useMediaClipboard();

  const { data: mediaData, isLoading } = useGetMediaQuery(search ? { search } : undefined);
  const [uploadMedia] = useUploadMediaMutation();
  const [getMediaByHash] = useLazyGetMediaByHashQuery();
  const [rotateMedia] = useRotateMediaMutation();
  // Cards with a turn in progress: their buttons wait, so a double tap cannot turn a picture twice.
  const [rotatingIds, setRotatingIds] = useState<Set<string>>(new Set());
  const [bulkDeleteMedia, { isLoading: isBulkDeleting }] = useBulkDeleteMediaMutation();
  const handleSearchChange = (value: string) => {
    setSearch(value);
    setSelectedIds(new Set());
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Copies the selection into the shared buffer and drops the selection: the buffer is the
  // single place the choice lives afterwards (visible as the chip in the toolbar), so nothing
  // stays half-selected after the action.
  const handleCopySelected = () => {
    const stored = clipboard.copy(Array.from(selectedIds));
    setSelectedIds(new Set());
    if (stored.length > 0) {
      dispatch(addNotification({ type: 'success', messageKey: 'media_copied' }));
    }
  };

  const handleRotate = async (id: string, direction: "left" | "right") => {
    setRotatingIds((previous) => new Set(previous).add(id));
    try {
      await rotateMedia({ id, direction }).unwrap();
    } catch (error: unknown) {
      // The notification middleware already toasts the rejection.
      console.error("Failed to rotate media", error);
    } finally {
      setRotatingIds((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  };

  // One delete path for a card's trash button and for the toolbar's selection.
  const handleConfirmDelete = async () => {
    const isFromCard = cardDeleteId !== null;
    const ids = isFromCard ? [cardDeleteId] : Array.from(selectedIds);
    const closeDialog = (): void => {
      setIsBulkDeleteOpen(false);
      setCardDeleteId(null);
    };
    try {
      const result = await bulkDeleteMedia(ids).unwrap();
      const { deleted, blocked } = result.data;
      closeDialog();
      // Deleting one card leaves the selection of the others as it was.
      if (!isFromCard) setSelectedIds(new Set());
      // Deleted media can no longer be pasted anywhere: drop it from the buffer too.
      clipboard.remove(deleted);

      if (ids.length === 1 && blocked.length === 1) {
        // Say it about that one image.
        dispatch(addNotification({ type: 'error', messageKey: 'MEDIA_IN_USE' }));
      } else if (blocked.length > 0) {
        dispatch(addNotification({
          type: deleted.length > 0 ? 'warning' : 'error',
          messageKey: 'media_bulk_partial',
          details: `Deleted ${deleted.length} of ${ids.length}; ${blocked.length} skipped because they're used in a post.`,
        }));
      } else {
        dispatch(addNotification({ type: 'success', messageKey: isFromCard ? 'media_deleted' : 'media_bulk_deleted' }));
      }
    } catch (error: unknown) {
      // No dispatch(addNotification(...)) here: notificationMiddleware.ts already toasts every
      // rejected RTK Query mutation app-wide.
      closeDialog();
      console.error("Failed to delete media", error);
    }
  };

  const media: MediaItem[] = (mediaData?.data || []).map((mediaRow) => ({
    id: mediaRow.id,
    url: mediaRow.thumbnailUrl || mediaRow.originalUrl,
    originalUrl: mediaRow.originalUrl || mediaRow.thumbnailUrl,
    name: mediaRow.displayName,
    size: `${mediaRow.width}x${mediaRow.height}`
  }));

  // The selection only ever covers what is on screen: ids of cards that are gone (deleted, or
  // filtered out) are ignored, so a bulk action can never touch a card the user cannot see.
  // A new search also drops the raw selection (handleSearchChange), so hidden picks do not
  // come back when the search is cleared.
  const visibleIds = new Set(media.map((mediaItem) => mediaItem.id));
  const selectedIds = new Set(Array.from(rawSelectedIds).filter((id) => visibleIds.has(id)));

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;

    if (files.length > MAX_FILES_PER_UPLOAD) {
      dispatch(addNotification({
        type: 'error',
        messageKey: 'TOO_MANY_FILES',
        details: `You can upload at most ${MAX_FILES_PER_UPLOAD} files at once. Please select fewer files.`
      }));
      return;
    }

    // Checked here, before anything is sent: an unsupported type is named right away. An empty type is let
    // through (some Android pickers do not report one for HEIC); the server decodes the bytes either way.
    const allFiles = Array.from(files);
    const isSupportedType = (file: File) => ACCEPTED_TYPES.includes(file.type);
    const unsupported = allFiles.filter((file) => !isSupportedType(file));
    const supported = allFiles.filter(isSupportedType);
    const oversized = supported.filter((file) => file.size > MAX_UPLOAD_FILE_BYTES);
    const acceptedFiles = supported.filter((file) => file.size <= MAX_UPLOAD_FILE_BYTES);
    setUploadIssues([
      ...unsupported.map((file) => ({ fileName: file.name, kind: 'failed' as const, reasonKey: 'UNSUPPORTED_IMAGE_FORMAT' })),
      ...oversized.map((file) => ({ fileName: file.name, kind: 'failed' as const, reasonKey: 'FILE_TOO_LARGE' })),
    ]);
    if (unsupported.length > 0) {
      dispatch(addNotification({ type: 'error', messageKey: 'UNSUPPORTED_IMAGE_FORMAT', subject: unsupported.map((file) => file.name).join(', ') }));
    }
    if (oversized.length > 0) {
      dispatch(addNotification({ type: 'error', messageKey: 'FILE_TOO_LARGE', subject: oversized.map((file) => file.name).join(', ') }));
    }
    if (acceptedFiles.length === 0) return;

    cancelUploadRef.current = false;
    setIsUploading(true);
    setUploadStats({ total: acceptedFiles.length, current: 0 });

    try {
      let anySucceeded = false;

      // Upload sequentially to show accurate progress bar
      for (let index = 0; index < acceptedFiles.length; index++) {
        if (cancelUploadRef.current) break;
        setUploadStats({ total: acceptedFiles.length, current: index + 1 });
        const file = acceptedFiles[index];

        // Ask the server first: an identical file is reported as a duplicate without re-uploading it.
        // If the check itself fails, fall through to the upload — the server still blocks duplicates.
        const hash = await sha256Hex(file);
        if (hash) {
          try {
            const existing = (await getMediaByHash(hash, false).unwrap()).data;
            if (existing) {
              setUploadIssues(prev => [...prev, { fileName: file.name, kind: 'duplicate', existingMediaName: existing.displayName }]);
              continue;
            }
          } catch {
            // Check unavailable: upload anyway, the server enforces the same rule.
          }
        }

        let prepared: PreparedImage;
        try {
          prepared = await prepareImage(file);
        } catch (error: unknown) {
          const reasonKey = error instanceof ImageError ? error.errorCode : 'IMAGE_PROCESSING_FAILED';
          // A refused picture is expected, not a fault of the page.
          console.warn("Failed to prepare the image", file.name, error instanceof ImageError ? error.serialize() : error);
          setUploadIssues(prev => [...prev, { fileName: file.name, kind: 'failed', reasonKey }]);
          dispatch(addNotification({ type: 'error', messageKey: reasonKey, subject: file.name }));
          continue;
        }
        // Leaving may have been confirmed while the picture was being prepared.
        if (cancelUploadRef.current) break;

        const formData = new FormData();
        formData.append("preview", prepared.preview, "preview.jpg");
        formData.append("thumbnail", prepared.thumbnail, "thumb.jpg");
        formData.append("fileName", file.name.slice(-255));
        if (hash) formData.append("contentHash", hash);
        const request = uploadMedia(formData);
        const timer = setTimeout(() => request.abort(), UPLOAD_TIMEOUT_MS);

        try {
          await request.unwrap();
          anySucceeded = true;
        } catch (error: unknown) {
          // The middleware does not toast uploadMedia (see CALLER_TOASTS_ERRORS), so this block owns the
          // toast for each failed file: it names the file and says whether the connection or the server failed.
          const rejection = error as ApiMutationError & { status?: unknown };
          const errorData = rejection?.data;
          const errorCode = errorData?.error?.code;

          if (errorCode === 'DUPLICATE_MEDIA') {
            const existingMediaName = errorData?.error?.details?.find(
              (detail) => detail.field === 'existingMediaName'
            )?.message;
            setUploadIssues(prev => [...prev, { fileName: acceptedFiles[index].name, kind: 'duplicate', existingMediaName }]);
            dispatch(addNotification({ type: 'error', messageKey: 'DUPLICATE_MEDIA', subject: file.name }));
          } else {
            // RTK Query reports a request that never got an HTTP answer with a string status (FETCH_ERROR,
            // TIMEOUT_ERROR, ...); an HTTP answer carries its numeric status.
            const connectionLost = typeof rejection?.status === 'string';
            const serverMessageKey = errorCode && t(errorCode) !== errorCode ? errorCode : 'upload_server_error';
            const reasonKey = connectionLost ? 'upload_connection_lost' : serverMessageKey;
            setUploadIssues(prev => [...prev, { fileName: file.name, kind: 'failed', reasonKey }]);
            dispatch(addNotification({
              type: 'error',
              messageKey: reasonKey,
              subject: file.name,
            }));
          }
        } finally {
          clearTimeout(timer);
        }
      }

      if (anySucceeded) {
        dispatch(addNotification({ type: 'success', messageKey: 'media_uploaded' }));
      }
    } catch (error) {
      console.error("Upload error", error);
      dispatch(addNotification({ type: 'error', messageKey: 'UNKNOWN_ERROR', details: 'Network error' }));
    } finally {
      setIsUploading(false);
      setUploadStats({ total: 0, current: 0 });
    }
  };

  const handleDrag = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "dragenter" || event.type === "dragover") {
      setDragActive(true);
    } else if (event.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    if (event.dataTransfer.files) {
      handleFiles(event.dataTransfer.files);
    }
  };


  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-[22px] lg:text-2xl font-bold tracking-tight text-foreground">{t("media_library")}</h1>
        <p className="text-xs text-muted-foreground">{t("media_subtitle")}</p>
      </div>

      {/* Drag & Drop Upload Zone */}
      <div
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
        className={`border-2 border-dashed rounded-2xl p-5 sm:p-10 flex flex-col items-center justify-center gap-2 sm:gap-3 transition-colors ${dragActive
          ? "border-primary bg-primary/5"
          : "border-border hover:border-muted-foreground/60 bg-card"
          }`}
      >
        <div className="p-2 sm:p-3 rounded-full bg-secondary text-muted-foreground">
          <Upload size={20} className="sm:w-6 sm:h-6" />
        </div>
        <div className="text-center space-y-1">
          <p className="text-sm font-semibold text-muted-foreground">{t("drag_drop_files")}</p>
          <p className="text-xs text-muted-foreground">{t("media_limits_v2")} {process.env.NEXT_PUBLIC_MAX_FILE_SIZE_MB || "10"}MB</p>
        </div>

        {isUploading ? (
          <div className="w-full max-w-md space-y-2 mt-4">
            <div className="flex justify-between text-sm text-muted-foreground">
              <span>{t("uploading")}...</span>
              <span>{uploadStats.current} / {uploadStats.total}</span>
            </div>
            <div className="h-2 w-full bg-secondary rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${(uploadStats.current / uploadStats.total) * 100}%` }}
              />
            </div>
          </div>
        ) : (
          <label className={cn(BUTTON_M_SIZE, "inline-flex items-center bg-secondary border border-border rounded-lg font-medium text-subtle-foreground hover:text-foreground hover:bg-secondary/70 transition-colors cursor-pointer mt-2")}>
            {t("select_files")}
            <input type="file" multiple className="hidden" accept="image/jpeg,image/png" onChange={(event) => {
              if (event.target.files) {
                handleFiles(event.target.files);
              }
            }} />
          </label>
        )}

      </div>

      {/* Upload issues: a unified popup-style panel for this batch's problems — a duplicate
          (CP-50 point 4) is a normal-colored, clickable label naming the existing match (click
          jumps the search box to it); a genuine failure stays red and non-clickable, as before.
          Rendered outside the dropzone's dashed border (not nested inside it) so it reads as its
          own transient notice rather than part of the drop target, and animates in/out instead of
          abruptly appearing. */}
      <AnimatePresence>
        {uploadIssues.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -8, height: 0 }}
            animate={{ opacity: 1, y: 0, height: "auto" }}
            exit={{ opacity: 0, y: -8, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="rounded-xl border border-border bg-card p-4 space-y-2">
              <p className={`${BLOCK_HEADER_CLASS} flex items-center gap-1.5`}>
                <AlertTriangle size={14} className="text-muted-foreground" />
                {t("upload_issues")}
              </p>
              <ul className="space-y-1 text-xs">
                {uploadIssues.map((issue, index) => (
                  <li key={index}>
                    {issue.kind === "duplicate" ? (
                      <button
                        type="button"
                        onClick={() => handleSearchChange(issue.existingMediaName || issue.fileName)}
                        className="text-left truncate text-muted-foreground hover:text-primary underline decoration-dotted cursor-pointer"
                      >
                        <span className="truncate">{issue.fileName}</span>
                        {issue.existingMediaName && (
                          <span className="text-muted-foreground"> — {t("duplicate_of")} &ldquo;{issue.existingMediaName}&rdquo;</span>
                        )}
                      </button>
                    ) : (
                      <span className="block break-words text-destructive">
                        {issue.fileName}
                        {issue.reasonKey && <> — {t(issue.reasonKey)}</>}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Toolbar: search on the left, bulk-selection controls on the right — one persistent
          panel (not a separate block that mounts/unmounts) so selecting or clearing cards never
          shifts the grid below. */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-border bg-muted/50 p-3">
        <SearchInput
          value={search}
          onChange={handleSearchChange}
          placeholder={t("placeholder_search_media")}
          className="sm:flex-1 md:flex-none md:max-w-sm"
        />

        <div className="flex flex-wrap items-center gap-3 min-w-0 md:flex-1">
        {clipboard.ids.length > 0 && (
          <div
            data-test-id="clipboard-chip"
            className="flex items-center gap-1 rounded-lg border border-border bg-card pl-3 pr-1 py-1 text-xs font-medium text-subtle-foreground"
          >
            <Copy size={12} />
            <span data-test-id="clipboard-count">
              {t("media_clipboard_label")}: {clipboard.ids.length}
            </span>
            <button
              type="button"
              data-test-id="clipboard-clear"
              title={t("media_clipboard_clear")}
              aria-label={t("media_clipboard_clear")}
              onClick={clipboard.clear}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <X size={12} />
            </button>
          </div>
        )}
        {selectedIds.size > 0 && (
          <div data-test-id="bulk-action-bar" className="flex w-full items-center justify-between gap-3">
            <span className={SELECTION_COUNT_CLASS}>
              {t("items_selected")} {selectedIds.size}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className={cn(BUTTON_M_SIZE, "rounded-lg border border-border bg-card text-subtle-foreground hover:text-foreground hover:bg-muted font-medium transition-colors cursor-pointer")}
              >
                {t("cancel") || "Cancel"}
              </button>
              <button
                type="button"
                data-test-id="bulk-copy-button"
                title={t("media_copy")}
                aria-label={t("media_copy")}
                onClick={handleCopySelected}
                className="p-2 rounded-lg border border-border bg-card text-subtle-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
              >
                <Copy size={14} />
              </button>
              <button
                type="button"
                data-test-id="bulk-delete-button"
                title={t("delete_selected")}
                onClick={() => setIsBulkDeleteOpen(true)}
                className="p-2 rounded-lg border border-destructive/20 hover:border-destructive bg-destructive/5 hover:bg-destructive text-destructive hover:text-white transition-all cursor-pointer"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Media Grid */}
      {isLoading ? (
        <div className="flex justify-center items-center p-8 text-sm text-muted-foreground">
          <Loader2 className="animate-spin mr-2" size={16} /> {t("loading_media")}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-6">
          {media.map((item, index) => {
            const isSelected = selectedIds.has(item.id);
            return (
            <div
              key={item.id}
              data-test-id={`media-card-${item.id}`}
              className={`group relative bg-card rounded-xl border overflow-hidden flex flex-col justify-between transition-all ${
                isSelected ? "border-primary ring-2 ring-primary/20" : "border-border"
              }`}
            >
              <div className="aspect-square relative w-full bg-muted overflow-hidden flex items-center justify-center">
                {/* A <label>+checkbox, not a <button> — every existing media test locates the
                    card's delete action via card.locator("button"), expecting exactly one; a
                    second <button> here would make that ambiguous across every test file that
                    already relies on it. */}
                <label
                  data-test-id={`media-select-${item.id}`}
                  title={t("select")}
                  className="absolute top-2 left-2 z-10 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggleSelect(item.id)}
                    className="sr-only"
                  />
                  <SelectionMark selected={isSelected} />
                </label>
                {/* A div, not a <button>: see the note above about card.locator("button"). */}
                <div
                  role="button"
                  tabIndex={0}
                  data-test-id={`media-view-${item.id}`}
                  title={t("view")}
                  aria-label={t("view")}
                  onClick={() => setViewerIndex(index)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setViewerIndex(index);
                    }
                  }}
                  className="w-full h-full cursor-zoom-in"
                >
                  <img
                    src={item.url}
                    onError={handleImageLoadError}
                    alt={item.name}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-103"
                  />
                  <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-black/50 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100">
                    <ZoomIn size={14} />
                  </span>
                </div>
              </div>

              <div className="p-3 border-t bg-muted/20 space-y-2.5">
                <div className="min-w-0">
                  <div className="font-semibold text-xs text-foreground truncate">{item.name}</div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">{item.size}</div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-test-id={`media-delete-${item.id}`}
                    title={t("delete")}
                    aria-label={t("delete")}
                    disabled={rotatingIds.has(item.id)}
                    onClick={() => setCardDeleteId(item.id)}
                    className={cn(BUTTON_M_SIZE, CARD_BUTTON_SIZE, "rounded-lg border border-destructive/20 hover:border-destructive bg-destructive/5 hover:bg-destructive text-destructive hover:text-white transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50 disabled:cursor-default")}
                  >
                    <Trash2 size={14} />
                  </button>
                  <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border sm:ml-auto" />
                  {(["left", "right"] as const).map((direction) => {
                    const Icon = direction === "left" ? RotateCcw : RotateCw;
                    return (
                      <button
                        key={direction}
                        type="button"
                        data-test-id={`media-rotate-${direction}-${item.id}`}
                        title={t(`rotate_${direction}`)}
                        aria-label={t(`rotate_${direction}`)}
                        disabled={rotatingIds.has(item.id)}
                        onClick={() => handleRotate(item.id, direction)}
                        className={cn(BUTTON_M_SIZE, CARD_BUTTON_SIZE, "rounded-lg border border-border bg-card text-subtle-foreground hover:text-foreground hover:bg-muted transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50 disabled:cursor-default")}
                      >
                        <Icon size={14} />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            );
          })}
          {media.length === 0 && !isUploading && (
            <div className="col-span-full p-8 text-center text-xs text-muted-foreground bg-card rounded-xl border border-border">
              {t("no_media") || "No media found. Upload some images!"}
            </div>
          )}
        </div>
      )}

      <FullscreenGallery
        images={media.map((mediaItem) => mediaItem.originalUrl)}
        initialIndex={viewerIndex ?? 0}
        isOpen={viewerIndex !== null}
        onClose={() => setViewerIndex(null)}
      />

      <ConfirmModal
        isOpen={leaveGuard.isLeaveOpen}
        title={t("leave_upload_title")}
        message={t("leave_upload_message")}
        confirmText={t("leave_upload_confirm")}
        cancelText={t("leave_upload_stay")}
        onConfirm={leaveGuard.confirmLeave}
        onClose={leaveGuard.stay}
      />

      <ConfirmModal
        isOpen={isBulkDeleteOpen || cardDeleteId !== null}
        title={t("media_library")}
        message={
          cardDeleteId !== null
            ? t("delete_confirm_media")
            : `${t("items_selected")} ${selectedIds.size}. ${t("confirm_bulk_delete_media")}`
        }
        confirmText={cardDeleteId !== null ? t("delete") : t("delete_selected")}
        cancelText={t("cancel") || "Cancel"}
        onConfirm={handleConfirmDelete}
        onClose={() => {
          setIsBulkDeleteOpen(false);
          setCardDeleteId(null);
        }}
        isLoading={isBulkDeleting}
      />
    </div>
  );
}
