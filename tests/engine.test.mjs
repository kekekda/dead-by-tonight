import { test } from 'node:test';
import assert from 'node:assert/strict';
import HBJ from '../engine.js';
import { makeProvider, turnJson, cyclingProvider, pickRisk } from './fake-provider.mjs';

test('parseTurn 接受合法契约', () => {
  const t = HBJ.parseTurn(turnJson());
  assert.equal(t.options.length, 3);
  assert.equal(t.scene, '走廊');
  assert.ok(t.recap.length > 0);
});

test('parseTurn 剥离模型越权给出的数值字段', () => {
  const t = HBJ.parseTurn(turnJson({ hp: 5, damage: 999, danger: 88, turn: 3 }));
  assert.deepEqual(Object.keys(t).sort(), ['fact', 'keepsake', 'narration', 'options', 'pickup', 'recap', 'scene']);
});

test('parseTurn 拒绝非 JSON', () => {
  assert.throws(() => HBJ.parseTurn('我觉得你应该往左走。'), /not-json/);
});

test('parseTurn 拒绝缺 scene / 缺 recap / 正文过短', () => {
  assert.throws(() => HBJ.parseTurn(turnJson({ scene: '' })), /scene-missing/);
  assert.throws(() => HBJ.parseTurn(turnJson({ recap: '' })), /recap-missing/);
  assert.throws(() => HBJ.parseTurn(turnJson({ narration: '你死了。' })), /narration-too-short/);
});

test('parseTurn 拒绝选项数不是 3', () => {
  const bad = turnJson();
  const obj = JSON.parse(bad);
  obj.options = obj.options.slice(0, 2);
  assert.throws(() => HBJ.parseTurn(JSON.stringify(obj)), /options-count/);
});

test('parseTurn 拒绝三个风险档全同', () => {
  const obj = JSON.parse(turnJson());
  obj.options = obj.options.map((o) => ({ label: o.label, risk: 'safe' }));
  assert.throws(() => HBJ.parseTurn(JSON.stringify(obj)), /options-risk-uniform/);
});

test('parseTurn 拒绝非法风险档', () => {
  const obj = JSON.parse(turnJson());
  obj.options[1].risk = 'normal';
  assert.throws(() => HBJ.parseTurn(JSON.stringify(obj)), /option-risk-invalid/);
});

test('parseTurn 容忍代码围栏与前后废话', () => {
  const t = HBJ.parseTurn('好的，这是本回合：\n```json\n' + turnJson() + '\n```\n希望你喜欢。');
  assert.equal(t.options.length, 3);
});

test('createEngine 必须有 provider', () => {
  assert.throws(() => HBJ.createEngine({}), /provider/);
});

test('start 用给定种子 / 未给定则抽一个', async () => {
  const e1 = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 1 });
  const r1 = await e1.start('末世废土，一个修收音机的女人');
  assert.equal(r1.seed, '末世废土，一个修收音机的女人');

  const e2 = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 1 });
  const r2 = await e2.start();
  assert.ok(HBJ.SEED_POOL.includes(r2.seed));
});

test('start 后同一 rngSeed 的两局初始种子与首回合一致', async () => {
  const a = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 7 });
  const b = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 7 });
  const ra = await a.start();
  const rb = await b.start();
  assert.deepEqual(ra, rb);
});

test('step 下标越界与未开始时抛错', async () => {
  const e = HBJ.createEngine({ provider: makeProvider([turnJson()]), rngSeed: 3 });
  await assert.rejects(() => e.step(0), /还没有可选的选项/);
  await e.start();
  await assert.rejects(() => e.step(9), /越界/);
});

test('解析失败走一次修复调用；修复也失败则抛错且状态不变', async () => {
  const ok = HBJ.createEngine({
    provider: makeProvider([turnJson(), '这不是 JSON', turnJson({ scene: '天台' })]),
    rngSeed: 5
  });
  await ok.start();
  const before = ok.snapshot();
  const r = await ok.step(0);
  assert.ok(r.turn === 2);
  assert.equal(ok.getState().stats.parseErrors, 1);
  assert.equal(ok.getState().stats.repairs, 1);

  const broken = HBJ.createEngine({ provider: makeProvider([turnJson(), '垃圾', '还是垃圾']), rngSeed: 5 });
  await broken.start();
  const snap = broken.snapshot();
  await assert.rejects(() => broken.step(0), /回合契约不合法/);
  const after = broken.getState();
  assert.equal(after.hp, snap.hp);
  assert.equal(after.danger, snap.danger);
  assert.equal(after.turn, snap.turn);
});

test('生成失败后重试同一选项不会重骰（防刷骰）', async () => {
  const provider = makeProvider([turnJson(), new Error('net down'), turnJson({ scene: '天台' })]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 77 });
  await e.start('测试种子：重试');
  const before = e.snapshot();
  await assert.rejects(() => e.step(0), /net down/);
  const mid = e.snapshot();
  assert.equal(mid.hp, before.hp, '失败时不应扣血');
  assert.equal(mid.turn, before.turn, '失败时回合不应推进');
  assert.ok(mid.pendingRoll && typeof mid.pendingRoll.roll === 'number', '应把掷骰结果暂存住');
  const cached = mid.pendingRoll;
  const r = await e.step(0);
  assert.equal(r.record.roll, cached.roll, '重试必须复用同一个骰值');
  assert.equal(r.record.damage, cached.damage);
  assert.equal(e.getState().hp, before.hp - cached.damage);
});

test('回合正文长度要求写死在契约里（恰好 2 段 / 80–140 字）', () => {
  const sys = HBJ.systemPrompt({ seed: 's', turn: 1, hp: 1, danger: 0, cards: [], recent: [], scenes: [], forbiddenScenes: [], recap: '' });
  assert.match(sys, /恰好 2 段/);
  assert.match(sys, /80–140 字/);
  assert.match(sys, /信息密度/, '叙述者基因卡应有信息密度一条');
});

test('篇幅是硬约束：超长会被真裁到 2 段 / 150 字以内', async () => {
  const longPara = '你把手电对着天花板，光斑在动，一直没有停。水管在墙里响了一声，像有人松开手。' +
    '你退了一步，地板在脚后跟下面塌了一下，声音不大，但已经够了。里面的人不动了，' +
    '你听见他在调整呼吸，尽量不发出声音，而你手里那把钥匙正在发烫。';
  const long = turnJson({
    narration: longPara + '\n\n' + longPara + '\n\n' + longPara,
    scene: '走廊',
    options: [
      { label: '把手电关掉', risk: 'safe' },
      { label: '抬头看天花板', risk: 'risky' },
      { label: '敲一下那根水管', risk: 'deadly' }
    ]
  });
  const e = HBJ.createEngine({ provider: makeProvider([long]), rngSeed: 81 });
  const r = await e.start('测试种子：写太长');
  const paras = r.narration.split(/\n+/).filter(Boolean);
  assert.ok(paras.length <= 2, '最多 2 段，实测 ' + paras.length);
  assert.ok(paras.every((p) => p.replace(/\s/g, '').length <= 72), '每段不超过 72 字');
  assert.ok(r.narration.replace(/\s/g, '').length <= 150, '总计不超过 150 字，实测 ' + r.narration.replace(/\s/g, '').length);
  assert.ok(e.getState().stats.trims >= 1, '应记 trim');
  assert.ok(e.getState().warnings.some((w) => w.code === 'too-long'));
});

test('篇幅内的正文不被改动', async () => {
  const ok = '门缝里有一点凉风，吹到脚背上。你把脚挪开，那边也没有再动。';
  const e = HBJ.createEngine({ provider: makeProvider([turnJson({ narration: ok })]), rngSeed: 82 });
  const r = await e.start('测试种子：刚好');
  assert.equal(r.narration, ok, '没超就不该动一个字');
  assert.equal(e.getState().stats.trims, 0);
});

test('trimNarration 优先切在句末标点', () => {
  const p = '第一句很短。第二句稍微长一点，带一个停顿。第三句再长一些，而且还在继续往下写，没有要停的意思。';
  const r = HBJ.trimNarration(p);
  assert.ok(r.text.replace(/\s/g, '').length <= 72);
  assert.ok(/[。！？…]$/.test(r.text), '收尾应落在句末标点上，实测：' + r.text.slice(-6));
});

test('上下文里明确写出「你刚才选的是」那一条，正文不许换动作', async () => {
  const provider = makeProvider([
    turnJson({ scene: '走廊' }),
    turnJson({ narration: '你把手电对着天花板，光斑在动，一直没有停。门缝里有一点凉风。', scene: '走廊',
      options: [
        { label: '把手电关掉', risk: 'safe' },
        { label: '看看门缝里有没有风', risk: 'risky' },
        { label: '抬脚往走廊深处走', risk: 'deadly' }
      ] }),
    turnJson({ narration: '天花板上有一块水渍，形状像一只手。你把光收回来。', scene: '走廊' })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 91 });
  await e.start('测试种子：手腕');
  const picked = e.getState().options[1].label;
  await e.step(1);

  const third = provider.calls[provider.calls.length - 1].messages.map((m) => m.content).join('\n');
  assert.ok(third.includes('【你刚才选的是】「' + picked + '」'), '上下文里必须点名玩家刚选的那一条');
  assert.ok(third.includes('不许换成别的动作'), '必须明确禁止换动作');
});

test('选项脱钩会触发一次重生成，第二次接得上就用第二次的', async () => {
  const detachedTurn = turnJson({
    narration: '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动，一直没有停。',
    scene: '走廊',
    options: [
      { label: '给财务部发一封邮件', risk: 'safe' },
      { label: '报名参加马拉松', risk: 'risky' },
      { label: '给母亲打电话', risk: 'deadly' }
    ]
  });
  const groundedTurn = turnJson({
    narration: '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动，一直没有停。',
    scene: '走廊',
    options: [
      { label: '把手电关掉', risk: 'safe' },
      { label: '敲一下那根水管', risk: 'risky' },
      { label: '抬头看天花板', risk: 'deadly' }
    ]
  });
  const e = HBJ.createEngine({ provider: makeProvider([detachedTurn, groundedTurn]), rngSeed: 92 });
  const r = await e.start('测试种子：重试');
  assert.equal(e.getState().stats.detachedRetries, 1, '应重生成一次');
  assert.deepEqual(r.options.map((o) => o.label), ['把手电关掉', '敲一下那根水管', '抬头看天花板']);
});

test('重试后仍然脱钩就接受，但记 warning', async () => {
  const detached = () => turnJson({
    narration: '水管在墙里响了一声，像有人松开手。你把手电对着天花板，光斑在动。',
    scene: '走廊',
    options: [
      { label: '给财务部发邮件', risk: 'safe' },
      { label: '报名马拉松', risk: 'risky' },
      { label: '给母亲打电话', risk: 'deadly' }
    ]
  });
  const e = HBJ.createEngine({ provider: makeProvider([detached(), detached()]), rngSeed: 93 });
  await e.start('测试种子：顽固脱钩');
  assert.ok(e.getState().warnings.some((w) => w.code === 'options-detached'));
  assert.ok(e.getState().narration.length > 0, '仍然要能继续玩');
});

test('冒险档高骰位能把场景里的东西带出去（关键物品）', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 101 });
  await e.start('测试种子：挂在钉子上的钥匙');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 44, damage: 5, wonCard: false, wonKeepsake: true };
  snap.pendingKeepsake = { name: '一把生锈的钥匙', note: '它挂在一颗钉子上' };
  e.restore(snap);
  const r = await e.step(idx);
  assert.ok(r.keepsake, '应拿到关键物品');
  assert.equal(r.keepsake.name, '一把生锈的钥匙');
  const s = e.getState();
  assert.equal(s.keepsakes.length, 1);
  assert.equal(s.keepsakes[0].name, '一把生锈的钥匙');
});

test('安全档永远拿不到关键物品', async () => {
  assert.equal(HBJ.RISK.safe.keepsakeThreshold, Infinity);
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 102 });
  await e.start('测试种子：什么都不给');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'safe');
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 5, damage: 5, wonCard: false, wonKeepsake: false };
  snap.pendingKeepsake = { name: '一把生锈的钥匙', note: '' };
  e.restore(snap);
  const r = await e.step(idx);
  assert.equal(r.keepsake, null);
  assert.equal(e.getState().keepsakes.length, 0);
});

test('死亡结局里点名带出来的东西', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 103 });
  await e.start('测试种子：最后一回合');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.hp = 1;
  snap.cards = [];
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 45, damage: 45, wonCard: false, wonKeepsake: true };
  snap.pendingKeepsake = { name: '半张照片', note: '有人被撕掉了' };
  e.restore(snap);
  const r = await e.step(idx);
  assert.ok(r.ending.keepsakes.some((k) => k.name === '半张照片'), '死因里应包含带出的东西');
  const md = HBJ.toMarkdown(e.getState());
  assert.ok(md.includes('你带出来的东西'));
  assert.ok(md.includes('半张照片'));
});

test('底牌替死与关键物品会写进上下文（模型才知道刚才发生了什么事）', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 111 });
  await e.start('测试种子：替你死的那一下');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'deadly');
  snap.hp = 1;
  snap.cards = [{ name: '褪色的平安符', note: '' }];
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 44, damage: 44, wonCard: false, wonKeepsake: true };
  snap.pendingKeepsake = { name: '一把生锈的钥匙', note: '' };
  e.restore(snap);
  await e.step(idx);

  const body = HBJ.buildMessages(e.getState()).map((m) => m.content).join('\n');
  assert.ok(body.includes('替你挡了回去'), '上下文里要写清底牌替死');
  assert.ok(body.includes('褪色的平安符'), '要点名是哪张底牌');
  assert.ok(body.includes('一把生锈的钥匙'), '要点名你带上了什么');
  assert.ok(body.includes('身上带着：'), '状态块要有「身上带着」一行');
});

test('三条选项其实是同一件事会被判同质并重生成', () => {
  const same = HBJ.similarOptions([
    { label: '推门进去看看', risk: 'safe' },
    { label: '推门进去瞧瞧', risk: 'risky' },
    { label: '直接从窗口翻出去', risk: 'deadly' }
  ]);
  assert.equal(same.length, 1, '前两条应判同质：' + JSON.stringify(same));
  assert.ok(same[0].ratio >= 0.5);

  const distinct = HBJ.similarOptions([
    { label: '贴着墙走过去', risk: 'safe' },
    { label: '推门进去', risk: 'risky' },
    { label: '直接从窗口翻出去', risk: 'deadly' }
  ]);
  assert.deepEqual(distinct, []);
});

test('同质选项会触发一次重生成，病志里点名', async () => {
  const homo = turnJson({
    narration: '门缝里有一点凉风，吹到脚背上，像有人在另一个房间开了窗。',
    scene: '走廊',
    options: [
      { label: '推门进去看看', risk: 'safe' },
      { label: '推门进去瞧瞧', risk: 'risky' },
      { label: '退到楼梯口听', risk: 'deadly' }
    ]
  });
  const fixed = turnJson({
    narration: '门缝里有一点凉风，吹到脚背上，像有人在另一个房间开了窗。',
    scene: '走廊',
    options: [
      { label: '把门缝推开一点', risk: 'safe' },
      { label: '让凉风再吹一会儿', risk: 'risky' },
      { label: '往那个房间摸过去', risk: 'deadly' }
    ]
  });
  const e = HBJ.createEngine({ provider: makeProvider([homo, fixed]), rngSeed: 112 });
  const r = await e.start('测试种子：同质选项');
  assert.equal(e.getState().stats.detachedRetries, 1, '应重生成一次');
  assert.deepEqual(r.options.map((o) => o.label), ['把门缝推开一点', '让凉风再吹一会儿', '往那个房间摸过去']);
});

test('全部正文导出可交给扫描器回放', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 113 });
  await e.start('测试种子：正文回放');
  await e.step(0);
  await e.step(0);
  const dump = HBJ.narrationDump(e.getState());
  assert.ok(dump.includes('=== 第 1 回合 ==='));
  assert.ok(dump.includes('=== 第 2 回合 ==='), '走过的回合都要在（不只最近窗口）');
  assert.ok(dump.includes('冰下的东西翻了个身'), '要含真正的正文');
  assert.ok(!/\|.*\|/.test(dump), '不该混进表格');
});

test('裁剪不会制造连续句号（真实样本里出现过「胸口。。」）', () => {
  const p = '灰衣人没回头，伸手把灯往桌心推了一寸，那处不喘气的地方跟着挪了半寸，正对着你的胸口。。';
  const r = HBJ.trimNarration(p);
  assert.ok(!/。{2,}/.test(r.text), '不该出现连续句号：' + r.text);
});

test('裁剪不会把台词劈在引号中间', () => {
  const p = '他把碗放下，用袖口压住桌沿，才慢慢开口说话：“反手拧人之前你得先站稳，站不稳的人会被自己的力气带倒，然后他抬头看你”';
  const r = HBJ.trimNarration(p);
  const opens = (r.text.match(/[“「]/g) || []).length;
  const closes = (r.text.match(/[”」]/g) || []).length;
  assert.equal(opens, closes, '引号必须配对：' + r.text);
});

test('closeSentence 不会重复加句号', () => {
  assert.equal(HBJ.closeSentence('他站住了。'), '他站住了。');
  assert.equal(HBJ.closeSentence('他站住'), '他站住。');
  assert.equal(HBJ.closeSentence('他说，'), '他说。');
});

test('短语级口癖：同一指代连着几个回合出现会被点名', () => {
  const prior = [
    '靠柱那人放下碗，汤面晃了一圈才停。',
    '靠柱那人低头喝汤，喝得很慢。',
    '靠柱那人站起来，靴底没声。'
  ];
  const ticks = HBJ.repeatedPhrases('靠柱那人抬下巴，让你自己数。', prior);
  assert.ok(ticks.length >= 1, '应抓到「靠柱那人」：' + JSON.stringify(ticks));
  assert.ok(ticks[0].indexOf('靠柱那人') !== -1);
  assert.deepEqual(HBJ.repeatedPhrases('门外雪地上有一串脚印到门槛就断了。', prior), [], '全新内容不该误报');
  assert.deepEqual(HBJ.repeatedPhrases('靠柱那人抬下巴。', prior.slice(0, 2)), [], '历史不足 3 回合不判');
});

test('选了安全档，下一回合的上下文里要有「代价」施压', async () => {
  const provider = cyclingProvider();
  const e = HBJ.createEngine({ provider: provider, rngSeed: 121 });
  await e.start('测试种子：苟的代价');
  const idx = pickRisk(e.getState().options, 'safe');
  await e.step(idx);
  const body = provider.calls[provider.calls.length - 1].messages.map((m) => m.content).join('\n');
  assert.ok(body.includes('【代价】'), '安全档要带出「代价」段');
  assert.ok(body.includes('正在逼近的压力'), '要写明必须有逼近的压力');
});

test('选了冒险档就不加「代价」段', async () => {
  const provider = cyclingProvider();
  const e = HBJ.createEngine({ provider: provider, rngSeed: 122 });
  await e.start('测试种子：不施压');
  const idx = pickRisk(e.getState().options, 'risky');
  await e.step(idx);
  const body = provider.calls[provider.calls.length - 1].messages.map((m) => m.content).join('\n');
  assert.ok(!body.includes('【代价】'));
});

test('不可逆事实会累积、只留最近 5 条、并注回上下文', async () => {
  let n = 0;
  const provider = makeProvider(() => {
    n += 1;
    return turnJson({
      scene: ['走廊', '天台', '地下室', '车库', '阁楼', '码头', '教堂', '锅炉房'][n % 8],
      fact: '第' + n + '件无法回头的事：窗被钉死了' + '，'.repeat(0)
    });
  });
  const e = HBJ.createEngine({ provider: provider, rngSeed: 131 });
  await e.start('测试种子：不可逆');
  for (let i = 0; i < 7; i += 1) {
    if (e.getState().ended) break;
    await e.step(0);
  }
  const s = e.getState();
  assert.ok(s.facts.length <= HBJ.LIMITS.factKeep, '最多留 ' + HBJ.LIMITS.factKeep + ' 条，实测 ' + s.facts.length);
  assert.ok(s.facts.length >= 2);
  const body = HBJ.buildMessages(s).map((m) => m.content).join('\n');
  assert.ok(body.includes('【已经无法挽回的事】'));
  assert.ok(body.includes(s.facts[s.facts.length - 1].text), '最新那条必须在上下文里');
});

test('事实过长会被截断，非字符串会被丢弃', () => {
  const long = HBJ.parseTurn(turnJson({ fact: '这是一件非常非常长的不可逆事实'.repeat(5) }));
  assert.ok(long.fact.length <= 30, '实测 ' + long.fact.length);
  const none = HBJ.parseTurn(turnJson({ fact: { evil: true } }));
  assert.equal(none.fact, '');
});

test('战报里会有「无法挽回的事」一节', async () => {
  const provider = makeProvider([
    turnJson({ scene: '走廊', fact: '门闩被人从外面拉开了' }),
    turnJson({ scene: '天台', fact: '那个人的名字被说出口了' })
  ]);
  const e = HBJ.createEngine({ provider: provider, rngSeed: 132 });
  await e.start('测试种子：事实进战报');
  await e.step(0);
  const md = HBJ.toMarkdown(e.getState());
  assert.ok(md.includes('无法挽回的事'));
  assert.ok(md.includes('门闩被人从外面拉开了'));
});

test('模型没给底牌名时，兜底名不指涉具体场景（真实样本里深山老林出现过「别人的车票」）', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 141 });
  await e.start('测试种子：深山老林里迷路');
  const snap = e.snapshot();
  const idx = pickRisk(snap.options, 'risky');
  snap.pendingRoll = { turn: snap.turn, choice: idx, roll: 18, damage: 5, wonCard: true, wonKeepsake: false };
  snap.pendingPickup = null;
  e.restore(snap);
  const r = await e.step(idx);
  assert.ok(r.record.cardGained, '应该拿到一张底牌');
  assert.ok(!/车票|蜡烛|遗书|钥匙/.test(r.record.cardGained),
    '兜底名不能是都市室内物件，实测：' + r.record.cardGained);
});

test('战报在什么都没带出时也明确写「无」', async () => {
  const e = HBJ.createEngine({ provider: cyclingProvider(), rngSeed: 142 });
  await e.start('测试种子：两手空空');
  await e.step(0);
  const md = HBJ.toMarkdown(e.getState());
  assert.ok(md.includes('## 你带出来的东西'));
  assert.ok(md.includes('什么都没能带走'));
});

test('事实质量校验：模糊句、太短的都不算事实', () => {
  assert.equal(HBJ.validFact('门闩被人从外面拉开了'), true);
  assert.equal(HBJ.validFact('空气似乎更冷了，你抖了一下'), false, '模糊词起头的不算');
  assert.equal(HBJ.validFact('仿佛有什么在动'), false);
  assert.equal(HBJ.validFact('他也许还活着'), false);
  assert.equal(HBJ.validFact('很冷'), false, '太短');
  assert.equal(HBJ.validFact(''), false);

  const dropped = HBJ.parseTurn(turnJson({ fact: '空气似乎更冷了，也许他还在' }));
  assert.equal(dropped.fact, '', 'parseTurn 应把模糊事实丢掉');
  const kept = HBJ.parseTurn(turnJson({ fact: '门闩被人从外面拉开了' }));
  assert.equal(kept.fact, '门闩被人从外面拉开了');
});

test('provider 抛错时不改变任何状态', async () => {
  const e = HBJ.createEngine({ provider: makeProvider([turnJson(), new Error('network down')]), rngSeed: 9 });
  await e.start();
  const snap = e.snapshot();
  await assert.rejects(() => e.step(0), /network down/);
  const s = e.getState();
  assert.equal(s.turn, snap.turn);
  assert.equal(s.hp, snap.hp);
  assert.equal(s.danger, snap.danger);
});
