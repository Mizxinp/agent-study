import { isDeepStrictEqual } from 'node:util';
import type { Evidence, EvidenceFile, Part } from './evidence';
import { prefix, suffix, type Scenario } from './scenarios';

type Conclusion = '支持' | '不支持' | '记录' | '无法运行';
type Row = { conclusion: Conclusion; metrics: object };
const verdict = (pass: boolean, metrics: object): Row => ({ conclusion: pass ? '支持' : '不支持', metrics });
const record = (metrics: object): Row => ({ conclusion: '记录', metrics });

function requireEvidence(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}
const assistant = (messages: Evidence['browser']['commits'][number]['messages']) =>
  messages.filter(message => message.role === 'assistant');
const final = (run: Evidence) => run.browser.commits.at(-1)!;
const parts = (run: Evidence) => assistant(final(run).messages).at(-1)?.parts ?? [];
const end = (run: Evidence) => run.server.filter(row => row.event === 'end').at(-1)!.responseMessage;
const find = (parts: Part[], type: string) => parts.filter(part => part.type === type);
const step = (data: unknown) => (data as { step?: unknown } | undefined)?.step;
const simpleParts = (parts: Part[]) => parts.map(({ type, id, data, state, text }) => ({ type, id, data, state, text }));

function timing(run: Evidence, settings: EvidenceFile['fixtureTiming']) {
  const samples = run.browser.samples;
  const reload = run.reload;
  requireEvidence(reload && samples.length > 10, '缺少 Reasoning 采样或刷新证据');
  const commits = run.browser.commits;
  const transitions = commits.filter((commit, index) =>
    commit.reasoningStreaming !== (commits[index - 1]?.reasoningStreaming ?? false),
  );
  const origin = transitions[0]?.ms ?? commits[0].ms;
  const relative = (ms: number) => Math.round(ms - origin);
  const windows = transitions.filter(commit => commit.reasoningStreaming).map(start => {
    const stop = transitions.find(commit => commit.ms > start.ms && !commit.reasoningStreaming);
    return { startMs: relative(start.ms), endMs: stop ? relative(stop.ms) : null,
      durationMs: stop ? Math.round(stop.ms - start.ms) : null };
  });
  const openTransitions = samples.filter((sample, index) => sample.isOpen !== null
    && sample.isOpen !== samples[index - 1]?.isOpen).map(sample => ({
    ms: relative(sample.ms), isOpen: sample.isOpen, trigger: sample.trigger,
  }));
  const firstClose = openTransitions.find(transition => transition.isOpen === false
    && transition.ms < (windows[1]?.startMs ?? Infinity));
  const firstCloseDelayMs = firstClose && windows[0]?.endMs != null ? firstClose.ms - windows[0].endMs : null;
  const reopened = firstClose != null && openTransitions.some(transition =>
    transition.isOpen && transition.ms >= firstClose.ms && transition.ms >= (windows[1]?.startMs ?? Infinity)
    && transition.ms <= (windows[1]?.endMs ?? -Infinity));
  const last = samples.at(-1)!;
  const duration = Number(last.trigger?.match(/^Thought for (\d+) seconds$/)?.[1]) || null;
  const mismatch: Array<{ part: number; state: string; isStreaming: boolean; fromMs: number; toMs: number }> = [];
  const active = new Map<number, typeof mismatch[number]>();
  for (const commit of commits) {
    const states = (assistant(commit.messages).at(-1)?.parts ?? []).filter(part => part.type === 'reasoning');
    states.forEach(({ state }, part) => {
      const period = active.get(part);
      if (period && (period.state !== state || period.isStreaming !== commit.reasoningStreaming)) {
        period.toMs = relative(commit.ms);
        active.delete(part);
      }
      if (state && (state === 'streaming') !== commit.reasoningStreaming && !active.has(part)) {
        const next = { part: part + 1, state, isStreaming: commit.reasoningStreaming,
          fromMs: relative(commit.ms), toMs: relative(last.ms) };
        active.set(part, next);
        mismatch.push(next);
      }
    });
  }
  const toolStart = run.server.find(row => row.event === 'tool-start');
  const toolEnd = run.server.find(row => row.event === 'tool-end');
  requireEvidence(toolStart && toolEnd, '缺少服务端工具起止记录');
  const validReload = reload.browser.commits.at(-1)?.messages.some(message => message.id === end(run).id);
  const secondDuration = windows[1]?.durationMs;
  const secondEnd = windows[1]?.endMs;
  const finalClose = secondEnd == null ? undefined : openTransitions.find(transition =>
    !transition.isOpen && transition.ms >= secondEnd);
  const metrics = {
    windows, toolMs: toolEnd.time - toolStart.time, openTransitions, firstCloseDelayMs, reopened,
    finalCloseDelayMs: finalClose && secondEnd != null ? finalClose.ms - secondEnd : null,
    finalOpen: last.isOpen, finalTrigger: last.trigger, duration, reloadTrigger: reload.trigger,
    sampleCount: samples.length, mismatch,
    firstGapMs: windows[0]?.endMs != null && windows[1] ? windows[1].startMs - windows[0].endMs : null,
    triggerTransitions: samples.filter((sample, index) => sample.trigger
      && sample.trigger !== samples[index - 1]?.trigger).map(sample => ({
      ms: relative(sample.ms), trigger: sample.trigger,
    })),
  };
  return verdict(windows.length === 2 && firstCloseDelayMs != null && Math.abs(firstCloseDelayMs - settings.expectedCloseMs) <= settings.closeToleranceMs
    && reopened && last.isOpen === true && duration === 1 && secondDuration != null
    && duration === Math.ceil(secondDuration / 1000) && validReload === true
    && reload.trigger === 'Thought for a few seconds', metrics);
}

export function evaluate(file: EvidenceFile): Record<string, Row> {
  const run = (name: Scenario) => {
    const evidence = file.cases[name];
    requireEvidence(evidence, '缺少场景 ' + name);
    requireEvidence(evidence.server.every(row => row.scenario === name), name + ' 服务端场景不一致');
    const requests = evidence.server.filter(row => row.event === 'request');
    const ends = evidence.server.filter(row => row.event === 'end');
    requireEvidence(requests.length === evidence.posts && ends.length === evidence.posts
      && new Set(requests.map(row => row.requestId)).size === evidence.posts
      && new Set(ends.map(row => row.requestId)).size === evidence.posts
      && ends.every(row => requests.some(request => request.requestId === row.requestId)),
    name + ' POST、请求摘要和 onEnd 记录不一致');
    requireEvidence(evidence.checkpoints.every(index => evidence.browser.commits[index])
      && ['ready', 'error'].includes(final(evidence).status), name + ' 缺少请求结束快照');
    return evidence;
  };
  const check = (evaluateRow: () => Row): Row => {
    try {
      return evaluateRow();
    } catch (error) {
      return { conclusion: '无法运行', metrics: { error: String(error) } };
    }
  };
  const modelHistory = (scenario: Scenario) => {
    const evidence = run(scenario);
    const prompts = evidence.server.filter(row => row.event === 'prompt');
    requireEvidence(prompts.length === 2 && evidence.posts === 2, scenario + ' 缺少两轮 mock prompt');
    const content = prompts[1].prompt.filter(turn => turn.role === 'assistant').map(turn =>
      typeof turn.content === 'string' ? [{ type: 'text', text: turn.content }] : turn.content);
    requireEvidence(content.length, scenario + ' 缺少第二轮 assistant content');
    return content;
  };

  return {
    H1: check(() => {
      const evidence = run('reconcile');
      const finalParts = parts(evidence);
      const states = evidence.browser.commits.flatMap(commit => assistant(commit.messages).map(message => message.parts));
      const updates = states.flatMap(state => find(state, 'data-progress').map(part => part.data));
      const sequence = evidence.browser.data.filter(part => part.type === 'data-progress').map(part => part.data);
      const progress = find(finalParts, 'data-progress');
      const positions = states.filter(state => state.some(part => part.type === 'text')).map(state => ({
        progress: state.findIndex(part => part.type === 'data-progress'),
        text: state.findIndex(part => part.type === 'text'),
      }));
      const logs = find(finalParts, 'data-log').length;
      const sameId = finalParts.filter(part => part.id === 'p1');
      const replaced = updates.some(data => isDeepStrictEqual(data, { step: 2 }));
      return verdict(progress.length === 1 && states.every(state => find(state, 'data-progress').length <= 1)
        && positions.length > 0 && positions.every(position => position.progress >= 0 && position.progress < position.text)
        && replaced && isDeepStrictEqual(sequence, [{ step: 1, total: 3, label: '检索' }, { step: 2 }, { step: 3, label: '完成' }])
        && logs === 3 && sameId.length === 2 && find(sameId, 'data-other').length === 1
        && isDeepStrictEqual(progress[0].data, { step: 3, label: '完成' }),
      { progressCount: progress.length, sequence, replaced, logs, sameIdTypes: sameId.map(part => part.type),
        final: progress[0]?.data, comparedPositions: positions.length, progressIndex: finalParts.indexOf(progress[0]),
        textIndex: finalParts.findIndex(part => part.type === 'text') });
    }),
    H2: check(() => {
      const evidence = run('transient');
      const reload = evidence.reload;
      requireEvidence(reload, '缺少 transient 刷新证据');
      const callbacks = evidence.browser.data.filter(part => part.type === 'data-notice').length;
      const notices = (browser: Evidence['browser']) => browser.commits.flatMap(commit =>
        commit.messages.flatMap(message => find(message.parts, 'data-notice'))).length;
      const metrics = { callbacks, committed: notices(evidence.browser),
        persisted: find(end(evidence).parts, 'data-notice').length, afterReload: notices(reload.browser),
        visibleAfterReload: reload.noticesVisible,
        restoredAssistant: reload.browser.commits.at(-1)?.messages.some(message => message.id === end(evidence).id) };
      return verdict(callbacks === 5 && metrics.committed === 0 && metrics.persisted === 0 && metrics.afterReload === 0
        && metrics.visibleAfterReload === 0 && metrics.restoredAssistant === true, metrics);
    }),
    H3: check(() => record(Object.fromEntries((['unthrottled', 'throttled'] as const).map(name => {
      const evidence = run(name);
      const data = evidence.browser.data.filter(part => part.type === 'data-progress');
      const latest = step(find(parts(evidence), 'data-progress')[0]?.data);
      return [name, { callbacks: data.length, commitsWithProgress: evidence.browser.commits.filter(commit =>
        commit.messages.some(message => find(message.parts, 'data-progress').length)).length,
        finalStep: latest ?? null, lastCallbackStep: step(data.at(-1)?.data) ?? null }];
    })))),
    H4: check(() => {
      const metrics = (['invalid-progress', 'invalid-notice'] as const).map(name => {
        const evidence = run(name);
        const last = final(evidence);
        const [error] = evidence.browser.errors;
        const displayed = assistant(error?.displayed ?? []).at(-1)?.parts ?? [];
        return { scenario: name, status: last.status, errors: evidence.browser.errors.length, name: error?.name ?? null,
          message: error?.message ?? null, field: error?.message.match(/message\.parts\[\d+\]\.data/)?.[0] ?? null,
          alreadyDisplayed: simpleParts(displayed), prefixVisible: displayed.some(part => part.text?.includes(prefix)),
          suffixVisible: evidence.browser.commits.some(commit =>
            assistant(commit.messages).some(message => message.parts.some(part => part.text?.includes(suffix)))) };
      });
      return verdict(metrics.every(metric => metric.status === 'error' && metric.errors === 1
        && /^(AI_)?TypeValidationError$/.test(metric.name ?? '') && metric.field
        && metric.prefixVisible && !metric.suffixVisible), metrics);
    }),
    H5: check(() => {
      const late = run('late');
      const weather = run('weather');
      const lateAttempt = late.server.find(row => row.event === 'late-write');
      const wire = weather.server.filter(row => row.event === 'wire').map(row => row.chunk);
      const lateWire = late.server.filter(row => row.event === 'wire').map(row => row.chunk);
      requireEvidence(lateAttempt && wire.length && lateWire.length, '缺少迟到写入或 UI 流记录');
      const finishIndex = wire.findIndex(chunk => chunk.type === 'finish');
      const isSunny = (part: Part) => part.type === 'data-weather' && isDeepStrictEqual(part.data, { status: 'sunny' });
      const updateIndex = wire.findIndex(isSunny);
      const metrics = {
        lateThrew: lateAttempt.threw, lateAfterEnd: late.server.indexOf(lateAttempt) > late.server.findIndex(row => row.event === 'end'),
        lateInWire: find(lateWire, 'data-late').length,
        lateCallbacks: find(late.browser.data, 'data-late').length, lateInBrowser: find(parts(late), 'data-late').length,
        latePersisted: find(end(late).parts, 'data-late').length,
        weatherFinishIndex: finishIndex, weatherUpdateIndex: updateIndex,
        weatherOffset: updateIndex >= 0 && finishIndex >= 0 ? updateIndex - finishIndex : null,
        weatherInBrowser: find(parts(weather), 'data-weather').map(part => part.data),
        weatherPersisted: find(end(weather).parts, 'data-weather').map(part => part.data),
      };
      return verdict(!metrics.lateThrew && metrics.lateAfterEnd && metrics.lateInWire === 0 && metrics.lateCallbacks === 0
        && metrics.lateInBrowser === 0 && metrics.latePersisted === 0 && (metrics.weatherOffset ?? 0) > 0
        && metrics.weatherInBrowser.length === 1 && parts(weather).some(isSunny)
        && metrics.weatherPersisted.length === 1 && end(weather).parts.some(isSunny), metrics);
    }),
    H6: check(() => {
      const defaults = modelHistory('default-prompt');
      const converted = modelHistory('converted-prompt');
      const markers = (content: typeof defaults) => content.flat().filter(item => item.type === 'text'
        && typeof item.text === 'string' && item.text.includes('[进度]')).length;
      const defaultMarkers = markers(defaults);
      const convertedMarkers = markers(converted);
      return verdict(defaultMarkers === 0 && convertedMarkers > 0
        && converted.flat().some(item => item.text === '[进度] {"step":2}'),
      { defaultMarkers, convertedMarkers, defaults, converted });
    }),
    H7: check(() => {
      const evidence = run('continuation');
      const observed = evidence.browser.commits[evidence.checkpoints[0]];
      const afterAuto = assistant(observed.messages);
      const afterSecond = assistant(final(evidence).messages);
      const forTurn = (turns: typeof afterAuto) => turns.map(message => ({
        id: message.id, progress: find(message.parts, 'data-progress').filter(part => part.id === 'p1').map(part => part.data),
      }));
      const requests = evidence.server.filter(row => row.event === 'request');
      const ends = evidence.server.filter(row => row.event === 'end');
      const firstPhase = find(ends[0].responseMessage.parts, 'data-progress').map(part => part.data);
      const auto = forTurn(afterAuto);
      const next = forTurn(afterSecond);
      const matchesExpected = evidence.posts === 3 && ends[1]?.isContinuation === true && auto.length === 1 && next.length === 2
        && isDeepStrictEqual(firstPhase, [{ phase: '调用前' }])
        && isDeepStrictEqual(auto[0].progress, [{ phase: '续发后' }]) && isDeepStrictEqual(auto[0], next[0])
        && next[0].id !== next[1].id && isDeepStrictEqual(next[1].progress, [{ phase: '新一轮' }]);
      const metrics = { posts: evidence.posts, continuationPosts: requests.filter(row => row.messages.at(-1)?.role === 'assistant').length,
        continued: ends[1]?.isContinuation, firstPhase, afterAuto: auto, afterNewUser: next,
        matchesExpected };
      return matchesExpected ? record(metrics) : verdict(false, metrics);
    }),
    H8: check(() => timing(run('reasoning'), file.fixtureTiming)),
    H9: check(() => {
      const evidence = run('persist');
      const original = evidence.server.filter(row => row.event === 'end')[0].responseMessage;
      const progress = find(original.parts, 'data-progress').map(part => part.data);
      const notices = find(original.parts, 'data-notice').length;
      const metadata = find(original.parts, 'reasoning')[0]?.providerMetadata;
      const conversion = evidence.server.filter(row => row.event === 'converted')[1];
      requireEvidence(conversion, '缺少 H9 第二轮 convertToModelMessages 输出');
      const reasoning = conversion.messages.filter(message => message.role === 'assistant').flatMap(message =>
        typeof message.content === 'string' ? [] : message.content).find(part => part.type === 'reasoning');
      const options = reasoning?.providerOptions;
      const mockOptions = modelHistory('persist').flat().find(part => part.type === 'reasoning')?.providerOptions;
      const signature = { test: { signature: 'x' } };
      return verdict(isDeepStrictEqual(progress, [{ step: 2 }]) && notices === 0
        && isDeepStrictEqual(metadata, signature) && isDeepStrictEqual(options, signature),
      { progress, notices, providerMetadata: metadata ?? null, providerOptions: options ?? null, mockProviderOptions: mockOptions ?? null });
    }),
  };
}
