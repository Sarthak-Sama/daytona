export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { z } from 'zod';
import { apiError, captureMetadata, updateCaptureNote } from '@/lib/backend';
import { jsonBody, parseBody } from '@/lib/api';
import type { RouteContext } from '@/lib/api';
const noteSchema = z.object({ note: z.string().trim().max(2000) });
export async function GET(_: Request, { params }: RouteContext) { try { return Response.json(captureMetadata((await params).id)); } catch(error) { return apiError(error); } }
export async function PATCH(request: Request, { params }: RouteContext) { try { const { note } = parseBody(noteSchema, await jsonBody(request)); return Response.json(updateCaptureNote((await params).id, note)); } catch(error) { return apiError(error); } }
