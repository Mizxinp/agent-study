import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { isToolUIPart, type UIMessage } from 'ai';

export function messagesView(messages: UIMessage[]) {
  return messages.map(({ id, role, parts }) => ({
    id, role,
    parts: parts.map(part => {
      if (isToolUIPart(part)) return { type: part.type, state: part.state, toolCallId: part.toolCallId };
      if (part.type === 'text') return { type: part.type, state: part.state, text: part.text };
      return { type: part.type };
    }),
  }));
}

export type ChatBody = {
  scenario: string;
  runId: string;
  trigger: string;
  messageId?: string;
  messages: UIMessage[];
};

export function requestView(body: ChatBody) {
  return {
    at: Date.now(), trigger: body.trigger, messageId: body.messageId ?? null,
    messages: messagesView(body.messages),
  };
}

export type TraceEvent =
  | ({ event: 'request' } & ReturnType<typeof requestView>)
  | { event: 'execute' | 'abort' | 'end'; at: number; request: number };

const traceFile = (id: string) => '.data/' + id + '.jsonl';

export function trace(id: string, event: TraceEvent) {
  mkdirSync('.data', { recursive: true });
  appendFileSync(traceFile(id), JSON.stringify(event) + '\n');
}

export function readTrace(id: string): TraceEvent[] {
  try {
    return readFileSync(traceFile(id), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
