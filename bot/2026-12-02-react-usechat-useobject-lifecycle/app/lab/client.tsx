'use client';

import { Chat, useChat, useObject } from '@ai-sdk/react';
import { DefaultChatTransport, type ChatTransport, type UIMessage } from 'ai';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import type { ZodType } from 'zod';
import { probe } from '../../lib/browser-probe';
import { arrayResult, choiceEnum, choiceResult, item } from '../../lib/schemas';

class LabTransport extends DefaultChatTransport<UIMessage> implements ChatTransport<UIMessage> {
  constructor(api: string, resumeStreamIsReplay?: boolean) {
    super({
      api,
      resumeStreamIsReplay,
      prepareReconnectToStreamRequest: ({ api, id }) => {
        const [path, query] = api.split('?');
        return { api: path + '/' + encodeURIComponent(id) + '/stream?' + query };
      },
      fetch: async (input, init) => {
        const event: ReturnType<typeof probe>['requests'][number] = {
          at: performance.now(), method: init?.method ?? 'GET',
        };
        probe().requests.push(event);
        const signal = init?.signal;
        const aborted = () => { event.abortedAt = performance.now(); };
        if (signal?.aborted) aborted();
        else signal?.addEventListener('abort', aborted, { once: true });
        try {
          return await fetch(input, init);
        } catch (error) {
          event.error = String(error);
          throw error;
        }
      },
    });
  }

  close() {
    probe().close++;
  }
}

function config(scenario: string, query: string) {
  const search = new URLSearchParams(query);
  const runId = search.get('runId') ?? 'manual';
  search.set('runId', runId);
  search.set('scenario', scenario);
  if (scenario.startsWith('H3e')) search.set('remaining', '1');
  const apiQuery = '?' + search.toString();
  const transport = new LabTransport('/api/chat' + apiQuery, scenario === 'H3e append' ? false : undefined);
  const external = ['H1b', 'H2 shared', 'H6b'].includes(scenario);
  return {
    runId, scenario, query: '?' + query, transport,
    chat: external ? new Chat({ id: runId, transport }) : undefined,
    objectApi: '/api/object' + apiQuery,
  };
}

const Context = createContext<ReturnType<typeof config> | null>(null);

export function LabProvider({ scenario, children }: { scenario: string; children: ReactNode }) {
  const query = useSearchParams().toString();
  const value = useMemo(() => config(scenario, query), [scenario, query]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function useLab() {
  const lab = useContext(Context);
  if (!lab) throw new Error('Missing laboratory layout');
  return lab;
}

function Navigation({ to }: { to: 'a' | 'b' }) {
  const { scenario, query } = useLab();
  return <Link data-testid={'go-' + to} prefetch={false}
    href={'/lab/' + encodeURIComponent(scenario) + '/' + to + query}>页面 {to.toUpperCase()}</Link>;
}

function ChatConsumer({ name, throttle }: { name: string; throttle?: number }) {
  const lab = useLab();
  const { messages, status, error, sendMessage } = useChat({
    ...(lab.chat ? { chat: lab.chat } : { id: lab.runId, transport: lab.transport }),
    resume: lab.scenario.startsWith('H3'),
    experimental_throttle: throttle,
  });
  const replies = messages.filter(message => message.role === 'assistant');
  const text = replies.flatMap(message => message.parts.flatMap(part => part.type === 'text' ? [part.text] : [])).join('');
  useLayoutEffect(() => {
    (probe().chat[name] ??= []).push({
      at: performance.now(), status, text, assistants: replies.length,
      error: error && { name: error.name, message: error.message },
    });
  });
  useEffect(() => {
    probe().lifecycle.push(name + ':mount');
    return () => { probe().lifecycle.push(name + ':unmount'); };
  }, [name]);
  return <section>
    <p data-testid={name + '-status'}>{status}</p>
    <output data-testid={name + '-text'}>{text}</output>
    {name === 'a' && <button data-testid="send" onClick={() => void sendMessage({ text: 'stream' })}>发送</button>}
    {lab.scenario === 'H6b' && <button data-testid="dispose" onClick={async () => {
      await lab.chat?.dispose();
      probe().disposed = true;
    }}>Dispose</button>}
  </section>;
}

function ObjectConsumer<T>({ name, schema }: { name: string; schema: ZodType<T> }) {
  const { runId, objectApi } = useLab();
  const { submit, stop, object, isLoading, error } = useObject({
    api: objectApi, id: runId, schema,
    onFinish(event) {
      probe().finishes.push({ at: performance.now(), object: event.object, error: event.error?.name });
    },
  });
  useLayoutEffect(() => {
    (probe().objects[name] ??= []).push({
      at: performance.now(), object, loading: isLoading, error: error?.name,
    });
  });
  return <section>
    <output data-testid={name + '-object'}>{JSON.stringify(object)}</output>
    {name === 'a' && <>
      <button data-testid="first" onClick={() => submit({ label: 'first' })}>提交</button>
      <button data-testid="second" onClick={() => submit({ label: 'second' })}>再次提交</button>
      <button data-testid="replace" onClick={() => { stop(); submit({ label: 'second' }); }}>停止并提交</button>
      <button data-testid="stop" onClick={stop}>停止</button>
    </>}
  </section>;
}

function ObjectLab({ scenario }: { scenario: string }) {
  if (scenario === 'H5 choice enum') return <ObjectConsumer name="a" schema={choiceEnum} />;
  if (scenario === 'H5 choice result') return <ObjectConsumer name="a" schema={choiceResult} />;
  if (scenario === 'H5 array') return <ObjectConsumer name="a" schema={arrayResult} />;
  return <>
    <ObjectConsumer name="a" schema={item} />
    {scenario === 'H4c' && <ObjectConsumer name="b" schema={item} />}
  </>;
}

export function LabA() {
  const { scenario } = useLab();
  return <>
    <h1>{scenario} · A</h1>
    <Navigation to="b" />
    {scenario.startsWith('H4') || scenario.startsWith('H5') ? <ObjectLab scenario={scenario} /> : <>
      <ChatConsumer name="a" throttle={scenario === 'H2 throttle' ? 100 : scenario === 'H2 shared' ? 0 : undefined} />
      {scenario === 'H2 shared' && <ChatConsumer name="b" throttle={200} />}
    </>}
  </>;
}

export function LabB() {
  return <><h1 data-testid="page-b">页面 B</h1><Navigation to="a" /></>;
}
