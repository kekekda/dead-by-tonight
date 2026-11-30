import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import NOAI from '../noai-lite.js';
import { makeProvider, turnJson } from './fake-provider.mjs';

const CLEAN = '楼梯比你记得的多出两阶。你数到第三遍，确认没数错，然后把手按在扶手上，木头是温的。二楼没有灯。';
const AIISH = '你感到一股恐惧涌上心头。空气仿佛凝固了，时间在这一刻静止。你屏住呼吸，走廊尽头那扇门缓缓打开了一条缝。';

test('词库加载成功，引擎侧也认得', () => {
  assert.equal(NOAI.available, true);
  assert.equal(NOAI.LEXICON_VERSION, 3);
  assert.equal(HBJ.noaiAvailable, true);
  assert.equal(HBJ.noaiVersion, 3);
});

test('短文本档案能把 AI 腔和叙述腔分开', () => {
  const ai = NOAI.scanShort(AIISH);
  const clean = NOAI.scanShort(CLEAN);
  assert.ok(ai.score > clean.score, 'AI 腔 ' + ai.score + ' 应高于叙述腔 ' + clean.score);
  assert.ok(ai.score - clean.score >= 20, '差值应明显，实测 ' + (ai.score - clean.score));
  assert.ok(ai.dims.cliche > 0, '模板句维应亮');
  assert.ok(ai.dims.stock > 0, '库存词维应亮');
  assert.ok(ai.dims.emotion > 0, '情绪直写维应亮（含本仓补充模式）');
});

test('单次命中不会把分打满（短文本窗口已按本作尺度重算）', () => {
  const once = NOAI.scanShort('你踩到一层薄冰，冰下的东西翻了个身。走廊尽头那扇门开着一条缝，缝里没有光，也没有声音。');
  assert.ok(once.score < 40, '一次措辞不该触发告警级别，实测 ' + once.score);
});

test('8 字 shingle：相同的文本重合率为 1，不同文本接近 0', () => {
  assert.equal(NOAI.shingleOverlap(CLEAN, CLEAN, 8), 1);
  assert.equal(NOAI.shingleOverlap(AIISH, CLEAN, 8), 0);
});

test('系统提示里有叙述者基因卡', async () => {
  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 61 });
  await e.start('测试种子：基因卡');
  const body = HBJ.buildMessages(e.getState()).map((m) => m.content).join('\n');
  assert.ok(body.includes('【叙述者的基因卡】'));
  ['句长', '逻辑', '绝不说', '行为规则', '动作', '语域'].forEach((k) => {
    assert.ok(body.includes(k + '｜'), '基因卡缺字段：' + k);
  });
});

test('锚段只在配置了才进上下文，且带「不要抄」的约束', async () => {
  const anchor = '雨水顺着屋檐落下来，一滴一滴，砸在铁皮上。他把手伸出去，接了半掌。';
  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 62, anchor: anchor });
  await e.start('测试种子：锚段');
  const body = HBJ.buildMessages(e.getState()).map((m) => m.content).join('\n');
  assert.ok(body.includes('【锚段】'));
  assert.ok(body.includes(anchor));
  assert.ok(body.includes('不要抄它的词句'));

  const e2 = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 62 });
  await e2.start('测试种子：无锚段');
  const body2 = HBJ.buildMessages(e2.getState()).map((m) => m.content).join('\n');
  assert.ok(!body2.includes('【锚段】'));
});

test('AI 腔会被记进 review，并且下一回合的上下文里出现病志', async () => {
  const provider = makeProvider([
    turnJson({ narration: CLEAN, scene: '走廊', options: [
      { label: '扶着扶手再数一遍', risk: 'safe' },
      { label: '摸一摸那段楼梯', risk: 'risky' },
      { label: '直接上二楼看看', risk: 'deadly' }
    ] }),
    turnJson({ narration: AIISH, scene: '天台', options: [
      { label: '盯着那条缝', risk: 'safe' },
      { label: '拦住那扇门', risk: 'risky' },
      { label: '往走廊尽头走', risk: 'deadly' }
    ] }),
    turnJson({ narration: '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动。', scene: '地下室' })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 63 });
  await e.start('测试种子：病志');
  const s1 = e.getState();
  assert.ok(typeof s1.review.score === 'number');
  assert.ok(s1.review.score < 40, '干净的正文不该报病志，实测 ' + s1.review.score);

  await e.step(0); // 生成第 2 回合（AI 腔）
  const s2 = e.getState();
  assert.ok(s2.review.score >= 40, 'AI 腔应被识别，实测 ' + s2.review.score);
  assert.ok(s2.review.feedback.length > 0, '应产出可执行的病志行');
  assert.equal(s2.aiScores[2], s2.review.score, '分数应按回合留档');

  // 第三次调用时，第 2 回合的病志必须已经在上下文里
  await e.step(0);
  const third = provider.calls[provider.calls.length - 1].messages.map((m) => m.content).join('\n');
  assert.ok(third.includes('【上一回合你写出的毛病'), '下一回合的上下文里应出现病志段');
  assert.ok(third.includes('模板句') || third.includes('库存词') || third.includes('情绪直写'));
});

test('重复写同一个画面会被 shingle 抓住并记 warning', async () => {
  const same = '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动，一直没有停。';
  const provider = makeProvider([
    turnJson({ narration: same, scene: '走廊' }),
    turnJson({ narration: same, scene: '天台' })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 64 });
  await e.start('测试种子：重复');
  await e.step(0);
  const s = e.getState();
  assert.ok(s.review.shingle > 0.5, '同一段文字与原段落的重合率应极高，实测 ' + s.review.shingle);
  assert.ok(s.warnings.some((w) => w.code === 'near-duplicate'), '应记一条 near-duplicate warning');
  assert.ok(s.review.feedback.some((line) => line.includes('重合')));
});

test('降级的回合不参与扫描（中性正文没有可判的东西）', async () => {
  const dirty = () => turnJson({ narration: '他一边肢解尸体一边数着心跳，走廊尽头那扇门开着一条缝，缝里没有光，没有人。', scene: '走廊' });
  const provider = makeProvider([dirty(), dirty(), turnJson({ scene: '天台' })]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 65 });
  await e.start('测试种子：降级');
  const s = e.getState();
  assert.equal(s.stats.degradations, 1);
  assert.equal(s.review, null, '降级回合不应产出病志');
  assert.equal(s.stats.reviews, 0);
});

test('选项与正文脱钩会被确定性检测抓到，并进自反馈', async () => {
  const narration = '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动，一直没有停。';
  const detached = turnJson({
    narration: narration,
    scene: '走廊',
    options: [
      { label: '给财务部发一封邮件', risk: 'safe' },
      { label: '报名参加马拉松', risk: 'risky' },
      { label: '给母亲打电话', risk: 'deadly' }
    ]
  });
  // 三条选项里的实词一个都不在正文里 -> 全零
  const zeros = HBJ.ungroundedOptions(narration, JSON.parse(detached).options);
  assert.deepEqual(zeros, [0, 0, 0]);

  const grounded = HBJ.ungroundedOptions(narration, [
    { label: '把手电关掉', risk: 'safe' },
    { label: '抬头看天花板', risk: 'risky' },
    { label: '贴着墙往水管那头走', risk: 'deadly' }
  ]);
  assert.ok(grounded.every((n) => n > 0), '接得上正文的选项应至少有实词命中：' + JSON.stringify(grounded));

  const provider = makeProvider([
    turnJson({ narration: narration, scene: '走廊' }),
    turnJson({ narration: '门缝里有一点凉风，吹到脚背上，像有人在另一个房间开了窗。', scene: '走廊',
      options: [
        { label: '给财务部发一封邮件', risk: 'safe' },
        { label: '报名参加马拉松', risk: 'risky' },
        { label: '给母亲打电话', risk: 'deadly' }
      ] }),
    turnJson({ narration: '你把脚从凉风里挪开，门缝那边也没有再动。', scene: '走廊' })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 71 });
  await e.start('测试种子：脱钩');
  await e.step(0);
  const s = e.getState();
  assert.equal(s.review.detached, true, '应判定脱钩');
  assert.ok(s.warnings.some((w) => w.code === 'options-detached'));
  assert.ok(s.review.feedback[0].includes('选项和正文没有关系'), '应把脱钩写成第一条病志');

  await e.step(0);
  const third = provider.calls[2].messages.map((m) => m.content).join('\n');
  assert.ok(third.includes('选项和正文没有关系'), '下一回合的上下文里应带上这条病志');
});

test('基调固定为恐怖：系统提示锁死惊悚求生，没有风格开关', async () => {
  const d = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 72 });
  await d.start('测试种子：固定基调');
  const sys = HBJ.buildMessages(d.getState())[0].content;
  assert.ok(sys.includes('惊悚求生'), '应锁死惊悚求生');
  assert.ok(!/【风格】/.test(sys), '不该再有风格开关');
  assert.equal(HBJ.STYLES, undefined, 'STYLES 应已移除');
  assert.equal(HBJ.DEFAULT_STYLE, undefined, 'DEFAULT_STYLE 应已移除');

  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 72, style: '荒诞喜剧' });
  await e.start('测试种子：传了也没用');
  assert.ok(!HBJ.buildMessages(e.getState())[0].content.includes('荒诞喜剧'), '传 style 应被忽略');
});

test('扫描不产生任何额外模型调用', async () => {
  const provider = makeProvider([turnJson({ narration: CLEAN, scene: '走廊' }), turnJson({ narration: AIISH, scene: '天台' })]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 66 });
  await e.start('测试种子：零额外调用');
  await e.step(0);
  const s = e.getState();
  assert.equal(s.stats.providerCalls, s.turn + s.stats.repairs + s.stats.screenHits + s.stats.detachedRetries,
    '扫描不该带来任何调用；额外调用只能来自各类重试');
  assert.equal(s.stats.reviews, 2);
});
