export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { apiError, captureSession } from '@/lib/backend';
import { captureSchema, parseBody } from '@/lib/api';
import type { RouteContext } from '@/lib/api';

/** Recursive Snap: freeze this live copy into a new shareable capture. */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const text = await request.text();
    let raw: unknown = {}; if (text.trim()) { try { raw = JSON.parse(text); } catch { raw = null; } }
    const body = parseBody(captureSchema, raw);
    const capture = await captureSession((await params).id, body.note);
    return Response.json({ id: capture.id, url: `/s/${capture.id}` });
  } catch (error) { return apiError(error); }
}
