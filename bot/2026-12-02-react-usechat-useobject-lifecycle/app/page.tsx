import { readFileSync } from 'node:fs';
import Link from 'next/link';
import { scenarios } from '../lib/fixtures';

export const dynamic = 'force-dynamic';

export default function Home() {
  let summary = '运行 pnpm analyze 后刷新以展示结论。';
  try {
    summary = readFileSync('results/summary.json', 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return <>
    <h1>AI SDK React 生命周期实验</h1>
    <ul>{scenarios.map(name => <li key={name}>
      <Link prefetch={false} href={'/lab/' + encodeURIComponent(name) + '/a'}>{name}</Link>
    </li>)}</ul>
    <pre>{summary}</pre>
  </>;
}
