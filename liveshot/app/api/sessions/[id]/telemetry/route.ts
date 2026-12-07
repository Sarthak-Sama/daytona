export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
import { z } from 'zod';
import { ApiError, apiError, getDriver, getSession } from '@/lib/backend';
import { parseBody } from '@/lib/api';
import type { RouteContext } from '@/lib/api';
import type { TelemetryEvent } from '@/lib/types';

const text = (max: number) => z.string().transform(value => value.slice(0, max));
const coordinate = z.number().finite().min(-100000).max(100000);
const eventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('console'), level: z.enum(['log', 'info', 'warn', 'error', 'debug']), text: text(4000), stack: text(4000).optional(), t: z.number().finite().optional() }),
  z.object({
    type: z.literal('step'), action: z.literal('click'), x: coordinate, y: coordinate, t: z.number().finite().optional(),
    target: z.object({ label: text(120), testId: text(120).optional(), role: text(60).optional(), tag: text(40), text: text(120).optional() }),
  }),
]);
const bodySchema = z.object({ events: z.array(eventSchema).max(100) });

// The shim may send via navigator.sendBeacon (text/plain), so parse the raw body.
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const session = getSession((await params).id);
    if (session.status !== 'ready' || !session.sandboxId) throw new ApiError(409, 'This copy is not ready.');
    let raw: unknown; try { raw = JSON.parse(await request.text()); } catch { throw new ApiError(400, 'Request body must be valid JSON.'); }
    const { events } = parseBody(bodySchema, raw);
    const driver = getDriver();
    if (driver.appendTelemetry) for (const event of events) driver.appendTelemetry(session.sandboxId, event as TelemetryEvent);
    return Response.json({ ok: true, accepted: driver.appendTelemetry ? events.length : 0 });
  } catch (error) { return apiError(error); }
}
