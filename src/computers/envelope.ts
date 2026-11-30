// A report's images ride its envelope: a few, small enough for one request (outbox BATCH_BYTES, the inbox's body limit).
export const IMAGE_MAX = 6 * 1024 * 1024;
export const IMAGES_PER_REPORT = 8;
export const IMAGE_BYTES = 12 * 1024 * 1024;

// Whether a task's attachments all fit its first envelope (handoff inboxFiles): at most IMAGES_PER_REPORT,
// each at most IMAGE_MAX, IMAGE_BYTES together. Only those may start a task on another computer;
// larger ones stay in this Mac's inbox, and placement says so as computer-files.
export function attachmentsFitEnvelope(sizes: readonly number[]): boolean {
  return sizes.length <= IMAGES_PER_REPORT && sizes.every(size => size <= IMAGE_MAX)
    && sizes.reduce((total, size) => total + size, 0) <= IMAGE_BYTES;
}
