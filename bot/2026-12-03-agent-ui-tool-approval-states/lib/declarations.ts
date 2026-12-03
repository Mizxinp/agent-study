import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function declaredToolStates() {
  const directory = 'node_modules/ai/dist';
  for (const name of readdirSync(directory).filter(name => name.endsWith('.d.ts'))) {
    const source = readFileSync(join(directory, name), 'utf8');
    const invocation = source.match(/type UIToolInvocation<[^]*?(?=type ToolUIPart<)/)?.[0];
    if (!invocation) continue;
    return Array.from(invocation.matchAll(/\bstate: '([^']+)'/g), match => match[1]);
  }
  throw new Error('找不到 ai 的 ToolUIPart 联合类型声明');
}
