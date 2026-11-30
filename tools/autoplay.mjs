/* tools/autoplay.mjs —— 离线自动对局：不调用任何真实模型，跑 N 局统计死亡分布。
 *
 * 用法（本机 npm 已损坏，直接用 Electron 捆绑的 node）：
 *   & "G:\ds工作区\Oh-DSH Desktop\resources\node-runtime\node.exe" tools/autoplay.mjs --runs 1000
 *   ... --policy safe|risky|deadly|random|mixed   --rng-seed 20261129   --json
 */
import HBJ from '../engine.js';

/* ---------------- 参数 ---------------- */
function parseArgs(argv) {
  const out = { runs: 100, policy: 'mixed', rngSeed: 20261129, json: false, hp: 0, divisor: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--runs') out.runs = Math.max(1, parseInt(argv[++i], 10) || 100);
    else if (a === '--policy') out.policy = argv[++i] || 'mixed';
    else if (a === '--rng-seed') out.rngSeed = parseInt(argv[++i], 10) || 20261129;
    else if (a === '--hp') out.hp = parseInt(argv[++i], 10) || 0;
    else if (a === '--divisor') out.divisor = parseInt(argv[++i], 10) || 0;
    else if (a === '--safe-danger') out.safeDanger = parseInt(argv[++i], 10) || 0;
    else if (a === '--json') out.json = true;
  }
  return out;
}

/* ---------------- 假 provider（确定性） ---------------- */
const SCENES = ['走廊', '天台', '地下室', '车库', '阁楼', '码头', '教堂', '锅炉房', '病房', '站台', '井底', '船舱', '月台', '温室'];
const BODIES = [
  '你踩到一层薄冰，冰下的东西翻了个身。走廊尽头那扇门开着一条缝，缝里没有光。',
  '墙里传来刮擦声，跟着你的脚步移动。你停下来，它也停下来，然后多响了一下。',
  '楼梯比昨天多出两阶。你数到第三次，确认自己没数错，也没有回头。',
  '空气里有一点铁锈味。你分不清是门把手上的，还是自己手上的。',
  '有人在你身后把灯关了。你听见那个人在黑暗里调整呼吸，尽量不发出声音。',
  '那扇窗外的雪停了，但窗玻璃上的水痕还在往下走，走得比水慢。'
];
const RISK_PATTERNS = [
  ['safe', 'risky', 'deadly'],
  ['safe', 'safe', 'risky'],
  ['safe', 'risky', 'risky'],
  ['safe', 'deadly', 'deadly'],
  ['risky', 'risky', 'deadly'],
  ['safe', 'safe', 'deadly']
];
const LABELS = {
  safe: ['贴着墙走过去', '先看清楚再动', '把灯留在这里', '压低呼吸等一等'],
  risky: ['推门进去', '顺着声音走', '拿走那样东西', '踩上那阶多出来的楼梯'],
  deadly: ['直接从窗口翻出去', '把墙砸开', '跟它说话', '回头看一眼']
};

function makeFakeProvider(rng) {
  let call = 0;
  return {
    calls: 0,
    async complete() {
      this.calls += 1;
      call += 1;
      const pattern = RISK_PATTERNS[Math.floor(rng() * RISK_PATTERNS.length)];
      const options = pattern.map((risk) => {
        const pool = LABELS[risk];
        return { label: pool[Math.floor(rng() * pool.length)], risk: risk };
      });
      const body = BODIES[Math.floor(rng() * BODIES.length)];
      const turn = {
        narration: body,
        scene: SCENES[call % SCENES.length],
        options: options,
        recap: '你在一栋不断变长的房子里往上走，第 ' + call + ' 次听见有人在数你的心跳。'
      };
      return JSON.stringify(turn);
    }
  };
}

/* ---------------- 策略 ---------------- */
function chooseIndex(options, policy, rng) {
  const order = { safe: 0, risky: 1, deadly: 2 };
  if (policy === 'safe' || policy === 'risky' || policy === 'deadly') {
    const i = options.findIndex((o) => o.risk === policy);
    if (i >= 0) return i;
    return options.reduce((best, o, idx) => (order[o.risk] < order[options[best].risk] ? idx : best), 0);
  }
  if (policy === 'random') return Math.floor(rng() * options.length);
  // mixed：按 30 / 50 / 20 的概率挑档位
  const r = rng();
  const want = r < 0.3 ? 'safe' : r < 0.8 ? 'risky' : 'deadly';
  const i = options.findIndex((o) => o.risk === want);
  if (i >= 0) return i;
  return Math.floor(rng() * options.length);
}

/* ---------------- 统计 ---------------- */
function pct(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // 平衡调参用的临时覆盖（不改源码，只在本进程内改常量）
  if (args.hp > 0) HBJ.LIMITS.hpStart = args.hp;
  if (args.divisor > 0) HBJ.LIMITS.dangerDivisor = args.divisor;
  if (args.safeDanger > 0) HBJ.RISK.safe.dangerStep = args.safeDanger;
  const deathTurns = [];
  const picked = { safe: 0, risky: 0, deadly: 0 };
  let cardsGained = 0;
  let cardsUsed = 0;
  let parseErrors = 0;
  let screenHits = 0;
  let degradations = 0;
  let unfinished = 0;
  let maxTurn = 0;
  let minTurn = Infinity;

  for (let i = 0; i < args.runs; i++) {
    const rng = HBJ.mulberry32(HBJ.hashSeed('autoplay-' + args.rngSeed + '-' + i));
    const engine = HBJ.createEngine({ provider: makeFakeProvider(rng), rngSeed: args.rngSeed + i });
    await engine.start();
    let guard = 0;
    while (!engine.getState().ended && guard < 1000) {
      const st = engine.getState();
      await engine.step(chooseIndex(st.options, args.policy, rng));
      guard += 1;
    }
    const s = engine.getState();
    if (!s.ended) unfinished += 1;
    deathTurns.push(s.turn);
    maxTurn = Math.max(maxTurn, s.turn);
    minTurn = Math.min(minTurn, s.turn);
    s.log.forEach((r) => { picked[r.risk] += 1; if (r.cardGained) cardsGained += 1; });
    cardsUsed += (s.cardsUsed || []).length;
    parseErrors += s.stats.parseErrors;
    screenHits += s.stats.screenHits;
    degradations += s.stats.degradations;
  }

  const sorted = deathTurns.slice().sort((a, b) => a - b);
  const totalPicks = picked.safe + picked.risky + picked.deadly || 1;
  const stats = {
    policy: args.policy,
    runs: args.runs,
    rngSeed: args.rngSeed,
    deathTurn: {
      median: pct(sorted, 0.5),
      p10: pct(sorted, 0.1),
      p90: pct(sorted, 0.9),
      min: minTurn === Infinity ? 0 : minTurn,
      max: maxTurn
    },
    picks: {
      safe: Number((picked.safe / totalPicks).toFixed(3)),
      risky: Number((picked.risky / totalPicks).toFixed(3)),
      deadly: Number((picked.deadly / totalPicks).toFixed(3))
    },
    cards: { gained: cardsGained, used: cardsUsed },
    parseErrors: parseErrors,
    screenHits: screenHits,
    degradations: degradations,
    unfinished: unfinished
  };

  // 15–35 只对「混合策略」有意义：一路只点安全档当然活得久，一路只点致命档当然早死，
  // 那是策略的锅不是曲线的锅。其它策略只报数、不做判定。
  const bandChecked = args.policy === 'mixed';
  const medianInBand = !bandChecked || (stats.deathTurn.median >= 15 && stats.deathTurn.median <= 35);
  stats.bandChecked = bandChecked;
  stats.medianInBand = medianInBand;

  if (args.json) {
    console.log(JSON.stringify(stats, null, 2));
  } else {
    console.log('活不过今晚 · 离线自动对局');
    console.log('策略 ' + stats.policy + ' · ' + stats.runs + ' 局 · rngSeed ' + stats.rngSeed);
    console.log('死亡回合：中位数 ' + stats.deathTurn.median +
      '（P10 ' + stats.deathTurn.p10 + ' / P90 ' + stats.deathTurn.p90 +
      '，范围 ' + stats.deathTurn.min + '–' + stats.deathTurn.max + '）');
    console.log('选档比例：安全 ' + (stats.picks.safe * 100).toFixed(1) + '%  冒险 ' +
      (stats.picks.risky * 100).toFixed(1) + '%  致命 ' + (stats.picks.deadly * 100).toFixed(1) + '%');
    console.log('底牌：获得 ' + stats.cards.gained + ' 次 / 替你死 ' + stats.cards.used + ' 次');
    console.log('异常：解析失败 ' + stats.parseErrors + ' · 关键词命中 ' + stats.screenHits +
      ' · 降级 ' + stats.degradations + ' · 未终局 ' + stats.unfinished);
    console.log(bandChecked
      ? '目标区间 15–35 回合：' + (medianInBand ? '落在带内' : '出带，需要回调常数')
      : '目标区间只对 --policy mixed 判定，本策略仅报数');
  }
  if (bandChecked && !medianInBand) process.exitCode = 2;
  if (unfinished > 0) process.exitCode = 3;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
