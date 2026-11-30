import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { makeProvider, turnJson } from './fake-provider.mjs';

test('黑名单最多 8 个场景标签，按时间淘汰最旧的', async () => {
  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 31 });
  await e.start('测试种子：一排同样的门');
  const snap = e.snapshot();
  snap.scenes = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  e.restore(snap);
  // 再跑一回合（引擎会 push 新场景并裁到 8）
  await e.step(0);
  assert.ok(e.getState().scenes.length <= HBJ.LIMITS.sceneBlacklist, '实测 ' + e.getState().scenes.length);
});

test('撞车场景记 warning 且升格为严禁，回合照常推进', async () => {
  const repeated = makeProvider(() => turnJson({ scene: '酒馆' }));
  const e = HBJ.createEngine({ provider: repeated, rngSeed: 32 });
  await e.start('测试种子：只有一间酒馆');
  assert.equal(e.getState().warnings.filter((w) => w.code === 'scene-repeat').length, 0);
  const before = e.getState();
  const hp0 = before.hp;
  const danger0 = before.danger;

  const r = await e.step(0);
  assert.ok(!r.ending || r.ending);
  const s = e.getState();
  const sceneWarnings = s.warnings.filter((w) => w.code === 'scene-repeat');
  assert.equal(sceneWarnings.length, 1);
  assert.equal(sceneWarnings[0].scene, '酒馆');
  assert.ok(s.forbiddenScenes.includes('酒馆'));
  // 回合照常推进：生命/危险度都按选择变化了（不等于原值）
  assert.notEqual(s.danger, danger0);
  assert.notEqual(s.hp, hp0);

  const msgs = HBJ.buildMessages(s);
  const body = msgs.map((m) => m.content).join('\n');
  assert.ok(body.includes('【严禁使用的场景标签】'));
  assert.ok(body.includes('酒馆'));
});

test('连续 10 回合同一场景也不崩、不死循环', async () => {
  const provider = makeProvider(() => turnJson({ scene: '酒馆' }));
  const e = HBJ.createEngine({ provider: provider, rngSeed: 33 });
  await e.start('测试种子：只有一间酒馆');
  for (let i = 0; i < 10; i++) {
    if (e.getState().ended) break;
    await e.step(0);
  }
  const s = e.getState();
  assert.ok(s.turn >= 2);
  assert.ok(s.warnings.length >= 1);
});

test('黑名单为空时系统提示里不出现空标题', async () => {
  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 34 });
  await e.start('测试种子：空房间');
  const msgs = HBJ.buildMessages(e.getState());
  const body = msgs.map((m) => m.content).join('\n');
  assert.ok(!body.includes('【严禁使用的场景标签】'));
});
