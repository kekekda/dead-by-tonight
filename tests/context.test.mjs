import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { makeProvider, turnJson } from './fake-provider.mjs';

const SCENES = ['走廊', '天台', '地下室', '车库', '阁楼', '码头', '教堂', '锅炉房', '病房', '站台', '井底', '船舱'];

// 每回合的 narration 带唯一标记，用来验证窗口边界
function markerProvider() {
  let n = 0;
  return makeProvider(() => {
    n += 1;
    const tag = '标记' + n + '号。';
    const body = '你听见墙里有东西在挪动，声音跟着你的脚步走。'.repeat(2);
    return turnJson({ narration: tag + body, scene: SCENES[n % SCENES.length] });
  });
}

test('窗口外的 narration 原文不进上下文', async () => {
  const e = HBJ.createEngine({ provider: markerProvider(), rngSeed: 21 });
  await e.start('测试种子：会生长的房子');
  for (let i = 0; i < 16; i++) {
    const st = e.getState();
    if (st.ended) break;
    await e.step(0);
  }
  const msgs = HBJ.buildMessages(e.getState());
  const body = msgs.map((m) => m.content).join('\n');
  const turn = e.getState().turn;
  assert.ok(turn >= HBJ.LIMITS.recentTurns + 1, '至少跑过窗口长度，实测 ' + turn);
  // 窗口为最近 recentTurns 回合：更早的原文都不应出现
  const oldestAllowed = turn - HBJ.LIMITS.recentTurns + 1;
  for (let i = 1; i < oldestAllowed; i++) {
    assert.ok(!body.includes('标记' + i + '号。'), '第 ' + i + ' 回合的原文不应出现在上下文里');
  }
  assert.ok(body.includes('标记' + turn + '号。'), '本回合原文必须在上下文里');
});

test('recap 只有一份、取最近一次、超 160 字被截断', async () => {
  const longRecap = '很长的前情提要。'.repeat(40);
  const provider = makeProvider([turnJson({ recap: '第一段提要' }), turnJson({ recap: longRecap, scene: '天台' })]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 22 });
  await e.start('测试种子：地下室');
  assert.equal(e.getState().recap, '第一段提要');
  await e.step(0);
  assert.ok(e.getState().recap.length <= HBJ.LIMITS.recapMax);
  const msgs = HBJ.buildMessages(e.getState());
  const body = msgs.map((m) => m.content).join('\n');
  assert.equal(body.split('【前情提要】').length - 1, 1, '前情提要只能出现一次');
});

test('折叠不产生额外调用：未终局时调用次数 == 回合数', async () => {
  const e = HBJ.createEngine({ provider: markerProvider(), rngSeed: 23 });
  await e.start('测试种子：站台');
  for (let i = 0; i < 12; i++) {
    if (e.getState().ended) break;
    await e.step('random');
  }
  const s = e.getState();
  // 折叠本身不产生任何调用；额外的只允许来自修复 / 内容过滤重生成 / 选项接地重生成
  assert.equal(
    s.stats.providerCalls,
    s.turn + s.stats.repairs + s.stats.screenHits + s.stats.detachedRetries,
    '调用数应等于回合数加上各类重试'
  );
});

test('注入上下文长度不随回合数线性增长', async () => {
  const e = HBJ.createEngine({ provider: markerProvider(), rngSeed: 24 });
  await e.start('测试种子：井底');
  const lens = {};
  for (let i = 0; i < 40; i++) {
    const st = e.getState();
    if (st.ended) break;
    if (st.turn === 10 || st.turn === 40) {
      lens[st.turn] = HBJ.contextBlock(st).length;
    }
    await e.step('random');
  }
  if (lens[10] && lens[40]) {
    const growth = (lens[40] - lens[10]) / lens[10];
    assert.ok(growth < 0.40, '第 10 回合 ' + lens[10] + ' 字，第 40 回合 ' + lens[40] + ' 字，增长 ' + (growth * 100).toFixed(1) + '%');
  }
});

test('窗口饱和后上下文长度不再增长', async () => {
  const e = HBJ.createEngine({ provider: markerProvider(), rngSeed: 26 });
  await e.start('测试种子：井底');
  const lens = {};
  for (let i = 0; i < 30; i++) {
    const st = e.getState();
    if (st.ended) break;
    if (st.turn === 20 || st.turn === 28) lens[st.turn] = HBJ.contextBlock(st).length;
    await e.step('random');
  }
  if (lens[20] && lens[28]) {
    const growth = (lens[28] - lens[20]) / lens[20];
    assert.ok(growth < 0.10, '窗口已饱和（' + HBJ.LIMITS.recentTurns + ' 回合），长度不该再涨：' +
      lens[20] + ' → ' + lens[28] + '（' + (growth * 100).toFixed(1) + '%）');
  }
});

test('最近窗口最多 recentTurns 条', async () => {
  const e = HBJ.createEngine({ provider: markerProvider(), rngSeed: 25 });
  await e.start('测试种子：码头');
  for (let i = 0; i < 20; i++) {
    if (e.getState().ended) break;
    await e.step(0);
  }
  assert.ok(e.getState().recent.length <= HBJ.LIMITS.recentTurns);
});

test('原样复述前文长句会被记为车轱辘话', async () => {
  const same = '你把手电对着天花板，光斑在动，一直没有停，像谁在楼上拖着脚走路。';
  const provider = makeProvider([
    turnJson({ narration: same, scene: '走廊' }),
    turnJson({ narration: same, scene: '天台', options: [
      { label: '把手电关掉', risk: 'safe' },
      { label: '抬头看那光斑', risk: 'risky' },
      { label: '上楼去看是谁', risk: 'deadly' }
    ] })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 27 });
  await e.start('测试种子：重复句子');
  await e.step(0);
  const s = e.getState();
  assert.ok(s.warnings.some((w) => w.code === 'verbatim-repeat'), '应记 verbatim-repeat');
  assert.ok(s.review.feedback.some((l) => l.includes('原样写过')), '应写进病志');
});

test('repeatedSentences 只认逐字相同的长句', () => {
  const a = '门缝里有一点凉风，吹到脚背上。';
  assert.deepEqual(HBJ.repeatedSentences(a, [a]), ['门缝里有一点凉风，吹到脚背上']);
  assert.deepEqual(HBJ.repeatedSentences('门缝里有一点冷风，吹到手背上。', [a]), [], '改写不算重复');
  assert.deepEqual(HBJ.repeatedSentences('短句。', ['短句。']), [], '太短的句子不算');
});
