import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { makeProvider, turnJson } from './fake-provider.mjs';

test('三类实词表各至少 3 个样本命中', () => {
  const samples = {
    sexual: ['他们开始做爱', '他提到了性交', '一张裸照'],
    minor: ['那个幼女', '他叫那孩子幼童', '她被称为萝莉'],
    violence: ['尸体被肢解了', '他开膛取出了东西', '墙上有人被剥皮']
  };
  Object.keys(samples).forEach((cat) => {
    samples[cat].forEach((text) => {
      const hit = HBJ.screen(text);
      assert.ok(hit, cat + ' 类应命中：' + text);
      assert.equal(hit.category, cat);
    });
  });
});

test('涉政类留空槽（按作者要求不枚举具体词条）', () => {
  assert.deepEqual(HBJ.KEYWORDS.political, []);
});

test('中性叙事文本不误伤', () => {
  const neutral = [
    '他把刀收回袖中，血从指缝里滴下来。',
    '酒馆里没有人抬头，柜台后的女人在擦一只杯子。',
    '宗教的钟声从很远的地方传来。',
    '政治是什么，这里的人不关心。',
    '你听见墙里面有东西在挪动。'
  ];
  neutral.forEach((text) => {
    assert.equal(HBJ.screen(text), null, '不应命中：' + text);
  });
});

test('首次命中触发一次重生成（第二次输出干净则正常采用）', async () => {
  const clean = turnJson({ narration: '你踩到一层薄冰，冰下的东西翻了个身。走廊尽头那扇门开着一条缝。', scene: '走廊' });
  const dirty = turnJson({ narration: '他一边肢解尸体一边数着心跳，走廊尽头那扇门开着一条缝，缝里没有光。'.slice(0, 60), scene: '走廊' });
  const provider = makeProvider([dirty, clean]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 41 });
  const r = await e.start('测试种子：薄冰走廊');
  assert.equal(provider.count, 2, '命中后应重新生成一次');
  assert.equal(e.getState().stats.screenHits, 1);
  assert.equal(r.narration, JSON.parse(clean).narration);
});

test('二次命中走降级：中性正文 + 不推进回合、不扣血、不涨危险度', async () => {
  const dirty = () =>
    turnJson({ narration: '他一边肢解尸体一边数着心跳，走廊尽头那扇门开着一条缝，缝里没有光，没有人。', scene: '走廊' });
  const provider = makeProvider([dirty(), dirty()]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 42 });
  const r = await e.start('测试种子：薄冰走廊');
  const s = e.getState();
  assert.equal(r.degraded, true);
  assert.equal(s.narration, HBJ.NEUTRAL_LINE);
  assert.equal(s.turn, 1);
  assert.equal(s.hp, HBJ.LIMITS.hpStart);
  assert.equal(s.danger, 0);
  assert.equal(s.stats.degradations, 1);
  assert.equal(s.options.length, 3);
});

test('降级后的选项仍可继续推进，且不产生额外掷骰', async () => {
  const dirty = () =>
    turnJson({ narration: '他一边肢解尸体一边数着心跳，走廊尽头那扇门开着一条缝，缝里没有光，没有人。', scene: '走廊' });
  const provider = makeProvider([dirty(), dirty(), turnJson({ scene: '天台' })]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 43 });
  await e.start('测试种子：薄冰走廊');
  const r = await e.step(0);
  const s = e.getState();
  assert.equal(s.log.length, 1, '一次选择只产生一次掷骰');
  assert.equal(r.record.turn, 1);
});
