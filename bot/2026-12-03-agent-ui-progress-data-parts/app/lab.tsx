'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from 'ai';
import { useEffect, useLayoutEffect } from 'react';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '../components/reasoning';
import { fixtureTiming, summarize, schemas, type Scenario } from '../lib/scenarios';
import type { Probe } from '../lib/probe';

function probe(): Probe {
  return window.progressLab ??= { commits: [], data: [], errors: [], samples: [] };
}

export function Lab({ scenario, runId, history }: { scenario: Scenario; runId: string; history: UIMessage[] }) {
  const { messages, status, error, sendMessage, addToolOutput } = useChat<UIMessage>({
    id: runId,
    messages: history,
    transport: new DefaultChatTransport({
      api: '/api/' + scenario + '?runId=' + encodeURIComponent(runId),
    }),
    experimental_throttle: scenario === 'throttled' ? fixtureTiming.throttleMs : undefined,
    dataPartSchemas: scenario.startsWith('invalid-') ? schemas : undefined,
    sendAutomaticallyWhen: scenario === 'continuation' ? lastAssistantMessageIsCompleteWithToolCalls : undefined,
    onToolCall({ toolCall }) {
      if (toolCall.toolName === 'localLookup') {
        void addToolOutput({ tool: 'localLookup', toolCallId: toolCall.toolCallId, output: { found: true } });
      }
    },
    onData(part) {
      probe().data.push({ ms: performance.now(), ...structuredClone(part) });
    },
    onError(err) {
      const state = probe();
      state.errors.push({
        ms: performance.now(), name: err.name, message: err.message,
        displayed: state.commits.at(-1)?.messages ?? [],
      });
    },
  });
  const last = messages.at(-1);
  const reasoningStreaming = last?.role === 'assistant' && status === 'streaming' && last.parts.at(-1)?.type === 'reasoning';

  useLayoutEffect(() => {
    probe().commits.push({
      ms: performance.now(), status, messages: summarize(messages), reasoningStreaming,
    });
  });

  useEffect(() => {
    if (scenario !== 'reasoning') return;
    const timer = setInterval(() => {
      const current = probe().commits.at(-1);
      const trigger = document.querySelector('[data-testid="reasoning-trigger"]');
      probe().samples.push({
        ms: performance.now(), isOpen: trigger ? trigger.getAttribute('aria-expanded') === 'true' : null,
        trigger: trigger?.textContent ?? null, isStreaming: current?.reasoningStreaming ?? false,
        states: current?.messages.at(-1)?.parts.filter(part => part.type === 'reasoning').map(part => part.state ?? '') ?? [],
      });
    }, fixtureTiming.reasoningSampleMs);
    return () => clearInterval(timer);
  }, [scenario]);

  return (
    <>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const value = String(new FormData(form).get('message') ?? '').trim();
        if (value) {
          void sendMessage({ text: value });
          form.reset();
        }
      }}>
        <label>消息 <input name="message" required /></label>
        <button disabled={status === 'submitted' || status === 'streaming'}>发送</button>
        <output data-testid="status">{status}</output>
      </form>
      {error && <p role="alert">{error.message}</p>}
      <section aria-label="对话">
        {messages.map(message => {
          const reasoning = message.parts.filter(part => part.type === 'reasoning');
          return (
            <article key={message.id} data-role={message.role}>
              <h2>{message.role === 'assistant' ? '助手' : '用户'}</h2>
              {reasoning.length > 0 && (
                <Reasoning isStreaming={message.id === last?.id && reasoningStreaming}>
                  <ReasoningTrigger data-testid="reasoning-trigger" />
                  <ReasoningContent>{reasoning.map(part => part.text).join('\n\n')}</ReasoningContent>
                </Reasoning>
              )}
              {message.parts.map((part, index) => {
                if (part.type === 'text') return <p key={index}>{part.text}</p>;
                if ('data' in part) {
                  return <div className="data" key={index} data-part={part.type}>
                    <code>{part.type}</code> <span>{JSON.stringify(part.data)}</span>
                  </div>;
                }
                if ('toolCallId' in part) return <p key={index}>{part.type} · {part.state}</p>;
                return null;
              })}
            </article>
          );
        })}
      </section>
    </>
  );
}
