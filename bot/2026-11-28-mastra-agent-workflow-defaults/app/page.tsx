'use client';

import { useActionState } from 'react';
import { advance } from './actions';

export default function Page() {
  const [state, action, submitting] = useActionState(advance, {
    status: '未发起',
    counter: 0,
    ledger: [],
  });
  return (
    <main style={{ maxWidth: 640, margin: '3rem auto', padding: '0 1rem', fontFamily: 'system-ui' }}>
      <h1>Mastra 工作流审批</h1>
      <form action={action}>
        <button disabled={submitting}>{state.runId ? '批准并恢复' : '发起审批'}</button>
      </form>
      <dl aria-live="polite">
        <dt>工作流状态</dt><dd>{state.status}</dd>
        <dt>进入 execute 次数</dt><dd>{state.counter}</dd>
        <dt>写入账本次数</dt><dd>{state.ledger.length}</dd>
      </dl>
      {state.error && <p role="alert">{state.error}</p>}
    </main>
  );
}
