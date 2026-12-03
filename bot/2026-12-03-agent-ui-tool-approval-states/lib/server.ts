import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import {
  convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse,
  isStepCount, isToolUIPart, streamText, tool, validateUIMessages, type ToolApprovalConfiguration,
} from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { z } from 'zod';
import { calls, firstText, toolOutputs, type Scenario } from './scenarios';
import { appendLog } from './server-log';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

export async function postScenario(req: Request, scenario: Scenario) {
  const runId = new URL(req.url).searchParams.get('runId') ?? randomUUID();
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(runId)) return new Response('Invalid runId', { status: 400 });

  const requestId = randomUUID();
  const log = (event: object) => appendLog(runId, { requestId, scenario, ...event });
  const counts = Object.fromEntries(calls[scenario].map(name => [name, 0]));
  const end = () => log({ event: 'end', counts });
  const recordError = (error: unknown) => {
    const name = error instanceof Error ? error.name : typeof error;
    log({ event: 'error', name, message: String(error) });
    return name;
  };

  try {
    const raw = await req.text();
    const body = JSON.parse(raw);
    const messages = await validateUIMessages({ messages: body.messages });
    log({
      event: 'request', bytes: Buffer.byteLength(raw), trigger: body.trigger ?? null,
      messages: messages.map(({ role, parts }) => ({
        role,
        parts: parts.map(part => isToolUIPart(part)
          ? { type: part.type, state: part.state, id: part.toolCallId, approved: part.approval?.approved }
          : part.type === 'text' ? { type: part.type, text: part.text } : { type: part.type }),
      })),
    });
    if (scenario === 'race') {
      log({ event: 'fixture', model: false });
      return createUIMessageStreamResponse({
        stream: createUIMessageStream({
          async execute({ writer }) {
            const toolCallId = 'race-call';
            const approvalId = 'race-approval';
            writer.write({ type: 'start' });
            writer.write({ type: 'start-step' });
            writer.write({ type: 'tool-input-available', toolCallId, toolName: 'raceTool', input: {} });
            writer.write({ type: 'tool-approval-request', toolCallId, approvalId, isAutomatic: true });
            await delay(800);
            writer.write({ type: 'tool-approval-response', approvalId, approved: true, reason: 'Server policy' });
            writer.write({ type: 'tool-output-available', toolCallId, output: { ok: true } });
            writer.write({ type: 'finish-step' });
            writer.write({ type: 'finish' });
            end();
          },
        }),
      });
    }

    const tools = Object.fromEntries(calls[scenario].map(name => [name, tool({
      inputSchema: z.object({ asset: z.string() }),
      execute: async () => {
        counts[name]++;
        log({ event: 'execute', name, count: counts[name] });
        // All effects in this lab are counters and fixture returns.
        return toolOutputs[name];
      },
    })]));
    const policy: ToolApprovalConfiguration<typeof tools, unknown> = {};
    for (const name of calls[scenario]) {
      if (name === 'deleteAsset' || name === 'archiveAsset') policy[name] = 'user-approval';
      if (name === 'policyAllow' || name === 'policyDeny') {
        policy[name] = async () => {
          await delay(300);
          return name === 'policyAllow'
            ? { type: 'approved', reason: 'Allow policy' }
            : { type: 'denied', reason: 'Deny policy' };
        };
      }
    }
    const last = messages.at(-1);
    const firstTurn = last?.role === 'user' && last.parts.some(part => part.type === 'text' && part.text === firstText);
    let step = 0;
    const model = new MockLanguageModelV4({
      async doStream({ prompt }) {
        log({ event: 'prompt', prompt });
        const shouldCall = firstTurn && step++ === 0;
        const content: LanguageModelV4StreamPart[] = shouldCall
          ? calls[scenario].map(name => ({
              type: 'tool-call', toolCallType: 'function', toolCallId: 'call-' + name, toolName: name,
              input: JSON.stringify({ asset: 'demo-asset' }),
            }))
          : [
              { type: 'text-start', id: 'answer' },
              { type: 'text-delta', id: 'answer', delta: 'Fixture complete.' },
              { type: 'text-end', id: 'answer' },
            ];
        return { stream: convertArrayToReadableStream<LanguageModelV4StreamPart>([
          { type: 'stream-start', warnings: [] }, ...content,
          { type: 'finish', finishReason: { unified: shouldCall ? 'tool-calls' : 'stop', raw: undefined }, usage },
        ]) };
      },
    });
    const modelMessages = await convertToModelMessages(messages, { tools });
    log({ event: "converted", prompt: modelMessages });
    const result = streamText({
      model, tools, toolApproval: policy, messages: modelMessages,
      experimental_toolApprovalSecret: scenario === 'auto' ? randomBytes(32).toString('hex') : undefined,
      stopWhen: isStepCount(2),
      onError: ({ error }) => { recordError(error); },
    });
    return result.toUIMessageStreamResponse({
      originalMessages: messages,
      onError: error => error instanceof Error ? error.name : String(error),
      onFinish: end,
    });
  } catch (error) {
    const name = recordError(error);
    end();
    return new Response(name, { status: 400 });
  }
}
