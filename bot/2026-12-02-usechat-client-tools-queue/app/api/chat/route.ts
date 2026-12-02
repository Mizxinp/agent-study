import { convertToModelMessages, streamText, tool } from 'ai';
import { z } from 'zod';
import { call, scriptedModel } from '../../../lib/model';
import { readTrace, requestView, trace, type ChatBody } from '../../../lib/trace';

export async function POST(request: Request) {
  const body = await request.json() as ChatBody;
  const { runId, scenario, messages } = body;
  if (typeof runId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(runId) ||
      !['location', 'parallel', 'slow', 'approval'].includes(scenario) || !Array.isArray(messages)) {
    return new Response('Invalid experiment request', { status: 400 });
  }

  const number = readTrace(runId).filter(event => event.event === 'request').length + 1;
  trace(runId, { event: 'request', ...requestView(body) });
  const mark = (event: 'execute' | 'abort' | 'end') =>
    trace(runId, { event, at: Date.now(), request: number });
  const onAbort = () => mark('abort');
  request.signal.addEventListener('abort', onAbort, { once: true });

  const inputSchema = z.object({});
  const tools = {
    getLocation: tool({ inputSchema }),
    A: tool({ inputSchema }),
    B: tool({ inputSchema }),
    approve: tool({
      inputSchema, needsApproval: true,
      execute: async () => {
        mark('execute');
        return { accepted: true };
      },
    }),
  };
  const model = scriptedModel(() => {
    if (scenario === 'slow') return { chunks: ['一', '二', '三', '四', '五', '六'], interval: 100 };
    if (number === 1) {
      if (scenario === 'parallel') return { calls: [call('A'), call('B')] };
      return { calls: [call(scenario === 'approval' ? 'approve' : 'getLocation')] };
    }
    return { chunks: ['已收到工具响应。'] };
  });
  const result = streamText({
    model, tools, messages: await convertToModelMessages(messages, { tools }),
    abortSignal: request.signal, maxRetries: 0,
  });
  return result.toUIMessageStreamResponse({
    originalMessages: messages,
    generateMessageId: () => 'assistant-' + number,
    onFinish: () => {
      request.signal.removeEventListener('abort', onAbort);
      mark('end');
    },
  });
}
