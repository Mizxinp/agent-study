import type { UIMessage } from 'ai';
import { wireChunk } from './evidence';

export async function readWire(response: Response) {
  if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + await response.text());
  return (await response.text()).split(/\r?\n/).flatMap(line => {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') return [];
    return [wireChunk.parse(JSON.parse(line.slice(6)))];
  });
}

export function fixturePost(url: string, messages: UIMessage[]) {
  return new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
}

export function user(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}
