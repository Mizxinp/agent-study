'use client';

import { useChat } from '@ai-sdk/react';
import {
  DefaultChatTransport, isStaticToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses,
  type ToolUIPart,
} from 'ai';
import { useLayoutEffect, useState } from 'react';
import {
  Confirmation, ConfirmationAccepted, ConfirmationAction, ConfirmationActions,
  ConfirmationRejected, ConfirmationRequest, ConfirmationTitle,
} from '../components/confirmation';
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from '../components/tool';
import type { Commit } from '../lib/probe';
import { firstText, type Scenario } from '../lib/scenarios';

export function renderToolPart(part: ToolUIPart) {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied':
      return <ToolInput input={part.input} />;
    case 'output-available':
      return <><ToolInput input={part.input} /><ToolOutput output={part.output} errorText={undefined} /></>;
    case 'output-error':
      return <><ToolInput input={part.input} /><ToolOutput output={undefined} errorText={part.errorText} /></>;
    default: {
      const _x: never = part;
      return _x;
    }
  }
}

export function Lab({ scenario, runId, throttle }: { scenario: Scenario; runId: string; throttle?: number }) {
  const autoSend = ['stale', 'resume', 'mixed', 'batch'].includes(scenario);
  const { messages, status, error, sendMessage, addToolApprovalResponse } = useChat({
    transport: new DefaultChatTransport({
      api: '/api/' + scenario + '?runId=' + encodeURIComponent(runId),
    }),
    experimental_throttle: throttle,
    sendAutomaticallyWhen: autoSend ? lastAssistantMessageIsCompleteWithApprovalResponses : undefined,
  });
  const [text, setText] = useState(firstText);

  // Layout effects sample committed React state, including commits with unchanged tool parts.
  useLayoutEffect(() => {
    const sample: Commit = {
      status, error: error?.message,
      tools: messages.flatMap(message => message.parts.filter(isStaticToolUIPart).map(part => ({
        name: part.type.slice(5), state: part.state, automatic: part.approval?.isAutomatic,
        approved: part.approval?.approved, reason: part.approval?.reason,
        signature: Boolean(part.approval?.signature), output: part.output,
      }))),
    };
    (window.approvalLab ??= []).push(sample);
  });

  return <>
    <p>Scenario <strong>{scenario}</strong> · Chat <output>{status}</output></p>
    {error && <p role="alert">{error.message}</p>}
    {messages.map(message => <article key={message.id} aria-label={message.role}>
      {message.parts.map((part, index) => {
        if (part.type === 'text') return <p key={index}>{part.text}</p>;
        if (!isStaticToolUIPart(part)) return null;
        const approval = part.approval;
        const respond = (approved: boolean) => {
          if (approval) void addToolApprovalResponse({ id: approval.id, approved });
        };
        return <Tool key={part.toolCallId} open data-testid={part.type.slice(5)}>
          <ToolHeader type={part.type} state={part.state} />
          <ToolContent>
            {renderToolPart(part)}
            <Confirmation approval={approval} state={part.state}>
              <ConfirmationTitle>
                <ConfirmationRequest>Allow this tool call?</ConfirmationRequest>
                <ConfirmationAccepted>You approved.</ConfirmationAccepted>
                <ConfirmationRejected>You rejected.</ConfirmationRejected>
                {approval?.reason && <span> {approval.reason}</span>}
              </ConfirmationTitle>
              <ConfirmationActions>
                <ConfirmationAction onClick={() => respond(true)}>Approve</ConfirmationAction>
                <ConfirmationAction onClick={() => respond(false)}>Reject</ConfirmationAction>
              </ConfirmationActions>
            </Confirmation>
          </ToolContent>
        </Tool>;
      })}
    </article>)}
    <form onSubmit={event => {
      event.preventDefault();
      if (!text.trim()) return;
      void sendMessage({ text });
      setText('');
    }}>
      <label>Message <input value={text} onChange={event => setText(event.target.value)} /></label>
      <button disabled={status === 'submitted' || status === 'streaming'}>Send</button>
    </form>
  </>;
}
