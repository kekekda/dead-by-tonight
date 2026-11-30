import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { cyclingProvider, turnJson, pickRisk } from './fake-provider.mjs';

const low = () => 0;
const high = () => 0.9999999;

test('伤害骰区间端点', () => {
  assert.equal(HBJ.rollFor('safe', low), 0);
  assert.equal(HBJ.rollFor('safe', high), 5);
  assert.equal(HBJ.rollFor('risky', low), 5);
  assert.equal(HBJ.rollFor('risky', high), 20);
  assert.equal(HBJ.rollFor('deadly', low), 20);
  assert.equal(HBJ.rollFor('deadly', high), 45);
});

test('危险度增量：安全 +5 / 冒险 +1 / 致命 0', () => {
  assert.equal(HBJ.RISK.safe.dangerStep, 5);
  assert.equal(HBJ.RISK.risky.dangerStep, 1);
  assert.equal(HBJ.RISK.deadly.dangerStep, 0);
});

test('伤害倍率公式与回合 81 起的三倍保险', () => {
  const d = HBJ.LIMITS.dangerDivisor;
  assert.equal(HBJ.damageFor(10, 0, 1), 10);
  assert.equal(HBJ.damageFor(10, d, 1), 20);
  assert.equal(HBJ.damageFor(10, d * 2, 1), 30);
  assert.equal(HBJ.damageFor(10, 0, 81), 30);
  assert.equal(HBJ.damageFor(0, 300, 99), 0);
});

test('生命归零且无底牌 → 终局，死因四要素齐全', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 11 });
  await e.start('测试种子：一条永远走不完的走廊');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.hp = 1;
  snap.cards = [];
  // 注入一枚已掷好的骰子：让这条路径确定性地必死（也顺带验证待定骰的复用）
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 30, damage: 30, wonCard: false };
  e.restore(snap);
  const r = await e.step(idx);
  assert.ok(r.ending);
  assert.equal(r.ending.turn, 1);
  assert.equal(r.ending.riskZh, '致命');
  assert.equal(r.ending.roll, 30);
  assert.equal(r.ending.damage, 30);
  assert.equal(r.ending.hpBefore, 1);
  assert.ok(e.getState().ended);
});

test('生命归零但持有底牌 → 不终局、生命 1、底牌减一', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 11 });
  await e.start('测试种子：一条永远走不完的走廊');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.hp = 1;
  snap.cards = [{ name: '褪色的平安符', note: '替你挡过一次' }];
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 30, damage: 30, wonCard: false };
  e.restore(snap);
  const r = await e.step(idx);
  assert.ok(!r.ending);
  assert.equal(r.savedByCard, true);
  const s = e.getState();
  assert.equal(s.hp, 1);
  assert.equal(s.cards.length, 0);
  assert.equal(s.cardsUsed.length, 1);
  assert.equal(s.turn, 2);
});

test('致命档不会必得底牌（否则致命档等于永生）', async () => {
  assert.ok(HBJ.RISK.deadly.cardThreshold > HBJ.RISK.deadly.min + 5,
    '致命档的底牌门槛必须远高于它的伤害下限');
  let gained = 0;
  for (let i = 0; i < 200; i++) {
    const rng = HBJ.mulberry32(i + 1);
    const roll = HBJ.rollFor('deadly', rng);
    if (roll >= HBJ.RISK.deadly.cardThreshold) gained += 1;
  }
  assert.ok(gained > 0 && gained < 120, '200 次里应只有一部分给底牌，实测 ' + gained);
});

test('第 81 回合起伤害 ×3', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 13 });
  await e.start('测试种子：钟楼');
  const snap = e.snapshot();
  snap.turn = 81;
  snap.hp = 100000;
  e.restore(snap);
  const r = await e.step(pickRisk(e.getState().options, 'risky'));
  const rec = r.record;
  assert.equal(rec.damage, Math.round(rec.roll * (1 + rec.dangerBefore / HBJ.LIMITS.dangerDivisor)) * 3);
});

test('极端策略：一路只选安全档，200 回合内必死', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 17 });
  await e.start('测试种子：只要不出声就能活');
  let guard = 0;
  while (!e.getState().ended && guard < 200) {
    const s = e.getState();
    const idx = s.options.findIndex((o) => o.risk === 'safe');
    await e.step(idx >= 0 ? idx : 0);
    guard += 1;
  }
  assert.ok(e.getState().ended, '安全档策略必须也会死');
  assert.ok(e.getState().turn < 200, '死亡回合应小于 200，实测 ' + e.getState().turn);
});

test('同一 rngSeed 与同一响应序列 → 完全相同的掷骰与死亡回合', async () => {
  async function run() {
    const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 424242 });
    await e.start('测试种子：镜像房间');
    let guard = 0;
    while (!e.getState().ended && guard < 60) {
      await e.step('random');
      guard += 1;
    }
    const s = e.getState();
    return { rolls: s.log.map((r) => r.roll), damages: s.log.map((r) => r.damage), turn: s.turn, ended: s.ended };
  }
  const a = await run();
  const b = await run();
  assert.deepEqual(a, b);
});

test('引擎源码里不出现 Math.random / document / localStorage / fetch', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../engine.js', import.meta.url), 'utf8');
  assert.ok(!/Math\.random/.test(src), '不得使用 Math.random');
  assert.ok(!/\bdocument\b/.test(src), '引擎不得碰 DOM');
  assert.ok(!/localStorage/.test(src), '引擎不得碰存储');
  assert.ok(!/\bfetch\s*\(/.test(src), '引擎不得发网络请求');
  assert.ok(!/window\./.test(src), '引擎不得直接挂 window');
});
