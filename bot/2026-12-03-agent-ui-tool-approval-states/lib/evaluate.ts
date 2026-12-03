import { isDeepStrictEqual } from 'node:util';
import { adjacency, requests, shape, states, type CaseName, type EvidenceFile } from './evidence';
import { calls, toolOutputs } from './scenarios';

type Conclusion = '支持' | '不支持' | '记录' | '无法运行';
type Row = { conclusion: Conclusion; metrics: object };
const verdict = (supports: boolean): Conclusion => supports ? '支持' : '不支持';
const zero = { calls: 0, requests: 0, responses: 0, results: 0 };

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error('缺少 ' + label);
  return value;
}

export function evaluate(file: EvidenceFile) {
  const rows: Record<string, Row> = {};
  function row(id: string, measure: () => Row) {
    try {
      rows[id] = measure();
    } catch (error) {
      rows[id] = { conclusion: '无法运行', metrics: { error: String(error) } };
    }
  }

  function get(name: CaseName, minimumPosts: number) {
    const run = file.cases[name];
    const scenario = name === 'auto50' ? 'auto' : name;
    const posts = requests(run);
    if (posts.length < minimumPosts || run.server.some(event =>
      event.scenario !== scenario || !posts.some(post => post.request.requestId === event.requestId))) {
      throw new Error('请求证据不完整 ' + name);
    }
    for (const post of posts) {
      for (const tool of calls[scenario]) required(post.counts[tool], 'execute ' + tool);
      if (scenario !== 'race' && (!post.converted || (!post.prompts.length && !post.errors.length))) {
        throw new Error('缺少模型调用或错误证据 ' + name);
      }
    }
    const check = (key: string) => required(run.checkpoints[key], key);
    const at = (key: string) => required(run.commits[check(key)], 'commit ' + key);
    const dom = (key: string) => required(run.dom[key], 'DOM ' + key);
    const total = (tool: string) => posts.reduce((sum, post) => sum + (post.counts[tool] ?? 0), 0);
    return { run, posts, check, at, dom, total, final: run.commits.at(-1)! };
  }
  const tool = (snapshot: ReturnType<typeof get>['final'], name: string) =>
    snapshot.tools.find(part => part.name === name);

  row('H1', () => {
    const runs = (['auto', 'auto50'] as const).map(name => {
      const { run, final, total } = get(name, 1);
      const tools = ['policyAllow', 'policyDeny'].map(name => ({
        name,
        pendingCommits: run.commits.filter(commit => {
          const part = tool(commit, name);
          return part?.state === 'approval-requested' && part.automatic === true;
        }).length,
        final: tool(final, name) ?? null,
        execute: total(name),
      }));
      return { throttle: name === 'auto50' ? 50 : null, commits: run.commits.length, tools };
    });
    const chunks = adjacency(file.wire);
    if (!file.wire.some(chunk => chunk.type === 'finish') ||
        !file.wireRun.server.some(event => event.event === 'end')) {
      throw new Error('缺少完整 UI 流');
    }
    return { conclusion: '记录', metrics: { runs, chunks } };
  });
  row('H2', () => {
    const { run, posts, dom } = get('race', 1);
    const sequence = run.commits.flatMap(commit => {
      const part = tool(commit, 'raceTool');
      return part ? [{ state: part.state, approved: part.approved ?? null, automatic: part.automatic ?? null }] : [];
    });
    const local = sequence.findIndex(part => part.state === 'approval-responded' && part.approved === false);
    const final = sequence.at(-1);
    const rejectVisible = dom('raceReject');
    return {
      conclusion: verdict(rejectVisible && local >= 0 && final?.state === 'output-available' && final.approved === true),
      metrics: { rejectVisible, posts: posts.length, sequence },
    };
  });
  row('H3', () => {
    const { posts, at, dom } = get('stale', 2);
    const prompt = shape(required(posts[1].prompts[0], '第二轮 mock prompt'));
    const execute = posts.slice(0, 2).reduce((sum, post) => sum + post.counts.deleteAsset, 0);
    const oldState = tool(at('second'), 'deleteAsset')?.state ?? null;
    const approveVisible = dom('staleApprove');
    return {
      conclusion: verdict(isDeepStrictEqual(prompt, zero) && execute === 0 &&
        approveVisible && oldState === 'approval-requested'),
      metrics: { prompt, execute, approveVisible, oldState },
    };
  });
  row('H4', () => {
    const { posts, total, at, check } = get('stale', 3);
    const postsAfterOldApproval = check('postsAfterOldApproval');
    // Identify the third user turn independently of any unexpected automatic POST.
    const third = required(posts.find(({ request }) => request.messages.at(-1)?.parts.some(
      part => part.type === 'text' && part.text === 'Third user turn, after the old approval',
    )), '第三轮用户请求');
    const old = tool(at('oldApproval'), 'deleteAsset');
    return { conclusion: '记录', metrics: {
      state: old?.state ?? null, approved: old?.approved ?? null,
      newPosts: postsAfterOldApproval - 2, posts: posts.length, execute: total('deleteAsset'),
      converted: shape(third.converted), mockCalls: third.prompts.length,
      mockPrompt: third.prompts.length ? shape(third.prompts[0]) : null, errors: third.errors,
    } };
  });
  row('H5', () => {
    const group = (name: 'manual' | 'resume') => {
      const { posts, total, final } = get(name, 1);
      return { posts: posts.length, execute: total('deleteAsset'), state: tool(final, 'deleteAsset')?.state ?? null };
    };
    const manual = group('manual');
    const resume = group('resume');
    const expected = manual.posts === 1 && manual.execute === 0 && manual.state === 'approval-responded' &&
      resume.posts === 2 && resume.execute === 1 && resume.state === 'output-available';
    return { conclusion: verdict(expected), metrics: { manual, resume } };
  });
  row('H6', () => {
    const group = (name: 'mixed' | 'batch') => {
      const { posts, at, final, check } = get(name, 1);
      return {
        first: at('first').tools.map(({ name, state }) => ({ name, state })),
        posts: posts.length, counts: posts.map(post => post.counts),
        final: final.tools.map(({ name, state }) => ({ name, state })),
        ...(name === 'batch' ? {
          postsAfterFirstApproval: check('postsAfterFirstApproval'),
          afterFirstApproval: at('firstApproval').tools.map(({ name, state }) => ({ name, state })),
        } : {}),
      };
    };
    const mixed = group('mixed');
    const batch = group('batch');
    const expected = mixed.posts === 2 && mixed.counts[0].lookup === 1 && mixed.counts[1].lookup === 0 &&
      mixed.counts[0].deleteAsset === 0 && mixed.counts[1].deleteAsset === 1 &&
      mixed.first.some(part => part.name === 'lookup' && part.state === 'output-available') &&
      mixed.first.some(part => part.name === 'deleteAsset' && part.state === 'approval-requested') &&
      batch.posts === 2 && batch.postsAfterFirstApproval === 1 &&
      batch.first.filter(part => part.state === 'approval-requested').length === 2 &&
      batch.afterFirstApproval?.some(part => part.name === 'deleteAsset' && part.state === 'approval-responded') &&
      batch.afterFirstApproval?.some(part => part.name === 'archiveAsset' && part.state === 'approval-requested') &&
      ['deleteAsset', 'archiveAsset'].every(name => batch.counts[0][name] === 0 && batch.counts[1][name] === 1) &&
      [mixed, batch].every(group => group.final.length === 2 &&
        group.final.every(part => part.state === 'output-available'));
    return { conclusion: verdict(Boolean(expected)), metrics: { mixed, batch } };
  });
  row('H7', () => {
    const { final, dom, total } = get('outputs', 1);
    const outputs = (['zero', 'bool', 'empty', 'object'] as const).map(name => ({
      name, output: required(tool(final, name)?.output, name + ' output'),
      result: dom(name), execute: total(name),
    }));
    return {
      conclusion: verdict(outputs.every(entry => entry.execute === 1 &&
        isDeepStrictEqual(entry.output, toolOutputs[entry.name]) && entry.result === (entry.name === 'object'))),
      metrics: { outputs },
    };
  });
  row('H8', () => ({
    conclusion: verdict(isDeepStrictEqual(file.declaredStates, [...states])),
    metrics: { typecheck: file.typecheck, states: file.declaredStates },
  }));
  return rows;
}
