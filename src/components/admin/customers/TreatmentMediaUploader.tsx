'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmMediaUpload, startMediaUpload } from '@/app/actions/admin-treatment-media';
import { checkMedia, fitPhoto, MAX_VIDEO_SECONDS, mediaTypeOf, MEDIA_TYPES } from '@/app/lib/media-limits';
import { useT } from '@/i18n/client';

type Prepared = { body: Blob; type: string; width?: number; height?: number; durationSec?: number };

/** Decode with the browser (Safari decodes HEIC; others may not), else null. */
async function decodeImage(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height };
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image.naturalWidth > 0 ? { source: image, width: image.naturalWidth, height: image.naturalHeight } : null;
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** A photo the browser can decode becomes a JPEG of at most 1600 px; one it cannot (HEIC elsewhere than Safari) goes as it is. */
async function preparePhoto(file: File, type: string): Promise<Prepared> {
  const decoded = await decodeImage(file);
  if (!decoded) return { body: file, type };
  const size = fitPhoto(decoded.width, decoded.height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) return { body: file, type };
  context.drawImage(decoded.source, 0, 0, size.width, size.height);
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  return jpeg ? { body: jpeg, type: 'image/jpeg', ...size } : { body: file, type };
}

/** The video's length as the browser reads it, or null when it cannot. */
function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (value: number | null) => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(value); };
    const timer = setTimeout(() => done(null), 15_000);
    video.preload = 'metadata';
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}

/**
 * Add photos and videos to a treatment record. Each file is checked and
 * prepared here (photos resized, a video's length read), then: ask the server
 * for a 5-minute upload link, PUT the file straight to storage, and ask the
 * server to confirm what arrived (actions/admin-treatment-media.ts).
 */
export function TreatmentMediaUploader({ recordId }: { recordId: string }) {
  const t = useT('customerRecords');
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const uploadOne = async (file: File): Promise<string | null> => {
    const type = mediaTypeOf(file);
    if (!type) return `${file.name}: ${t('errors.WRONG_TYPE')}`;
    setStatus(t('media.preparing', { name: file.name }));
    let prepared: Prepared;
    if (MEDIA_TYPES[type].kind === 'VIDEO') {
      const duration = await videoDuration(file);
      if (duration === null) return `${file.name}: ${t('errors.DURATION_UNKNOWN')}`;
      if (duration > MAX_VIDEO_SECONDS) return `${file.name}: ${t('errors.TOO_LONG')}`;
      prepared = { body: file, type, durationSec: duration };
    } else {
      prepared = await preparePhoto(file, type);
    }
    const check = checkMedia(prepared.type, prepared.body.size);
    if (!check.ok) return `${file.name}: ${t(`errors.${check.reason}`)}`;
    setStatus(t('media.uploading', { name: file.name }));
    const started = await startMediaUpload({
      recordId, mimeType: prepared.type, bytes: prepared.body.size,
      width: prepared.width ?? null, height: prepared.height ?? null, durationSec: prepared.durationSec ?? null,
    });
    if (!started.success) return `${file.name}: ${started.error}`;
    try {
      const response = await fetch(started.uploadUrl, { method: 'PUT', headers: started.headers, body: prepared.body });
      if (!response.ok) return `${file.name}: ${t('errors.UPLOAD_FAILED')}`;
    } catch {
      return `${file.name}: ${t('errors.UPLOAD_FAILED')}`;
    }
    const confirmed = await confirmMediaUpload(started.mediaId);
    return confirmed.success ? null : `${file.name}: ${confirmed.error}`;
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setErrors([]);
    const failures: string[] = [];
    let added = 0;
    for (const file of Array.from(files)) {
      try {
        const failure = await uploadOne(file);
        if (failure) failures.push(failure); else added++;
      } catch {
        failures.push(`${file.name}: ${t('errors.FAILED')}`);
      }
    }
    setErrors(failures);
    setStatus(added ? t('media.uploaded', { count: added }) : null);
    setBusy(false);
    if (input.current) input.current.value = '';
    if (added) router.refresh();
  };

  return (
    <div className="mt-2">
      <label className={`inline-flex min-h-11 cursor-pointer items-center rounded border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100 ${busy ? 'pointer-events-none opacity-50' : ''}`}>
        {t('media.add')}
        <input ref={input} type="file" multiple disabled={busy} className="sr-only"
          accept={`${Object.keys(MEDIA_TYPES).join(',')},.heic,.heif,.mov`}
          onChange={(event) => upload(event.target.files)} />
      </label>
      <p className="mt-1 text-xs text-zinc-500">{t('media.help')}</p>
      {status && <p role="status" className="mt-1 text-sm text-zinc-600">{status}</p>}
      {errors.length > 0 && (
        <ul role="alert" className="mt-1 space-y-1 text-sm text-red-700">
          {errors.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      )}
    </div>
  );
}
