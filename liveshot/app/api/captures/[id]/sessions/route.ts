export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { z } from 'zod';
import { ApiError, apiError, createSession } from '@/lib/backend';
import { parseBody, type RouteContext } from '@/lib/api';
const sessionSchema = z.object({ atStep: z.number().int().positive().optional() });
/** Optional JSON body `{ atStep }`; an empty body is the default (current state). */
async function readOptions(request: Request) {
  const text = await request.text();
  if (!text.trim()) return {};
  let body: unknown; try { body = JSON.parse(text); } catch { throw new ApiError(400, 'Request body must be valid JSON.'); }
  return parseBody(sessionSchema, body ?? {});
}
export async function POST(request: Request, { params }: RouteContext) { try { const options = await readOptions(request); const session = await createSession((await params).id, 'human', undefined, options); return Response.json({ sessionId: session.id }); } catch(error) { return apiError(error); } }
