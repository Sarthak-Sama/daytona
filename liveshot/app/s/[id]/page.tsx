import type { Metadata } from 'next';
import { headers } from 'next/headers';
import ShareExperience from '@/components/ShareExperience';
import type { CaptureMetadata } from '@/components/useCopySession';
import { captureMetadata } from '@/lib/backend';
import { captureRecording } from '@/lib/recording';
import { store } from '@/lib/store';

// Shared links unfurl as the bug's screenshot (see opengraph-image.tsx), titled with the tester's note.
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const h = await headers();
  const host = h.get('x-forwarded-host') || h.get('host') || 'localhost:4000';
  const protocol = h.get('x-forwarded-proto') || (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https');
  const note = store.captures.get(id)?.note;
  const title = note ? `🐞 ${note}` : '🐞 Bug captured with LIVESHOT';
  const description = 'Open the screenshot and click in: your own live copy, the exact repro steps, console and network.';
  return { metadataBase: new URL(`${protocol}://${host}`), title, description, openGraph: { title, description, type: 'website' }, twitter: { card: 'summary_large_image', title, description } };
}

// Title, size, step count and still are server-rendered so the first frame is already the real bug.
export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let initialMetadata: CaptureMetadata | undefined;
  try { initialMetadata = captureMetadata(id) as CaptureMetadata; } catch { /* unknown capture: the client shows the error */ }
  const initialRecording = initialMetadata ? await captureRecording(id).catch(() => undefined) : undefined;
  return <>
    <link rel="preload" as="image" href={`/api/captures/${id}/still`} fetchPriority="high" />
    <ShareExperience captureId={id} initialMetadata={initialMetadata} initialRecording={initialRecording} />
  </>;
}
