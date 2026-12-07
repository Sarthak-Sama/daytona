import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import EmbedFrame from '@/components/EmbedFrame';
import type { CaptureMetadata } from '@/components/useCopySession';
import { captureMetadata } from '@/lib/backend';

export const metadata: Metadata = { title: 'LIVESHOT embed', robots: { index: false } };

// Chrome-free, framable view of one capture: just the still that wakes into a live copy.
export default async function EmbedPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const { id } = await params;
  const { wake } = await searchParams;
  let initialMetadata: CaptureMetadata;
  try { initialMetadata = captureMetadata(id) as CaptureMetadata; } catch { notFound(); }
  return <>
    <link rel="preload" as="image" href={`/api/captures/${id}/still`} fetchPriority="high" />
    <EmbedFrame captureId={id} initialMetadata={initialMetadata} autoWake={wake === '1'} />
  </>;
}
