// Treatment photos and videos (plan §4, owner decision 2026-12-10): what staff
// may upload to a customer's record. Pure and client-safe: the uploader checks
// these before it asks for an upload URL, and the server checks them again
// (only size and type: the browser's word on a video's length is not proof).

export const MEDIA_KINDS = ['PHOTO', 'VIDEO'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** Accepted types and the file extension each is stored under. */
export const MEDIA_TYPES: Record<string, { kind: MediaKind; ext: string }> = {
  'image/jpeg': { kind: 'PHOTO', ext: 'jpg' },
  'image/png': { kind: 'PHOTO', ext: 'png' },
  'image/heic': { kind: 'PHOTO', ext: 'heic' },
  'image/heif': { kind: 'PHOTO', ext: 'heif' },
  'image/webp': { kind: 'PHOTO', ext: 'webp' },
  'video/mp4': { kind: 'VIDEO', ext: 'mp4' },
  'video/quicktime': { kind: 'VIDEO', ext: 'mov' },
};

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;
/** Photos the browser can decode are resized to this longest side, as JPEG, before upload. */
export const PHOTO_MAX_EDGE_PX = 1600;
/** Upload and view links stop working after 5 minutes. */
export const MEDIA_URL_TTL_SECONDS = 5 * 60;
/**
 * A PENDING upload whose signed PUT link may still be used (its 5 minutes,
 * plus a minute for clocks). Its file can land after anything that deletes
 * it, and once the row is gone nothing could find that file again, so no
 * deletion runs while one is in flight (security review 2026-12-10).
 */
export const UPLOAD_IN_FLIGHT_MS = (MEDIA_URL_TTL_SECONDS + 60) * 1000;

export function isUploadInFlight(row: { status: string; deletedAt: Date | null; createdAt: Date }, now = new Date()): boolean {
  return row.status === 'PENDING' && !row.deletedAt && now.getTime() - row.createdAt.getTime() < UPLOAD_IN_FLIGHT_MS;
}

export type MediaTypeCheck = { ok: true; kind: MediaKind; ext: string } | { ok: false; reason: 'WRONG_TYPE' | 'TOO_LARGE' | 'EMPTY' };

/** Type and size, the two facts the server can verify on the stored object. */
export function checkMedia(mimeType: string, bytes: number): MediaTypeCheck {
  const type = MEDIA_TYPES[mimeType.toLowerCase()];
  if (!type) return { ok: false, reason: 'WRONG_TYPE' };
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return { ok: false, reason: 'EMPTY' };
  if (bytes > (type.kind === 'PHOTO' ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES)) return { ok: false, reason: 'TOO_LARGE' };
  return { ok: true, kind: type.kind, ext: type.ext };
}

/** Browsers other than Safari cannot show HEIC/HEIF in an <img>: those get a link instead. */
export function isBrowserViewablePhoto(mimeType: string): boolean {
  return ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType.toLowerCase());
}

/** customers/<userId>/<recordId>/<random>.<ext> — ids only, never a name. */
export const MEDIA_KEY_RE = /^customers\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.(jpg|png|heic|heif|webp|mp4|mov)$/;

const EXTENSION_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime',
};

/**
 * The type to upload a picked file as. Some browsers give HEIC or MOV files
 * from an iPhone no type (or a generic one), so the extension decides then.
 */
export function mediaTypeOf(file: { name: string; type: string }): string | null {
  const type = file.type.toLowerCase();
  if (MEDIA_TYPES[type]) return type;
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  return EXTENSION_TYPES[ext] ?? null;
}

/** Fit within PHOTO_MAX_EDGE_PX on the longer side; never enlarge. */
export function fitPhoto(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, PHOTO_MAX_EDGE_PX / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
