import { isDeepStrictEqual } from 'node:util';
import { chatPlan } from './fixtures';
import { arrayResult, choiceResult, item } from './schemas';
import type { CaseId, Evidence, Observations } from './observations';

type Conclusion = '支持' | '不支持' | '记录' | '无法运行';

const result = (conclusion: Conclusion, reason: string) => ({ conclusion, reason });
const decide = (condition: unknown, reason: string) => result(condition ? '支持' : '不支持', reason);
const missing = (reason: string) => result('无法运行', reason);
const recorded = (reason: string) => result('记录', reason);
const validationError = 'AI_TypeValidationError';

function parseJSON(text?: string): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function property(value: unknown, name: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, name) : undefined;
}

function textChanges(entries: NonNullable<Evidence['probe']>['chat'][string]) {
  return entries.filter((entry, index) => entry.text !== (entries[index - 1]?.text ?? '')).length;
}

export function measure(evidence: Evidence) {
  const { probe, server } = evidence;
  const chat = probe?.chat.a ?? [];
  const object = probe?.objects.a ?? [];
  const peer = probe?.objects.b ?? [];
  const gets = server.filter(row => row.method === 'GET' && row.event === 'end');
  const posts = server.filter(row => row.method === 'POST' && row.event === 'end');
  const getAttempts = probe?.requests.filter(row => row.method === 'GET') ?? [];
  let active = 0;
  let peak = 0;
  for (const row of server) {
    if (row.method !== 'POST') continue;
    if (row.event === 'start') active++;
    if (row.event === 'end') active--;
    peak = Math.max(peak, active);
  }
  return {
    chat, object, peer, gets, posts, getAttempts, peak,
    finalChat: chat.at(-1),
    finalObject: object.at(-1),
    finalPeer: peer.at(-1),
    statuses: chat.filter((row, index) => row.status !== chat[index - 1]?.status).map(row => row.status),
    ready: chat.find((row, index) => row.status === 'ready' && index > 0 && chat[index - 1].status !== 'ready'),
    postDuration: posts[0] && posts[0].at - (server.find(row => row.id === posts[0].id && row.event === 'start')?.at ?? posts[0].at),
    commits: chat.length,
    textChanges: textChanges(chat),
  };
}

export function evaluate(id: CaseId, rows: Observations) {
  const evidence = rows[id];
  if (!evidence) return missing('缺少场景观测');
  if (evidence.failure) return missing(evidence.failure);
  if (evidence.timedOut) return missing('观测窗口内未取得最终状态');
  const { probe, before, settled, visibility, offline, samples, wire } = evidence;
  const m = measure(evidence);
  const { finalChat, finalObject, finalPeer, gets, getAttempts, posts, peak } = m;
  const [post] = posts;
  const beforeChat = before && 'text' in before ? before : undefined;
  const beforeObject = before && 'loading' in before ? before : undefined;
  const completeReply = chatPlan(id).chunks.join('');
  const full = finalChat?.status === 'ready' && finalChat.text === completeReply && finalChat.assistants === 1;
  const finishes = probe?.finishes ?? [];

  if (id === 'H5 wire Node') {
    if (wire?.length !== 2 || posts.length !== 2) return missing('缺少两份 Node HTTP 响应观测');
    return decide(wire.every((row, index) => row.status === 200 && row.text === posts[index].text) &&
      choiceResult.safeParse(parseJSON(wire[0].text)).success &&
      arrayResult.safeParse(parseJSON(wire[1].text)).success, '直接调用 POST 验证 SDK 输出的两种外层字段');
  }

  if (!probe) return missing('没有浏览器观测');
  switch (id) {
    case 'H1a':
    case 'H1b':
      if (!beforeChat || post?.aborted === undefined || post.sent === undefined ||
          post.total === undefined || !finalChat || !probe.lifecycle.includes('a:unmount')) {
        return missing('缺少导航前快照、卸载、POST 结束或返回后的状态');
      }
      return decide(beforeChat.status === 'streaming' && beforeChat.text.length > 0 &&
        beforeChat.text.length < completeReply.length && (id === 'H1a'
          ? post.aborted && post.sent < post.total
          : post.aborted === false && post.sent === post.total && full), '在流式中卸载并返回，核对中止、块数和返回状态');
    case 'H2 plain':
    case 'H2 throttle': {
      if (post?.total !== 50 || post.sent === undefined || !m.ready) return missing('缺少 50 块流或 ready 提交');
      if (id === 'H2 plain') return recorded('记录无节流的提交次数及 ready 时的文本长度');
      const baseline = rows['H2 plain'];
      if (!baseline || baseline.failure || !measure(baseline).ready) return missing('缺少无节流对照');
      return decide(m.commits <= Math.ceil(m.postDuration / 100) + 3 &&
        m.commits <= measure(baseline).commits * 0.65 &&
        m.ready.text === completeReply && post.sent === 50, '比较提交次数，检查第一次回到 ready 时的完整文本');
    }
    case 'H2 shared':
      if (!samples || samples.length < 2 || !m.chat.length || !probe.chat.b?.length) return missing('缺少同时采样或消费者的提交');
      return recorded(`同一时刻快照长度不同的样本 ${samples.filter(row => row.a !== row.b).length}/${samples.length}`);
    case 'H3a':
      if (!m.chat.length) return missing('缺少挂载状态');
      return decide(gets.length === 1 && getAttempts.length === 1 && gets[0].status === 204 &&
        !m.statuses.includes('submitted'), '挂载时 GET 及空续接期间的状态序列');
    case 'H3b':
      if (!getAttempts.length || !gets.length || !probe.lifecycle.length) return missing('缺少 StrictMode 生命周期或 GET 观测');
      return recorded('分别记录浏览器 fetch 尝试、服务端收到的 GET 和中止信号');
    case 'H3c':
    case 'H3c fixture':
    case 'H3e replay':
    case 'H3e append': {
      if (!settled || !beforeChat || !post || !finalChat || visibility?.join() !== 'hidden,visible' ||
          offline?.join() !== 'true,false' || evidence.navigatorOnline?.length !== 2 || !gets.length) return missing('缺少流中断、网络和可见性切换或 GET 对照');
      if (id.startsWith('H3e')) {
        return recorded(`续接 GET ${gets.length - 1} 次，断开时长度 ${settled.text.length}，最终长度 ${finalChat.text.length}，前缀保留 ${finalChat.text.startsWith(settled.text)}`);
      }
      return decide(settled.status === 'error' && evidence.getAttemptsBeforeVisible === 1 &&
        getAttempts.length === 2 && gets.length === 2 && gets[1].status === 200 && full,
        '断开后由 visibilitychange 触发一次续接，检查完整文本和助手消息数');
    }
    case 'H3d HTTP':
    case 'H3d ready':
      if (!settled || !post || !gets.length || visibility?.join() !== 'hidden,visible') return missing('缺少 POST 或可见性对照');
      return decide(gets.length === 1 && getAttempts.length === evidence.getAttemptsBeforeVisible && (id === 'H3d HTTP'
        ? post.status === 500 && settled.status === 'error'
        : post.status === 200 && settled.status === 'ready' && full), 'HTTP 500 或正常完成后无额外 GET');
    case 'H4a':
      if (!finalObject || !post) return missing('缺少 useObject 渲染或文本响应');
      return decide(typeof property(finalObject.object, 'value') === 'string' &&
        isDeepStrictEqual(finalObject.object, parseJSON(post.text)) && finalObject.error === undefined &&
        finishes.length === 1 && finishes[0].error === validationError && finishes[0].object === undefined,
      '部分对象照常渲染，最终 schema 错误只经 onFinish 交付');
    case 'H4b overlap':
    case 'H4b stop': {
      const first = posts.find(row => row.label === 'first');
      const second = posts.find(row => row.label === 'second');
      if (!beforeObject?.loading || first?.aborted === undefined || !second?.text || !finalObject) {
        return missing('缺少两项请求或替换前后的对象状态');
      }
      const firstFinished = finishes.some(row => property(row.object, 'label') === 'first');
      const secondFinished = finishes.some(row => property(row.object, 'label') === 'second');
      const match = isDeepStrictEqual(finalObject.object, parseJSON(second.text));
      return decide(match && secondFinished && (id === 'H4b overlap'
        ? first.aborted === false && peak === 2 && firstFinished
        : first.aborted === true && !firstFinished), '核对首请求 abort、服务端峰值、两次 onFinish 和最终对象');
    }
    case 'H4c': {
      if (!finalObject || !finalPeer || !post) return missing('缺少两个组件的快照和 POST');
      const loading = m.object.find(row => row.loading);
      const loaded = m.object.find(row => loading && row.at > loading.at && !row.loading);
      return decide(loading && loaded && m.peer.some(row => row.object !== undefined && row.at < loaded.at) &&
        m.peer.every(row => !row.loading) && item.safeParse(finalPeer.object).success &&
        isDeepStrictEqual(finalObject.object, finalPeer.object), '相同 id 共享流中 object，B 的 isLoading 始终为 false');
    }
    case 'H4d':
      if (!beforeObject?.loading || !finalObject || post?.aborted === undefined) return missing('缺少 stop 前后对象或服务端中止标志');
      return decide(beforeObject.object !== undefined && !finalObject.loading &&
        isDeepStrictEqual(beforeObject.object, finalObject.object) && post.aborted === true, 'stop 中止请求并保留已渲染的部分对象');
    case 'H5 choice enum':
    case 'H5 choice result':
    case 'H5 array': {
      const raw = wire?.[0];
      const rawServer = posts.find(row => row.label === 'raw');
      if (!raw || !rawServer || !finalObject || !post) return missing('缺少浏览器 fetch、服务端文本或 hook 快照');
      const schema = id === 'H5 array' ? arrayResult : choiceResult;
      const sameWire = raw.status === 200 && rawServer.text === raw.text &&
        schema.safeParse(parseJSON(raw.text)).success && schema.safeParse(parseJSON(post.text)).success &&
        isDeepStrictEqual(finalObject.object, parseJSON(post.text));
      return decide(sameWire && finishes.length === 1 && (id === 'H5 choice enum'
        ? finishes[0].error === validationError && m.object.every(row => property(row.object, 'enum') === undefined)
        : finishes[0].error === undefined && isDeepStrictEqual(finishes[0].object, finalObject.object)),
      '浏览器 fetch 与服务端原文一致，检查外层字段和客户端校验');
    }
    case 'H6a':
      if (!probe.lifecycle.includes('a:unmount')) return missing('缺少内部实例所属组件的卸载观测');
      return decide(probe.close === 0, '组件卸载后的 close 次数');
    case 'H6b':
      if (!probe.disposed) return missing('缺少 dispose 完成观测');
      return decide(probe.close === 1, '外部 Chat dispose 完成后的 close 次数');
  }
}
