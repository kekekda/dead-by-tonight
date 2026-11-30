import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { cyclingProvider, pickRisk } from './fake-provider.mjs';

async function runOnce(rngSeed, limit) {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: rngSeed });
  await e.start('测试种子：只有一条走廊');
  let guard = 0;
  while (!e.getState().ended && guard < (limit || 200)) {
    await e.step('random');
    guard += 1;
  }
  return e.getState();
}

test('战报含种子、回合数与逐回合表格，且不含密钥', async () => {
  const s = await runOnce(51, 30);
  const md = HBJ.toMarkdown(s);
  assert.ok(md.includes(s.seed), '战报应含种子');
  assert.ok(/\| 回合 \| 选择 \|/.test(md), '战报应有表格');
  const rows = md.split('\n').filter((l) => /^\| \d+ \|/.test(l));
  assert.equal(rows.length, s.log.length, '表格行数应等于掷骰记录数');
  assert.ok(!/sk-[A-Za-z0-9_\-]{8,}/.test(md));
  assert.ok(md.includes('内容由 AI 实时生成'));
});

test('终局战报含死因一行', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 52 });
  await e.start('测试种子：只有一条走廊');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.hp = 1;
  snap.cards = [];
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 30, damage: 30, wonCard: false };
  e.restore(snap);
  await e.step(idx);
  const md = HBJ.toMarkdown(e.getState());
  assert.ok(md.includes('死因：第 1 回合选择'));
  assert.ok(md.includes('致命档'));
});

test('分享文本含书名、种子与回合数', async () => {
  const s = await runOnce(53, 25);
  const text = HBJ.shareText(s);
  assert.ok(text.includes('活不过今晚'));
  assert.ok(text.includes(s.seed));
  assert.ok(text.includes(String(s.log.length)));
  assert.ok(text.includes('相近但不相同'));
});

test('stamp 生成 8 位日期-4 位时刻', () => {
  assert.match(HBJ.stamp('2026-11-29T12:34:00Z'), /^\d{8}-\d{4}$/);
});

test('extractNarration 能从流式碎片里还原正文', () => {
  assert.equal(HBJ.extractNarration('{"narration":"你走进'), '你走进');
  assert.equal(HBJ.extractNarration('{"a":1,"narration":"你好\\n世界","scene":"走廊"}'), '你好\n世界');
  assert.equal(HBJ.extractNarration('还没开始'), '');
});
