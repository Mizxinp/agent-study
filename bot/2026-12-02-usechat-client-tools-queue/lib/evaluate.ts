import { z } from 'zod';
import { caseIds, type CaseId, type Evidence, type Snapshot } from './observations';

type Conclusion = '支持' | '不支持' | '记录' | '无法运行';
type Result = { conclusion: Conclusion; reason: string };

const decide = (condition: boolean, reason: string): Result => ({
  conclusion: condition ? '支持' : '不支持', reason,
});
const missing = (reason: string): Result => ({ conclusion: '无法运行', reason });

type Messages = Snapshot['messages'];
const assistant = (messages: Messages) => messages.filter(message => message.role === 'assistant');
const state = (messages: Messages, type: string) =>
  assistant(messages).flatMap(message => message.parts).find(part => part.type === type)?.state;
const lastUser = (messages: Messages) =>
  messages.filter(message => message.role === 'user').at(-1)?.parts.find(part => part.type === 'text')?.text;
const hasText = (messages: Messages, text: string) =>
  messages.some(message => message.parts.some(part => part.type === 'text' && part.text === text));
const sameOrder = (actual: unknown[], expected: string[]) =>
  actual.length === expected.length && expected.every((value, index) => actual[index] === value);

export function evaluate(id: CaseId, evidence: Evidence): Result {
  const { failure, facts, requests, server, snapshots, timings, finishes, statuses, aborts } = evidence;
  if (failure) return missing(failure);
  if (id === 'H3 preliminary') {
    if (typeof facts?.preliminary !== 'boolean' || typeof facts.final !== 'boolean') return missing('缺少 helper 返回值');
    return decide(!facts.preliminary && facts.final, '对照 preliminary 与正式输出的 helper 返回值');
  }
  if (id.startsWith('H6')) {
    if (typeof facts?.steps !== 'number') return missing('生成未取得 steps');
    if (id === 'H6a') return decide(facts.steps === 1 && facts.outputError === 'AI_NoOutputGeneratedError',
      '验证步数与 output getter 错误名');
    if (id === 'H6b') return decide(facts.steps === 2 && facts.schemaValid === true, '验证步数与 schema');
    if (!Array.isArray(facts.partials)) return missing('缺少部分输出序列');
    const fields = (value: unknown) => Object.keys(value ?? {});
    const parts = facts.partials.map(fields);
    const outputFields = fields(facts.output);
    const finalFields = parts.at(-1) ?? [];
    return decide(facts.steps === 2 && facts.schemaValid === true && parts.length >= 2 &&
      parts.some((keys, index) => index > 0 && keys.length > parts[index - 1].length) &&
      parts.every((keys, index) => index === 0 || parts[index - 1].every(key => keys.includes(key))) &&
      finalFields.length === outputFields.length && outputFields.every(key => finalFields.includes(key)),
    '验证部分对象逐渐补全、最终 schema 与步数');
  }

  const final = snapshots?.final;
  if (!requests?.length || !server || !final || !snapshots || !statuses || !finishes || !aborts || !timings) {
    return missing('缺少客户端、服务端或最终状态观测');
  }
  const serverRequests = server.filter(event => event.event === 'request');
  if (serverRequests.length !== requests.length) return missing('客户端与服务端请求记录数不一致');
  const [, second] = requests;
  const ready = final.status === 'ready';
  const order = requests.map(request => lastUser(request.messages));

  switch (id) {
    case 'H1': {
      const firstAssistant = second && assistant(second.messages)[0];
      const serverSecond = serverRequests[1];
      return decide(requests.length === 2 && second.trigger === 'submit-message' &&
        !!firstAssistant && second.messageId === firstAssistant.id && second.messageId === finishes[0]?.messageId &&
        serverSecond.trigger === second.trigger && serverSecond.messageId === second.messageId &&
        state(second.messages, 'tool-getLocation') === 'output-available' &&
        state(serverSecond.messages, 'tool-getLocation') === 'output-available' &&
        assistant(final.messages).length === 1 && assistant(final.messages)[0].id === firstAssistant.id &&
        ready, '验证 HTTP 续发、请求体与同一助手消息合并');
    }
    case 'H1 control':
      return decide(requests.length === 1 && state(final.messages, 'tool-getLocation') === 'output-available' &&
        ready, '验证工具回填后没有自动请求');
    case 'H2':
      if (!snapshots.beforeStop || !timings.output || !timings.stop) return missing('缺少回填或 stop 的超时观测');
      return decide(timings.output.timedOut && requests.length === 1 && snapshots.beforeStop.status !== 'ready',
        '验证回填的等待结果与 stop 前的状态，并记录 stop 耗时');
    case 'H3': {
      const { afterA, beforeB } = snapshots;
      if (!afterA || !beforeB) return missing('缺少 A/B 之间的检查点');
      return decide(afterA.requests === 1 && beforeB.requests === 1 && beforeB.at >= afterA.at &&
        state(afterA.messages, 'tool-A') === 'output-available' &&
        typeof facts?.bScheduledAt === 'number' && beforeB.at - facts.bScheduledAt >= 290 &&
        second?.at >= beforeB.at &&
        requests.length === 2 && state(second.messages, 'tool-B') === 'output-error' && ready,
      '验证等齐 A 与 B 后续发，续发体包含 output-error');
    }
    case 'H4a': {
      const queued = snapshots.afterSecond;
      if (!queued) return missing('缺少入队检查点');
      return decide(queued.status === 'streaming' && queued.requests === 1 &&
        hasText(queued.queue, '第二条') && !hasText(queued.messages, '第二条') &&
        sameOrder(order, ['第一条', '第二条']) && !!finishes[0] &&
        second.at >= finishes[0].at && final.queue.length === 0 && ready,
      '验证回复结束后才发出排队消息');
    }
    case 'H4b': {
      const stopped = snapshots.afterStop;
      if (!stopped) return missing('缺少 stop 后的快照');
      return decide(stopped.requests === 1 && hasText(stopped.queue, '第二条') &&
        sameOrder(order, ['第一条', '第二条', '第三条']) && final.queue.length === 0 && ready,
      '验证 stop 暂停出队，随后按顺序恢复');
    }
    case 'H4c':
      if (!snapshots.afterSecond) return missing('缺少 regenerate 前的队列');
      return decide(hasText(snapshots.afterSecond.queue, '第二条') && final.queue.length === 0 &&
        requests.length === 2 && second.trigger === 'regenerate-message' && !hasText(second.messages, '第二条') && ready,
      '验证 regenerate 清空排队消息');
    case 'H4d':
      if (!snapshots.afterSecond || !finishes.length) return missing('缺少关闭队列时的流观测');
      return { conclusion: '记录', reason: '记录请求与结束时刻、abort、消息顺序及最终状态' };
    case 'H5':
    case 'H5 control':
      if (!snapshots.duringDecision || typeof facts?.decisionEndedAt !== 'number' || typeof facts.decisionStartedAt !== 'number') return missing('未取得异步判定完成时间');
      return decide(id === 'H5'
        ? typeof facts.stopStartedAt === 'number' && facts.stopStartedAt >= facts.decisionStartedAt &&
          facts.stopStartedAt < facts.decisionEndedAt && snapshots.duringDecision.requests === 1 &&
          requests.length === 1 && timings.stop?.timedOut === false && ready
        : requests.length === 2 && second.at >= facts.decisionEndedAt && ready,
      '比较 300 ms 异步判定期间 stop 与对照的续发次数');
    case 'H7a':
    case 'H7b': {
      if (!snapshots.beforeApproval) return missing('缺少审批前状态');
      return decide(requests.length === 2 && state(snapshots.beforeApproval.messages, 'tool-approve') === 'approval-requested' &&
        state(second.messages, 'tool-approve') === 'approval-responded' && second.trigger === 'submit-message' &&
        server.filter(event => event.event === 'execute').length === (id === 'H7a' ? 1 : 0) && ready,
      '验证审批续发与服务端 execute 次数');
    }
    default:
      return missing('未知场景');
  }
}

const timestamp = z.number().nonnegative();
const status = z.enum(['ready', 'submitted', 'streaming', 'error']);
const messages = z.array(z.object({
  id: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  parts: z.array(z.object({
    type: z.string(), state: z.string().optional(), text: z.string().optional(),
    toolCallId: z.string().optional(),
  })),
}));
const request = z.object({
  at: timestamp, trigger: z.string(), messageId: z.string().nullable(), messages,
});
const evidenceSchema = z.object({
  transport: z.enum(['Next HTTP', 'direct POST', 'Node']),
  elapsedMs: timestamp,
  failure: z.string().optional(),
  requests: z.array(request).optional(),
  server: z.array(z.union([
    request.extend({ event: z.literal('request') }),
    z.object({
      at: timestamp, event: z.enum(['execute', 'abort', 'end']), request: z.int().positive(),
    }),
  ])).optional(),
  statuses: z.array(z.object({ at: timestamp, status })).optional(),
  finishes: z.array(z.object({
    at: timestamp, messageId: z.string(), isAbort: z.boolean().optional(),
  })).optional(),
  aborts: z.array(z.object({ at: timestamp, request: z.int().positive() })).optional(),
  snapshots: z.record(z.string(), z.object({
    at: timestamp, status, requests: z.int().nonnegative(), messages, queue: messages,
  })).optional(),
  timings: z.record(z.string(), z.object({ elapsedMs: timestamp, timedOut: z.boolean() })).optional(),
  facts: z.record(z.string(), z.unknown()).optional(),
});

export function parseObservations(value: unknown) {
  return z.record(z.enum(caseIds), evidenceSchema).parse(value) as Record<CaseId, Evidence>;
}
