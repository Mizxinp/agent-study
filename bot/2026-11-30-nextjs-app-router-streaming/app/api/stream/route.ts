import { setTimeout as delay } from 'node:timers/promises';
import { createUIMessageStreamResponse } from 'ai';
import { after } from 'next/server';
import { traceFor } from '../../../lib/trace';
import { abortableResponse, minimalUIStream } from '../../../lib/ui-stream';

export const runtime = 'nodejs';

export function GET(request: Request) {
  const mode = new URL(request.url).searchParams.get('mode');
  const trace = traceFor(request);
  if (mode === 'ready') return new Response(null, { status: 204 });
  if (mode === 'headers') return createUIMessageStreamResponse({ stream: minimalUIStream() });
  if (mode === 'cancel' || mode === 'drain') {
    return abortableResponse(request.signal, mode === 'drain', trace);
  }

  trace('promise-start');
  const task = delay(500).then(() => trace('promise-end'));
  after(task);
  after(() => trace('after-callback'));

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      trace('first-enqueue');
      controller.enqueue(encoder.encode('first\n'));
      await delay(250);
      trace('last-enqueue');
      controller.enqueue(encoder.encode('last\n'));
      controller.close();
      trace('body-close');
    },
  });
  trace('handler-return');
  return new Response(stream, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
