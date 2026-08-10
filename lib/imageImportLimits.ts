export const IMPORT_IMAGE_BATCH_COUNT = 8;
export const MAX_IMPORT_IMAGE_BYTES = 640 * 1024;
export const MAX_IMPORT_IMAGE_BATCH_BYTES = 640 * 1024;
export const IMPORT_IMAGE_TARGET_BYTES = 360 * 1024;
export const IMPORT_IMAGE_MAX_DIMENSION = 1400;
export const IMPORT_IMAGE_COMPRESSION_CONCURRENCY = 3;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}
