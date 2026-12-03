import { readFileSync, writeFileSync } from 'node:fs';
import { evidenceFile } from '../lib/evidence';
import { evaluate } from '../lib/evaluate';

try {
  const observations = evidenceFile.parse(JSON.parse(readFileSync('results/observations.json', 'utf8')));
  const rows = evaluate(observations);
  writeFileSync('results/summary.json', JSON.stringify(rows, null, 2) + '\n');
  console.table(Object.entries(rows).map(([hypothesis, row]) => ({ hypothesis, conclusion: row.conclusion })));
  for (const [id, row] of Object.entries(rows)) {
    if (row.conclusion === '无法运行') {
      console.error(id, '无法运行', row.metrics);
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error('无法运行，观测文件缺失或损坏', error);
  process.exitCode = 1;
}
