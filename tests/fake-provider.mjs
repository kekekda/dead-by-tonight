// tests/fake-provider.mjs —— 脚本化假 provider（零网络）
// 用法：makeProvider(['一段 JSON 文本', '另一段', ...])
//      makeProvider((messages, extra, i) => '文本')     // 按调用动态产出
export function makeProvider(script) {
  const calls = [];
  let i = 0;
  const provider = {
    calls,
    get count() { return calls.length; },
    async complete(messages, extra) {
      calls.push({ messages, extra });
      const item = typeof script === 'function' ? script(messages, extra, i) : script[Math.min(i, script.length - 1)];
      i += 1;
      if (typeof item === 'function') return item(messages, extra, i - 1);
      if (item instanceof Error) throw item;
      return item;
    }
  };
  return provider;
}

// 按风险档挑选项下标（找不到就退回 0）
export function pickRisk(options, risk) {
  const i = options.findIndex((o) => o.risk === risk);
  return i >= 0 ? i : 0;
}

// 生成一份合法的回合契约 JSON 文本
// 注意：选项默认是「接得上正文」的（含正文里出现过的二元片段），
// 免得每条用例都被「选项脱钩」检测打扰；要测脱钩请显式传 overrides。
export function turnJson(overrides = {}) {
  const base = {
    narration: '你踩到一层薄冰，冰下的东西翻了个身。走廊尽头那扇门开着一条缝，缝里没有光。',
    scene: '走廊',
    options: [
      { label: '踩着薄冰慢慢挪过去', risk: 'safe' },
      { label: '去看那扇开着的门', risk: 'risky' },
      { label: '直接从窗口翻出去', risk: 'deadly' }
    ],
    recap: '你在一栋不断变长的房子里往上走，身后有人一直在数你的心跳。'
  };
  return JSON.stringify(Object.assign({}, base, overrides));
}

// 永远返回同一个合法回合（可按序轮换场景标签，避免触发反重复 warning）
export function cyclingProvider(scenes = ['走廊', '天台', '地下室', '车库', '阁楼', '码头', '教堂', '锅炉房', '病房', '站台']) {
  let n = 0;
  return makeProvider(() => {
    const scene = scenes[n % scenes.length];
    n += 1;
    return turnJson({ scene });
  });
}
