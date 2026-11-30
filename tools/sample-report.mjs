/* tools/sample-report.mjs —— 真实对局正文的批量回放报告
 *
 *   node tools/sample-report.mjs --dir dist/1
 *
 * 做三件事（纯本地、零模型）：
 *   ① 逐文件跑 noai 短文本档案，给分数与病灶；
 *   ② 跨文件统计重复短语（4–10 字），找出模型真正的「宠物动作」；
 *   ③ 找截断痕迹（连续句号、未闭合引号）——那是 trimNarration 的锅，不是模型的锅。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import NOAI from '../noai-lite.js';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const dir = arg('--dir', 'dist');
const files = readdirSync(dir).filter((f) => f.endsWith('.txt'));

/** 去掉回合标记与标题行，只留正文 */
function prose(text) {
  return text
    .split('\n')
    .filter((l) => !/^=== 第 .* 回合 ===$/.test(l.trim()) && !l.trim().startsWith('#'))
    .join('\n');
}

const all = [];
console.log('=== 逐文件打分（短文本档案）===');
files.forEach((f) => {
  const text = prose(readFileSync(join(dir, f), 'utf8'));
  const rev = NOAI.review(text, { recent: [] });
  const turns = (text.match(/=== 第/g) || []).length;
  console.log(f + '  ' + rev.chars + ' 字 · AI味 ' + rev.score + '（' + rev.level + '）· 分维 ' +
    JSON.stringify(rev.dims));
  if (rev.issues.length) rev.issues.slice(0, 3).forEach((t) => console.log('   - ' + t));
  all.push(text);
});

/* ---------------- 跨文件重复短语 ---------------- */
const merged = all.join('\n');
const counts = new Map();
for (let n = 4; n <= 10; n += 1) {
  for (let i = 0; i + n <= merged.length; i += 1) {
    const g = merged.slice(i, i + n);
    if (!/^[\u4e00-\u9fa5]+$/.test(g)) continue;
    counts.set(g, (counts.get(g) || 0) + 1);
  }
}
const repeated = [...counts.entries()].filter(([, c]) => c >= 3);
// 去掉被更长短语覆盖的短片段
const kept = [];
repeated.sort((a, b) => b[0].length - a[0].length || b[1] - a[1]);
repeated.forEach(([term, count]) => {
  if (kept.some(([t]) => t.includes(term))) return;
  kept.push([term, count]);
});

console.log('\n=== 反复出现的短语（≥3 次，已去重）===');
kept.slice(0, 20).forEach(([term, count]) => console.log('  ' + String(count).padStart(2) + '×  ' + term));

/* ---------------- 截断痕迹 ---------------- */
console.log('\n=== 截断/拼接痕迹 ===');
let bad = 0;
files.forEach((f) => {
  const text = prose(readFileSync(join(dir, f), 'utf8'));
  const doubleStop = (text.match(/。{2,}/g) || []).length;
  const lines = text.split('\n').filter(Boolean);
  const unclosed = lines.filter((l) => (l.match(/[“「]/g) || []).length !== (l.match(/[”」]/g) || []).length).length;
  if (doubleStop || unclosed) {
    bad += 1;
    console.log('  ' + f + '：连续句号 ' + doubleStop + ' 处，引号不配对的行 ' + unclosed + ' 行');
  }
});
if (!bad) console.log('  无');

console.log('\n=== 汇总 ===');
console.log('文件 ' + files.length + ' 份，正文合计 ' + merged.replace(/\s/g, '').length + ' 字，' +
  '重复短语 ' + kept.length + ' 条');
