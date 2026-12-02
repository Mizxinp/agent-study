import { setTimeout as delay } from 'node:timers/promises';
import { createUIMessageStreamResponse, type UIMessageChunk } from 'ai';
import { chatPlan } from './fixtures';
import { observeRequest } from './server-log';

type Frame = { chunk: UIMessageChunk; text?: string; wait?: number };
const runtime = globalThis as typeof globalThis & { lifecycleReplays?: Map<string, Frame[]> };
const replays = runtime.lifecycleReplays ??= new Map<string, Frame[]>();

function frames(scenario: string, id: string): Frame[] {
  const { interval, chunks } = chatPlan(scenario);
  const result: Frame[] = [{ chunk: { type: 'start', messageId: 'reply-' + id } }];
  // Split at a text-part boundary so both continuation modes receive identical frames.
  for (const [index, group] of [chunks.slice(0, 6), chunks.slice(6)].entries()) {
    const part = 'text-' + index;
    result.push({ chunk: { type: 'text-start', id: part } });
    for (const text of group) result.push({ chunk: { type: 'text-delta', id: part, delta: text }, text, wait: interval });
    result.push({ chunk: { type: 'text-end', id: part } });
  }
  result.push({ chunk: { type: 'finish' } });
  return result;
}

function stream(req: Request, log: ReturnType<typeof observeRequest>, sequence: Frame[], disconnect = false) {
  let sent = 0;
  let text = '';
  let index = 0;
  const total = sequence.filter(frame => frame.text).length;
  const cancelled = new AbortController();
  const signal = AbortSignal.any([req.signal, cancelled.signal]);
  const end = (reason: string) => log.end({ status: 200, sent, total, text, reason });
  return createUIMessageStreamResponse({
    stream: new ReadableStream<UIMessageChunk>({
      async pull(controller) {
        try {
          signal.throwIfAborted();
          const frame = sequence[index++];
          if (!frame) {
            end('complete');
            controller.close();
            return;
          }
          if (frame.wait) await delay(frame.wait, undefined, { signal });
          if (disconnect && frame.chunk.type === 'text-start' && frame.chunk.id === 'text-1') {
            // A write failure terminates the HTTP response without an SSE finish.
            await delay(350, undefined, { signal });
            end('disconnect fixture');
            controller.error(new Error('Interrupted response fixture'));
            return;
          }
          if (frame.text) {
            sent++;
            text += frame.text;
          }
          controller.enqueue(frame.chunk);
        } catch (error) {
          end(req.signal.aborted ? 'request abort' : 'cancelled');
          if (!cancelled.signal.aborted) controller.error(error);
        }
      },
      cancel() {
        cancelled.abort();
        end('cancelled');
      },
    }),
  });
}

export async function postChat(req: Request) {
  const log = observeRequest(req);
  if (log.scenario === 'H3d HTTP') {
    log.end({ status: 500 });
    return new Response('Scripted HTTP error', { status: 500 });
  }
  try {
    const { id } = await req.json() as { id: string };
    const sequence = frames(log.scenario, id);
    const resume = log.scenario === 'H3c' || log.scenario.startsWith('H3e');
    if (resume) replays.set(log.runId + '/' + id, sequence);
    return stream(req, log, sequence, resume && new URL(req.url).searchParams.get('disconnect') === '1');
  } catch (error) {
    log.end({ status: 400, reason: String(error) });
    return new Response('Invalid chat request', { status: 400 });
  }
}

export async function getChat(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const log = observeRequest(req);
  const { id } = await params;
  const key = log.runId + '/' + id;
  const sequence = replays.get(key);
  if (sequence) {
    replays.delete(key);
    if (new URL(req.url).searchParams.get('remaining') === '1') {
      const suffix = sequence.findIndex(({ chunk }) => chunk.type === 'text-start' && chunk.id === 'text-1');
      return stream(req, log, [sequence[0], ...sequence.slice(suffix)]);
    }
    return stream(req, log, sequence);
  }
  try {
    await delay(log.scenario === 'H3b' ? 380 : 120, undefined, { signal: req.signal });
    log.end({ status: 204 });
    return new Response(null, { status: 204 });
  } catch {
    log.end({ status: 499 });
    return new Response(null, { status: 499 });
  }
}
