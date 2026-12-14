import ExportWorker from './export.worker.ts?worker';
import type { ExportRequest, ExportResponse } from './export.worker.ts';
import { quantize16 } from './flac.ts';
import { stemFileName } from './session.ts';
import { writeZip } from './zip.ts';
import type { ZipInput } from './zip.ts';

/** One separated stem as 16-bit interleaved PCM (a `Blob`, so it can live on disk), ready to encode. */
export interface PcmStem {
  name: string; // model stem name
  pcm: Blob;
  channels: 1 | 2;
  sampleRate: number;
}

export function pcmStem(name: string, channels: readonly Float32Array[], sampleRate: number): PcmStem {
  if (channels.length !== 1 && channels.length !== 2) throw new Error(`Unsupported channel count: ${channels.length}`);
  return { name, pcm: new Blob([quantize16(channels) as BlobPart]), channels: channels.length, sampleRate };
}

/**
 * Builds the stem zip in a worker: the `original` file as is (null: left out) and one FLAC per stem, named after `base`.
 * Stems are encoded one at a time, so only one stem's PCM is in memory at once. `onprogress(done, total)` fires first
 * with 0 and after each stem. Aborting `signal` stops the worker and rejects with an `AbortError`.
 */
export async function exportStems(
  original: File | null,
  base: string,
  stems: readonly PcmStem[],
  onprogress: (done: number, total: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const worker = new ExportWorker();
  let cancel: ((reason: unknown) => void) | null = null;
  const aborted = () => new DOMException('Stem export was cancelled', 'AbortError');
  const stop = () => {
    worker.terminate();
    cancel?.(aborted());
  };
  const ask = <K extends ExportResponse['kind']>(req: ExportRequest, transfer: Transferable[] = []) =>
    new Promise<Extract<ExportResponse, { kind: K }>>((resolve, reject) => {
      cancel = reject;
      worker.onmessage = (e: MessageEvent<ExportResponse>) =>
        e.data.kind === 'error' ? reject(new Error(e.data.message)) : resolve(e.data as Extract<ExportResponse, { kind: K }>);
      worker.onerror = (e) => reject(new Error(e.message || 'The export worker failed.'));
      worker.onmessageerror = () => reject(new Error('The export worker sent unreadable data.'));
      worker.postMessage(req, transfer);
    });
  signal.addEventListener('abort', stop);
  try {
    if (signal.aborted) throw aborted();
    onprogress(0, stems.length);
    const entries: ZipInput[] = [];
    if (original) {
      const { crc } = await ask<'crc'>({ kind: 'crc', file: original });
      entries.push({ name: original.name, data: original, crc });
    }
    for (const [i, stem] of stems.entries()) {
      const pcm = await stem.pcm.arrayBuffer();
      if (signal.aborted) throw aborted();
      const { flac, crc } = await ask<'flac'>({ kind: 'flac', pcm, channels: stem.channels, sampleRate: stem.sampleRate }, [pcm]);
      entries.push({ name: stemFileName(base, stem.name), data: flac, crc });
      onprogress(i + 1, stems.length);
    }
    if (signal.aborted) throw aborted();
    return writeZip(entries);
  } finally {
    signal.removeEventListener('abort', stop);
    worker.terminate();
  }
}
