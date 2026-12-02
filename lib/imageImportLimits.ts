export const MAX_IMPORT_IMAGE_SELECTION = 20;
export const IMPORT_IMAGE_BATCH_COUNT = 20;
/** Recommended / server vision OCR batch size per request. */
export const VISION_OCR_BATCH_COUNT = 4;
export const QUESTION_COMMIT_BATCH_SIZE = 15;
export const MAX_IMPORT_IMAGE_BYTES = 640 * 1024;
export const MAX_IMPORT_IMAGE_BATCH_BYTES = 640 * 1024;
export const IMPORT_IMAGE_TARGET_BYTES = 360 * 1024;
export const IMPORT_IMAGE_MAX_DIMENSION = 1400;
export const IMPORT_IMAGE_COMPRESSION_CONCURRENCY = 3;
/**
 * Vision OCR recognizes the images of one request in parallel, so a batch may
 * hold VISION_OCR_BATCH_COUNT full-size images. (It used to share the 640KB
 * limit above, so four normal screenshots were rejected with 413.)
 */
export const MAX_VISION_OCR_BATCH_BYTES = VISION_OCR_BATCH_COUNT * MAX_IMPORT_IMAGE_BYTES;

/** Split files into batches that respect both a file count and a byte budget. */
export function batchFilesByLimits<T extends { size: number }>(
  files: T[],
  maxCount: number,
  maxBytes: number,
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;

  for (const file of files) {
    if (current.length > 0 && (current.length >= maxCount || currentBytes + file.size > maxBytes)) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += file.size;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
