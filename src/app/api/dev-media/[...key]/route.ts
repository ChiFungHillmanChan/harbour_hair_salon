import { NextRequest, NextResponse } from 'next/server';
import { isProductionBuild, readLocalMedia, verifyLocalMediaUrl, writeLocalMedia } from '@/app/lib/media-storage';
import { checkMedia, MAX_VIDEO_BYTES } from '@/app/lib/media-limits';

// Development stand-in for Cloudflare R2 (lib/media-storage.ts, local driver):
// the browser PUTs a treatment photo here and <img>/<video> GET it back, each
// through a 5-minute HMAC-signed link the server action issued. It does not
// exist in a production build: every request answers 404 before anything is
// read, so a deployment can never serve or accept files from its disk.

type Context = { params: Promise<{ key: string[] }> };

const notFound = () => new NextResponse(null, { status: 404 });

export async function GET(request: NextRequest, { params }: Context) {
  if (isProductionBuild()) return notFound();
  const key = (await params).key.join('/');
  const query = request.nextUrl.searchParams;
  if (!verifyLocalMediaUrl({ method: 'GET', key, exp: query.get('exp'), sig: query.get('sig') })) return new NextResponse(null, { status: 403 });
  const file = await readLocalMedia(key);
  if (!file) return notFound();
  return new NextResponse(new Uint8Array(file.body), {
    headers: { 'Content-Type': file.contentType, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export async function PUT(request: NextRequest, { params }: Context) {
  if (isProductionBuild()) return notFound();
  const key = (await params).key.join('/');
  const query = request.nextUrl.searchParams;
  const contentType = request.headers.get('content-type') ?? '';
  // Like R2 with a signed Content-Type: the upload must send exactly the type it was signed for.
  if (contentType !== query.get('ct') || !verifyLocalMediaUrl({ method: 'PUT', key, contentType, exp: query.get('exp'), sig: query.get('sig') })) {
    return new NextResponse(null, { status: 403 });
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_VIDEO_BYTES) return new NextResponse(null, { status: 413 });
  if (!checkMedia(contentType, 1).ok) return new NextResponse(null, { status: 415 });
  const body = new Uint8Array(await request.arrayBuffer());
  // Storage itself only caps at the largest file, like R2; the confirm step checks each kind's limit.
  if (body.byteLength > MAX_VIDEO_BYTES) return new NextResponse(null, { status: 413 });
  await writeLocalMedia(key, contentType, body);
  return new NextResponse(null, { status: 200 });
}
