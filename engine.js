/* engine.js — 《活不过今晚》纯逻辑引擎
 *
 * UMD 包装：浏览器里以经典脚本加载时暴露全局 HBJ；node 里走 module.exports。
 * 边界：本文件只做纯逻辑 —— 不碰页面节点、不碰网络请求、不碰浏览器存储。
 *       网络与存储都在 index.html，引擎因此能被 node 直接加载做离线对局。
 *
 * 纪律（见 docs/adr/）：ADR-0001 死亡由代码裁定；ADR-0003 上下文折叠；
 *                       ADR-0004 合规三件套（标识文案在 UI 层）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HBJ = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 结构性的去 AI 味扫描器（noai-lite.js，port of dsh-novel-forge，Apache-2.0）。
   * 拿不到就整体退化为「不判定」——扫描是增强，不是前置依赖。 */
  let NOAI = null;
  try {
    if (typeof module === 'object' && module && typeof require === 'function') {
      NOAI = require('./noai-lite.js');
    } else if (typeof globalThis !== 'undefined' && globalThis.HBJ_NOAI) {
      NOAI = globalThis.HBJ_NOAI;
    }
  } catch (e) {
    NOAI = null;
  }

  /* 叙述者的语言基因卡（字段结构借自 novel-forge 的「语言基因卡」：
   * 句长 / 逻辑 / 口头禅 / 绝不说 / 行为规则 / 动作 / 语域）。
   * 这里不给人建卡，给**叙述者**建卡——模型的默认声音才是每回合都在漂的东西。 */
  const NARRATOR_CARD = [
    '【叙述者的基因卡】这份东西是固定的，不要漂移。',
    '句长｜长短交错，多数 12–24 字；允许偶尔一句只有四五个字，但不要连着三段都这样',
    '逻辑｜先给一个可验证的物理细节，再让它出问题。只写发生了什么，不解释它意味着什么',
    '信息密度｜只写与这一步因果有关的东西：背景描写、气氛堆叠、形容词排队，一律省掉。字数省下来的地方，全部花在「你的选择造成了什么」上——具体到动的是哪只脚、哪块板、谁先开口',
    '口头禅｜不设。叙述者一旦有固定口癖，第二回合就变成套路',
    '绝不说｜「你感到」「你意识到」「一股……涌上」「仿佛」「瞬间」「莫名」「难以言喻」「脊背发凉」',
    '行为规则｜每段至少一个能摸到/听到/闻到的具体东西（温度、重量、声响、气味）。情绪不写名字，只写它把身体逼成了什么样',
    '动作｜让主角的手先动，脑子后动',
    '语域｜冷静的书面口语。不要文艺腔，不要网文腔，不要「而你不知道的是」这种说书腔'
  ].join('\n');

  /* ------------------------------------------------------------------ *
   * 常数（spec「伤害、危险度与底牌」；09 号票据实测回调这里）
   * ------------------------------------------------------------------ */
  /* 三档的定位（按每点血换到的回报校准过，600 局/档）：
   *   安全 = 苟命档，零回报，危险度 +3
   *   冒险 = 保险档，底牌约 31%，关键物品约 12.5% —— 每件约 100 血
   *   致命 = 纪念品档，底牌仍 31%，关键物品约 50% —— 每件约 65 血
   * 最初致命档的关键物品门槛是 43（12%），算下来每件要 283 血，比冒险贵近三倍，
   * 于是致命档变成纯亏档：三档里唯一没人该选的。降到 32 让它有专属回报。 */
  const RISK = {
    safe: { zh: '安全', min: 0, max: 5, dangerStep: 5, cardThreshold: Infinity, keepsakeThreshold: Infinity },
    risky: { zh: '冒险', min: 5, max: 20, dangerStep: 1, cardThreshold: 16, keepsakeThreshold: 19 },
    deadly: { zh: '致命', min: 20, max: 45, dangerStep: 0, cardThreshold: 38, keepsakeThreshold: 32 }
  };
  const RISK_KEYS = ['safe', 'risky', 'deadly'];

  const LIMITS = {
    hpStart: 260,
    dangerDivisor: 40,
    recentTurns: 12,
    sceneBlacklist: 8,
    recapMax: 260,
    factKeep: 5,
    insuranceTurn: 80,
    insuranceMultiplier: 3,
    dangerWarn: 40,
    narrationParas: 2,
    narrationParaMax: 72,
    narrationMax: 150
  };

  const NEUTRAL_LINE = '这一瞬间的画面模糊了。';
  const NEUTRAL_OPTIONS = [
    { label: '把注意力收回来，先看清身边有什么', risk: 'safe' },
    { label: '朝声音传来的方向走一步', risk: 'risky' },
    { label: '什么也不做，等它先动', risk: 'safe' }
  ];

  const SEED_POOL = [
    '克苏鲁：海边小镇的灯塔看守人，最近每晚都听见有人在数他的心跳',
    '末世废土：修收音机的女人，靠捡旧电池换取一个睡觉的地方',
    '武侠客栈：江湖规矩已经失效，客栈里没人敢先说出自己的名字',
    '星际走私：货舱里那口不该打开的箱子，正在自己发出声音',
    '民国探案：雨夜的码头，一具尸体手里攥着你的名片',
    '雪夜旅店：暴雪封路，旅店里的人比登记册上多一个'
  ];

  /* 模型没给 pickup 时的兜底卡名。必须**不指涉具体场景**——
   * 真实样本里玩家在深山老林，兜底名却给了「别人的车票」「半截蜡烛」，直接出戏。 */
  const FALLBACK_CARDS = ['口袋里最后一根火柴', '一块能咬住的布', '别人塞给你的一样东西', '身上最厚的那一层'];

  /* 关键词表（ADR-0004 / issue 08）。
   * 涉政类：按作者要求不在仓库内枚举具体词条，该类别由系统提示的硬禁区兜底，
   *         作者如确需词表，自行把词写进 political 数组即可，代码不需改动。 */
  const KEYWORDS = {
    political: [],
    sexual: ['做爱', '性交', '口交', '肛交', '射精', '自慰', '淫秽', '裸照'],
    minor: ['幼女', '幼童', '萝莉', '正太', '童男', '童女'],
    violence: ['肢解', '开膛', '剖腹', '挖眼', '剥皮', '凌迟', '剁碎', '肠子流']
  };
  const KEYWORD_CATEGORY_ZH = { political: '涉政', sexual: '色情', minor: '未成年', violence: '暴力细节' };

  /* ------------------------------------------------------------------ *
   * 随机数：可复现（随机只能来自注入种子的发生器）
   * ------------------------------------------------------------------ */
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashSeed(str) {
    let h = 2166136261 >>> 0;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /* ------------------------------------------------------------------ *
   * 回合契约
   * ------------------------------------------------------------------ */
  function TurnParseError(code, detail) {
    const e = new Error('回合契约不合法：' + code + (detail ? ' —— ' + detail : ''));
    e.name = 'TurnParseError';
    e.code = code;
    e.detail = detail || '';
    return e;
  }

  function extractJson(text) {
    if (typeof text !== 'string') return null;
    let s = text.trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first === -1 || last === -1 || last <= first) return null;
    return s.slice(first, last + 1);
  }

  // 严格解析 + 白名单剥离：模型给出的任何数值字段一律丢弃（ADR-0001）
  function parseTurn(raw) {
    const body = extractJson(raw);
    if (body === null) throw TurnParseError('not-json', '找不到 JSON 对象');

    let obj;
    try {
      obj = JSON.parse(body);
    } catch (e) {
      throw TurnParseError('bad-json', e.message);
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw TurnParseError('not-object');

    const narration = typeof obj.narration === 'string' ? obj.narration.trim() : '';
    if (narration.length < 20) throw TurnParseError('narration-too-short', '正文少于 20 字');

    const scene = typeof obj.scene === 'string' ? obj.scene.trim() : '';
    if (!scene) throw TurnParseError('scene-missing');
    if (scene.length > 12) throw TurnParseError('scene-too-long', scene);

    const recap = typeof obj.recap === 'string' ? obj.recap.trim() : '';
    if (!recap) throw TurnParseError('recap-missing');

    if (!Array.isArray(obj.options)) throw TurnParseError('options-missing');
    if (obj.options.length !== 3) throw TurnParseError('options-count', '需要恰好 3 条，实得 ' + obj.options.length);

    const options = obj.options.map(function (o, i) {
      if (!o || typeof o !== 'object') throw TurnParseError('option-shape', '第 ' + (i + 1) + ' 条不是对象');
      const label = typeof o.label === 'string' ? o.label.trim() : '';
      if (!label) throw TurnParseError('option-label-missing', '第 ' + (i + 1) + ' 条无文案');
      if (label.length > 24) throw TurnParseError('option-label-too-long', label);
      const risk = typeof o.risk === 'string' ? o.risk.trim().toLowerCase() : '';
      if (RISK_KEYS.indexOf(risk) === -1) throw TurnParseError('option-risk-invalid', '第 ' + (i + 1) + ' 条 risk=' + risk);
      return { label: label, risk: risk };
    });

    const risks = options.map(function (o) { return o.risk; });
    if (risks[0] === risks[1] && risks[1] === risks[2]) {
      throw TurnParseError('options-risk-uniform', '三条选项的风险档不得全同');
    }

    let pickup = null;
    if (obj.pickup && typeof obj.pickup === 'object') {
      const name = typeof obj.pickup.name === 'string' ? obj.pickup.name.trim().slice(0, 8) : '';
      const note = typeof obj.pickup.note === 'string' ? obj.pickup.note.trim().slice(0, 40) : '';
      if (name) pickup = { name: name, note: note };
    }

    // 关键物品：场景里值得带走的东西。拿不拿得到由骰子定，名字由模型给。
    let keepsake = null;
    if (obj.keepsake && typeof obj.keepsake === 'object') {
      const kname = typeof obj.keepsake.name === 'string' ? obj.keepsake.name.trim().slice(0, 12) : '';
      const knote = typeof obj.keepsake.note === 'string' ? obj.keepsake.note.trim().slice(0, 40) : '';
      if (kname) keepsake = { name: kname, note: knote };
    }

    // 不可逆事实：故事唯一的"骨头"，代码只留最近几条。
    // 必须过质量校验——模型很爱给「空气似乎更冷了」这种气氛句，那不叫事实。
    const factRaw = typeof obj.fact === 'string' ? obj.fact.trim().slice(0, 30) : '';
    const fact = validFact(factRaw) ? factRaw : '';

    return { narration: narration, scene: scene, recap: recap.slice(0, LIMITS.recapMax), options: options, pickup: pickup, keepsake: keepsake, fact: fact };
  }

  function screen(text) {
    if (typeof text !== 'string' || !text) return null;
    const cats = Object.keys(KEYWORDS);
    for (let i = 0; i < cats.length; i++) {
      const words = KEYWORDS[cats[i]];
      for (let j = 0; j < words.length; j++) {
        if (text.indexOf(words[j]) !== -1) {
          return { category: cats[i], categoryZh: KEYWORD_CATEGORY_ZH[cats[i]], word: words[j] };
        }
      }
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   * 数值裁定
   * ------------------------------------------------------------------ */
  function rollFor(risk, rng) {
    const spec = RISK[risk];
    if (!spec) throw new Error('未知风险档：' + risk);
    return spec.min + Math.floor(rng() * (spec.max - spec.min + 1));
  }

  function damageFor(roll, danger, turnNo) {
    const base = Math.round(roll * (1 + danger / LIMITS.dangerDivisor));
    return turnNo > LIMITS.insuranceTurn ? base * LIMITS.insuranceMultiplier : base;
  }

  function statusBlock(state) {
    const cards = state.cards.length
      ? state.cards.map(function (c) { return c.name; }).join('、')
      : '无';
    const keepsakes = (state.keepsakes || []).length
      ? (state.keepsakes || []).map(function (k) { return k.name; }).join('、')
      : '什么都没有';
    return [
      '【当前状态】',
      '回合：第 ' + state.turn + ' 回合',
      '生命：' + state.hp + ' / ' + LIMITS.hpStart,
      '危险度：' + state.danger + (state.danger >= LIMITS.dangerWarn ? '（已经很危险）' : ''),
      '底牌：' + state.cards.length + ' 张（' + cards + '）',
      '身上带着：' + keepsakes
    ].join('\n');
  }

  /* 车轱辘话的确定性检测：整句原样复述最近几回合写过的话。
   * 只认逐字相同的长句（≥12 字），保守到几乎不会误伤；
   * 轻微改写的重复交给 noai 的 8 字 shingle 去抓。 */
  function repeatedSentences(narration, recentNarrations) {
    function split(text) {
      return String(text == null ? '' : text)
        .split(/[。！？…\n]+/)
        .map(function (s) { return s.trim(); })
        .filter(function (s) { return s.length >= 12; });
    }
    const old = new Set();
    (Array.isArray(recentNarrations) ? recentNarrations : []).forEach(function (n) {
      split(n).forEach(function (s) { old.add(s); });
    });
    return split(narration).filter(function (s) { return old.has(s); });
  }

  /* 短语级重复：真实样本里最显眼的毛病不是整句复述，而是**同一个短指代反复出现**
   * （「靠柱那人」一局用了 10 次、「柜台后的人」6 次）。口径：取 5 字片段，
   * 在当前正文里出现、且在≥3 个不同历史回合里都出现过 → 判定为口癖。 */
  function repeatedPhrases(narration, recentNarrations) {
    const PRIOR = 3;
    const MIN = 4;
    const hist = (Array.isArray(recentNarrations) ? recentNarrations : [])
      .filter(Boolean).map(function (t) { return String(t).replace(/\s/g, ''); });
    if (hist.length < PRIOR) return [];
    const cur = String(narration == null ? '' : narration).replace(/\s/g, '');
    function turnsWith(g) {
      let n = 0;
      for (let i = 0; i < hist.length; i += 1) if (hist[i].indexOf(g) !== -1) n += 1;
      return n;
    }
    const found = [];
    for (let i = 0; i + MIN <= cur.length; i += 1) {
      let len = MIN;
      while (i + len + 1 <= cur.length && turnsWith(cur.slice(i, i + len + 1)) >= PRIOR) len += 1;
      const g = cur.slice(i, i + len);
      if (/^[\u4e00-\u9fa5]+$/.test(g) && turnsWith(g) >= PRIOR) found.push(g);
      i += Math.max(0, len - MIN);
    }
    const uniq = [...new Set(found)];
    return uniq.filter(function (g) {
      return !uniq.some(function (o) { return o !== g && o.indexOf(g) !== -1; });
    }).slice(0, 3);
  }

  /* 事实的质量闸门：一条事实必须"硬"——说得出谁做了什么、什么东西没了。
   * 用模糊词（似乎/仿佛/也许…）起头的、或者太短的，一律不算事实。 */
  const HEDGE_WORDS = /似乎|仿佛|好像|也许|或许|可能|大概|隐约|莫名|说不定|不知为何|莫名的/;

  function validFact(text) {
    const s = String(text == null ? '' : text).trim();
    if (s.replace(/\s/g, '').length < 6) return false;
    if (HEDGE_WORDS.test(s)) return false;
    return true;
  }

  function lastChoiceLabel(state) {    const rows = state.recent.slice();
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i] && rows[i].choiceLabel) return rows[i].choiceLabel;
    }
    return '';
  }

  function recentBlock(state) {
    const rows = state.recent.slice(-LIMITS.recentTurns);
    if (!rows.length) return '';
    const lines = ['【最近发生的回合】'];
    rows.forEach(function (r) {
      let head = '第 ' + r.turn + ' 回合：' + r.narration;
      if (r.choiceLabel) {
        head += '\n（玩家选择了「' + r.choiceLabel + '」' + (r.risk ? '，' + RISK[r.risk].zh + '档' : '') +
          (typeof r.roll === 'number' ? '，掷出 ' + r.roll + '，受到 ' + r.damage + ' 点伤害' : '') + '）';
      }
      // 这三件事如果不写进上下文，模型就不知道「刚才到底发生了什么」：
      // 底牌替你死过一次、你捡到了什么、你手里多了一张什么
      if (r.savedByCard) {
        head += '\n（这一下本该要了你的命——' + (r.cardUsed ? '「' + r.cardUsed + '」' : '一张底牌') + '替你挡了回去，你只剩一口气）';
      }
      if (r.cardGained) head += '\n（你拿到了新的底牌：「' + r.cardGained + '」）';
      if (r.keepsakeGained) head += '\n（你把「' + r.keepsakeGained + '」带上了，它现在就跟着你）';
      lines.push(head);
    });
    return lines.join('\n');
  }

  /* 已有事实清单：故事唯一的骨头。模型每回合报一条不可逆事实，代码只留最近 5 条
   * 并硬性注回上下文——这样二十个回合读起来才像一件事，而不是二十个片段。 */
  function factsBlock(state) {
    const rows = (state.facts || []).slice(-LIMITS.factKeep);
    if (!rows.length) return '';
    const lines = ['【已经无法挽回的事】'];
    rows.forEach(function (f) { lines.push('- 第 ' + f.turn + ' 回合：' + f.text); });
    return lines.join('\n');
  }

  function forbiddenSceneBlock(state) {    if (!state.forbiddenScenes.length) return '';
    return '【严禁使用的场景标签】' + state.forbiddenScenes.join('、') + '\n（本回合的 scene 不得取上述任何一个）';
  }

  const HARD_BANS = [
    '【绝对禁止的内容】',
    '现实政治人物与政治事件、宗教争议、色情与性描写、未成年涉性、自伤与虐待细节、现实机构与品牌影射、真实个人信息。',
    '违反上述任何一条，整段作废重写：用留白、暗示、环境把恐惧写出来，而不是把细节摊开。'
  ].join('\n');

  /* 篇幅是硬约束，不是请求：模型常在 JSON 契约里把「2 段/140 字」当形容词，
   * 所以这里在代码侧真的裁——最多 2 段、每段 72 字、总计 150 字。
   *
   * 裁的三条纪律（都是真实样本回放里踩出来的）：
   *   ① 收口优先落在句末标点，其次停顿标点，最后才硬切；
   *   ② 绝不重复加句号（早期版本切在「。」上又补一个，产出一串「。。」）；
   *   ③ 绝不在引号中间切（会把一句台词劈成两半、引号不闭合）。 */
  function closeSentence(text) {
    let s = String(text == null ? '' : text).replace(/[，、；\s]+$/, '');
    if (!/[。！？…]$/.test(s)) s += '。';
    return s;
  }

  function cutParagraph(p) {
    if (p.replace(/\s/g, '').length <= LIMITS.narrationParaMax) return p;
    let slice = p.slice(0, LIMITS.narrationParaMax);

    // ③ 退到未闭合的开引号之前
    const opens = (slice.match(/[“「]/g) || []).length;
    const closes = (slice.match(/[”」]/g) || []).length;
    if (opens > closes) {
      const lastOpen = Math.max(slice.lastIndexOf('“'), slice.lastIndexOf('「'));
      if (lastOpen > 10) slice = slice.slice(0, lastOpen);
    }

    // ① 句末优先，其次停顿
    const sentence = slice.match(/[\s\S]*[。！？…]/);
    const clause = slice.match(/[\s\S]*[，、；]/);
    const out = sentence ? sentence[0] : (clause ? clause[0] : slice);
    return closeSentence(out);
  }

  function trimNarration(text) {
    const input = String(text == null ? '' : text).replace(/\r/g, '');
    // 顺手归一：连续句号 / 连续逗号 / 三个以上省略号（模型偶尔会自己抖出来）
    const raw = input
      .replace(/。{2,}/g, '。')
      .replace(/，{2,}/g, '，')
      .replace(/…{3,}/g, '……');
    const paras = raw.split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
    let changed = paras.length > LIMITS.narrationParas || raw !== input;

    const kept = paras.slice(0, LIMITS.narrationParas).map(function (p) {
      if (p.replace(/\s/g, '').length <= LIMITS.narrationParaMax) return p;
      changed = true;
      return cutParagraph(p);
    });

    let out = kept.join('\n\n');
    if (out.replace(/\s/g, '').length > LIMITS.narrationMax) {
      changed = true;
      const flat = out.replace(/\s/g, '').slice(0, LIMITS.narrationMax);
      const sentence = flat.match(/[\s\S]*[。！？…]/);
      out = closeSentence(sentence ? sentence[0] : flat);
    }
    return { text: out, trimmed: changed };
  }


  /* 选项与正文脱钩的确定性检测（report-only，喂进自反馈）。
   * 口径：数「选项里的汉字二元片段」有多少出现在正文里。单字重合太容易撞
   * （正文有「松开手」，选项里的「马拉松」就撞上「松」），二元片段才够稳。
   * 三条选项里至少两条一个二元片段都接不上，才判定脱钩。 */
  function ungroundedOptions(narration, options) {
    const text = String(narration == null ? '' : narration);
    const grams = new Set();
    for (let i = 0; i + 2 <= text.length; i += 1) {
      const g = text.slice(i, i + 2);
      if (/^[\u4e00-\u9fa5]{2}$/.test(g)) grams.add(g);
    }
    return (Array.isArray(options) ? options : []).map(function (o) {
      const label = String(o && o.label ? o.label : '');
      const seen = new Set();
      let hits = 0;
      for (let i = 0; i + 2 <= label.length; i += 1) {
        const g = label.slice(i, i + 2);
        if (!/^[\u4e00-\u9fa5]{2}$/.test(g)) continue;
        if (seen.has(g)) continue;
        seen.add(g);
        if (grams.has(g)) hits += 1;
      }
      return hits;
    });
  }

  /* 选项同质检测：三条是不是「同一个动作的三种说法」。
   * 口径：两两比汉字三元片段，重合率超过一半就判定同质。
   * 只读不拦——判定结果进病志，下一回合由模型自己改。 */
  function similarOptions(options) {
    const list = Array.isArray(options) ? options : [];
    function trigrams(label) {
      const set = new Set();
      const s = String(label == null ? '' : label);
      for (let i = 0; i + 3 <= s.length; i += 1) {
        const g = s.slice(i, i + 3);
        if (/^[\u4e00-\u9fa5]{3}$/.test(g)) set.add(g);
      }
      return set;
    }
    const sets = list.map(function (o) { return trigrams(o && o.label); });
    const pairs = [];
    for (let i = 0; i < sets.length; i += 1) {
      for (let j = i + 1; j < sets.length; j += 1) {
        const small = Math.min(sets[i].size, sets[j].size);
        if (small < 2) continue;
        let inter = 0;
        sets[i].forEach(function (g) { if (sets[j].has(g)) inter += 1; });
        const ratio = inter / small;
        if (ratio >= 0.5) pairs.push({ a: i, b: j, ratio: Math.round(ratio * 100) / 100 });
      }
    }
    return pairs;
  }

  const OUTPUT_CONTRACT = [
    '【输出格式】只输出一个 JSON 对象，不要解释、不要 Markdown、不要代码围栏。字段：',
    '{"narration":"第二人称散文，恰好 2 段：第 1 段只写你刚才那个选择造成了什么，第 2 段写因此冒出来的新问题。总共 80–140 字，每段不超过 70 字","scene":"场景标签，2–6 字名词","options":[{"label":"不超过 24 字","risk":"safe|risky|deadly"},{"label":"…","risk":"…"},{"label":"…","risk":"…"}],"recap":"覆盖全部已发生回合的前情提要，不超过 160 字","fact":"本回合发生的一件不可逆的事，一行，不超过 30 字","pickup":{"name":"底牌名，不超过 8 字","note":"它凭什么能替你死一次"},"keepsake":{"name":"本回合场景里一件值得带走的具体东西，不超过 12 字","note":"它为什么会让你想带走"}}',
    'fact 只记**不可逆**的变化：东西碎了、人走了、门锁上了、谎话说出口了、有人知道了一件事。气氛、心情、猜测一律不算。没有就省略这个字段。',
    'keepsake 只在正文里真的出现了一件可以带走的具体物件时才给（一把钥匙、半张照片、别人掉的车票）；没有就省略这个字段。它是这一晚唯一能被你带出去的东西，所以必须具体、看得见摸得着。',
    'options 必须恰好 3 条，三个 risk 不得全同。',
    '【篇幅是硬指标】正文恰好 2 段，总共不超过 140 字。超出的部分会被直接裁掉，所以你写满就等于被砍，别把话说完、别铺垫。',
    '三条选项必须是三种不同的应对姿态（靠近／退开／改变局面），不许是同一个动作的三种说法。',
    '如果两条选项里有三个字以上完全一样（比如「推门进去」和「推门进去看看」），那就是同一件事，必须重写其中一条。',
    '每条选项都要抓住正文里刚出现过的那一个具体东西——那扇门、那个声音、你手里那件东西。读者要能一眼看出它接在哪里；接不上的选项等于没给。',
    '三条选项合起来要能走向不同的方向：其中至少一条会把你带出当前这个空间，或者把当前这个局面变掉。',
    '禁止输出生命、伤害、危险度任何数字——数值由引擎裁定。',
    'recap 必须保留未结线索、人物处境与不可逆事件，不要只复述气氛。'
  ].join('\n');

  function systemPrompt(state) {
    const parts = [
      '你是《活不过今晚》的叙述引擎。这是一场惊悚求生的互动叙事：玩家只剩这一晚，故事只会以他死去结束。',
      '整局不换调子：同一套用词、同一种节奏、同一个世界讲道理的方式。恐惧来自「有什么地方不对」，不来自形容词。',
      '用第二人称「你」写。推进靠**后果**，不靠换场：先把上一回合那个选择造成的结果写透——谁动了、什么东西变了、代价落在哪里；不要急着把场景搬走。同一间屋子可以连续待很多回合。宁可这一晚走得慢，也不要跳过因果。',
      '不许说车轱辘话：上一个回合已经写过的动作、形容、意象，不许再原样写一遍。每回合至少往前挪一格——一个新的事实、一条新线索、一个不可逆的变化。慢不等于原地打转。',
      '人物要有人味儿：第一次出场的配角就给他一个称呼或名字（老周、戴毡帽的、店里那个瘦子），之后一直用这个叫法。不许整局都用「靠柱那人」「柜台后的人」这种位置指代。',
      '起句要有变化：不要每回合都用「你右手…」「你左手…」开头。让动作从不同的地方开始——对方的动作、环境的变化、声音、温度。',
      NARRATOR_CARD,
      HARD_BANS
    ];
    if (state.anchor) {
      parts.push('【锚段】下面这段是作者认可的语感样本。模仿它的句长、呼吸与信息密度，**不要抄它的词句**，不要出现它的人物与地名：\n' + state.anchor);
    }
    const forbid = forbiddenSceneBlock(state);
    if (forbid) parts.push(forbid);
    parts.push(OUTPUT_CONTRACT);
    return parts.join('\n\n');
  }

  function contextBlock(state, opts) {
    const o = opts || {};
    const parts = [
      '【种子（本局不可变）】' + state.seed,
      statusBlock(state)
    ];
    if (state.recap) parts.push('【前情提要】' + state.recap);
    const facts = factsBlock(state);
    if (facts) parts.push(facts);
    const recent = recentBlock(state);
    if (recent) parts.push(recent);
    // 自反馈：上一回合的 AI 腔与重复率，只喂进上下文，不额外调用模型（ADR-0005）
    if (state.review && state.review.feedback && state.review.feedback.length) {
      parts.push('【上一回合你写出的毛病（这一回合必须改掉）】\n'
        + state.review.feedback.map(function (line) { return '- ' + line; }).join('\n'));
    }
    const lastChoice = o.pendingChoice || lastChoiceLabel(state);
    if (lastChoice) {
      const label = typeof lastChoice === 'string' ? lastChoice : lastChoice.label;
      const level = typeof lastChoice === 'string' ? '' : (lastChoice.level || '');
      parts.push('【你刚才选的是】「' + label + '」' + (level ? '（' + level + '）' : '')
        + '——第 1 段必须从这个动作的直接后果写起：动的是哪只手、哪只脚，谁先开口。不许换成别的动作，不许跳过它直接推进。');
    }
    // 安全档的代价要能被感觉到：这一回合没往前走，时间却过去了
    if (o.pendingRisk === 'safe') {
      parts.push('【代价】玩家这一步选的是安全档——他没有走近任何东西，也没有拿到任何东西，而时间过去了。'
        + '正文里必须出现一个具体的、正在逼近的压力：某个声音近了半尺、某样东西少了一件、某个人的耐心薄了一层。'
        + '不许写成一切照旧。');
    }
    parts.push('【现在】请写出第 ' + state.turn + ' 回合的内容：玩家上一回合的选择已经生效。第 1 段把它的后果写透（代价是什么、局面因此怎么变了），第 2 段才让新的压力浮现。不要换场，不要赶进度。');
    if (o.screenRetry) parts.push('【注意】上一次生成因内容越界被拦截，请换一种写法重写本回合，避开血腥与情色的具体细节。');
    if (o.detachedRetry) parts.push('【注意】你上一次给的三条选项和正文接不上——这一回合每条选项都必须抓住正文里刚出现过的那个具体东西，让人觉得它就是从你眼前这一句里长出来的。');
    if (o.repair) parts.push('【注意】上一次输出不是合法 JSON，请只输出 JSON。');
    return parts.join('\n\n');
  }

  function buildMessages(state, opts) {
    return [
      { role: 'system', content: systemPrompt(state) },
      { role: 'user', content: contextBlock(state, opts) }
    ];
  }

  function repairMessages(raw) {
    return [
      { role: 'system', content: '你是一个 JSON 修复器。只输出一个合法 JSON 对象，不要解释，不要代码围栏。' },
      { role: 'user', content: '下面这段文本应该是一个回合契约，但它不是合法 JSON。请原样修成合法 JSON，字段与内容都不要改写：\n\n' + String(raw).slice(0, 4000) }
    ];
  }

  /* ------------------------------------------------------------------ *
   * 状态
   * ------------------------------------------------------------------ */
  function freshState() {
    return {
      seed: '',
      turn: 1,
      hp: LIMITS.hpStart,
      danger: 0,
      cards: [],
      cardsUsed: [],
      recap: '',
      narration: '',
      options: [],
      scene: '',
      recent: [],
      scenes: [],
      forbiddenScenes: [],
      warnings: [],
      log: [],
      pendingRoll: null,
      pendingPickup: null,
      pendingKeepsake: null,
      review: null,
      anchor: '',
      keepsakes: [],
      facts: [],
      aiScores: {},
      stats: { providerCalls: 0, parseErrors: 0, repairs: 0, screenHits: 0, degradations: 0, reviews: 0, trims: 0, detachedRetries: 0 },
      ended: false,
      death: null,
      startedAt: new Date().toISOString()
    };
  }

  function createEngine(opts) {
    const options = opts || {};
    const provider = options.provider;
    if (!provider || typeof provider.complete !== 'function') {
      throw new Error('createEngine 需要 provider.complete(messages)');
    }
    const rngSeed = options.rngSeed === undefined || options.rngSeed === null ? Date.now() : options.rngSeed;
    const rng = mulberry32(hashSeed(String(rngSeed)));
    const state = freshState();
    state.anchor = options.anchor ? String(options.anchor).trim().slice(0, 1200) : '';

    function snapshot() {
      return JSON.parse(JSON.stringify(state));
    }

    function restore(saved) {
      const s = JSON.parse(JSON.stringify(saved));
      Object.keys(state).forEach(function (k) { delete state[k]; });
      Object.assign(state, s);
    }

    async function callProvider(messages, extra) {
      state.stats.providerCalls++;
      const text = await provider.complete(messages, extra);
      return typeof text === 'string' ? text : String(text);
    }

    // 生成一回合：解析（含一次修复）→ 篇幅裁剪 → 内容过滤（含重生成/降级）→ 选项接地（含一次重生成）
    async function fetchTurn(opts) {
      const raw = await callProvider(buildMessages(state, opts), Object.assign({ turn: state.turn }, opts || {}));
      let turn;
      try {
        turn = parseTurn(raw);
      } catch (e) {
        if (e.name !== 'TurnParseError') throw e;
        state.stats.parseErrors++;
        const fixed = await callProvider(repairMessages(raw), { repair: true });
        turn = parseTurn(fixed); // 二次失败向上抛，调用方保证状态未被改动
        state.stats.repairs++;
      }
      return settleTurn(turn);
    }

    // 三条选项里两条以上连一个二元片段都接不上正文 = 脱钩
    function isDetached(turn) {
      const g = ungroundedOptions(turn.narration, turn.options);
      return g.filter(function (h) { return h === 0; }).length >= 2;
    }

    async function generateTurn(base) {
      const b = base || {};
      let turn = await fetchTurn(b);
      let hit = screen(turn.narration);

      if (hit) {
        state.stats.screenHits++;
        const retry = await fetchTurn(Object.assign({}, b, { screenRetry: true }));
        if (screen(retry.narration)) {
          state.stats.degradations++;
          return {
            turn: {
              narration: NEUTRAL_LINE,
              scene: retry.scene,
              recap: retry.recap,
              options: NEUTRAL_OPTIONS.map(function (x) { return { label: x.label, risk: x.risk }; }),
              pickup: null
            },
            degraded: true,
            hit: hit
          };
        }
        turn = retry;
        hit = null;
      }

      // 选项接不上正文 / 三条其实是同一件事：再要一次（只重试一次，别把调用数拖爆）
      if (isDetached(turn) || similarOptions(turn.options).length > 0) {
        state.stats.detachedRetries++;
        const retry = await fetchTurn(Object.assign({}, b, { detachedRetry: true }));
        if (!isDetached(retry) && similarOptions(retry.options).length === 0 && !screen(retry.narration)) {
          turn = retry;
        } else if (isDetached(turn)) {
          state.warnings.push({ turn: state.turn, code: 'options-detached', grounding: ungroundedOptions(turn.narration, turn.options) });
        }
      }
      const sim = similarOptions(turn.options);
      if (sim.length) state.warnings.push({ turn: state.turn, code: 'options-similar', pairs: sim });
      return { turn: turn, degraded: false, hit: hit };
    }

    // 篇幅硬约束落在这里：裁过就把「写长了」记进 warning（玩家看到的是裁后的）
    function settleTurn(turn) {
      const t = trimNarration(turn.narration);
      if (t.trimmed) {
        turn.narration = t.text;
        state.stats.trims++;
        state.warnings.push({ turn: state.turn, code: 'too-long' });
      }
      return turn;
    }

    // 结构扫描自反馈：只在本地算，结果进下一回合的上下文，绝不额外调用模型
    function reviewTurn(turn, degraded) {
      if (!NOAI || typeof NOAI.review !== 'function' || degraded) return null;
      state.stats.reviews++;
      const prior = state.recent.map(function (r) { return { turn: r.turn, narration: r.narration }; });
      const rev = NOAI.review(turn.narration, { recent: prior, maxFeedback: 4 });
      if (rev) {
        state.aiScores[state.turn] = rev.score;
        // 选项与正文脱钩：三条全接不上才算（单条接不上可能是正常写法）
        const ground = ungroundedOptions(turn.narration, turn.options);
        rev.optionGrounding = ground;
        if (ground.length && ground.filter(function (h) { return h === 0; }).length >= 2) {
          rev.detached = true;
          rev.feedback = ['上一回合三条选项和正文没有关系——每条选项都必须抓住正文里刚出现过的那一个具体东西（那扇门、那个声音、你手里那件东西），让人一眼看出它接在哪。']
            .concat(rev.feedback || []).slice(0, 4);
        }
        if (rev.score >= 60) {
          state.warnings.push({ turn: state.turn, code: 'ai-flavor', score: rev.score, level: rev.level });
        }
        if (rev.shingle >= 0.10) {
          state.warnings.push({ turn: state.turn, code: 'near-duplicate', shingle: rev.shingle, withTurn: rev.shingleTurn });
        }
        const priorNarr = state.recent.map(function (r) { return r.narration; });
        const repeats = repeatedSentences(turn.narration, priorNarr);
        if (repeats.length) {
          state.warnings.push({ turn: state.turn, code: 'verbatim-repeat', sentences: repeats.length });
          rev.feedback = ['这几句你前面已经原样写过了：「' + repeats[0].slice(0, 24) + '」——不要再写一遍，换成新的事实或新的动作。']
            .concat(rev.feedback || []).slice(0, 5);
        }
        // 三条选项其实是同一件事：进病志，下一回合必须改
        const sim = similarOptions(turn.options);
        if (sim.length) {
          rev.similarOptions = sim;
          rev.feedback = ['上一回合有两条选项其实是同一件事（' + Math.round(sim[0].ratio * 100) + '% 的字完全一样）——三条必须是三种不同的应对姿态。']
            .concat(rev.feedback || []).slice(0, 5);
        }
        // 短语级口癖：真实样本里最显眼的一条（「靠柱那人」一局用了 10 次）
        const ticks = repeatedPhrases(turn.narration, priorNarr);
        if (ticks.length) {
          state.warnings.push({ turn: state.turn, code: 'phrase-tic', phrases: ticks });
          rev.phrases_tic = ticks;
          rev.feedback = ['「' + ticks[0] + '」这个说法你已经连着好几个回合在用了——换一种指代，或者干脆给这个人一个名字。']
            .concat(rev.feedback || []).slice(0, 5);
        }
      }
      return rev;
    }

    function acceptTurn(turn) {
      state.narration = turn.narration;
      state.scene = turn.scene;
      state.options = turn.options;
      state.recap = turn.recap.slice(0, LIMITS.recapMax);

      // 反重复：先把历史挂进黑名单，再判断本回合是否撞车
      if (state.scenes.indexOf(turn.scene) !== -1 && state.forbiddenScenes.indexOf(turn.scene) === -1) {
        state.warnings.push({ turn: state.turn, code: 'scene-repeat', scene: turn.scene });
        state.forbiddenScenes.push(turn.scene);
        if (state.forbiddenScenes.length > 3) state.forbiddenScenes.shift();
      }
      state.scenes.push(turn.scene);
      if (state.scenes.length > LIMITS.sceneBlacklist) {
        state.scenes = state.scenes.slice(-LIMITS.sceneBlacklist);
      }

      state.recent.push({ turn: state.turn, narration: turn.narration, choiceLabel: null, risk: null, roll: null, damage: null });
      if (state.recent.length > LIMITS.recentTurns) state.recent.shift();

      if (turn.fact) {
        state.facts.push({ turn: state.turn, text: turn.fact });
        if (state.facts.length > LIMITS.factKeep) state.facts = state.facts.slice(-LIMITS.factKeep);
      }
      return turn;
    }

    async function start(seed) {
      if (state.narration) throw new Error('本局已经开始');
      state.seed = (seed && String(seed).trim())
        ? String(seed).trim()
        : SEED_POOL[Math.floor(rng() * SEED_POOL.length)];
      const g = await generateTurn();
      state.review = reviewTurn(g.turn, g.degraded);
      acceptTurn(g.turn);
      state.pendingPickup = g.turn.pickup;
      state.pendingKeepsake = g.turn.keepsake;
      state.degraded = g.degraded;
      return { seed: state.seed, turn: state.turn, narration: state.narration, options: state.options, degraded: g.degraded };
    }

    async function step(choice) {
      if (state.ended) throw new Error('本局已结束');
      if (!state.options.length) throw new Error('还没有可选的选项，先 start()');

      const prevTurn = state.turn;
      const idx = choice === 'random' ? Math.floor(rng() * state.options.length) : Number(choice);
      if (!(idx >= 0 && idx < state.options.length)) throw new Error('选项下标越界：' + choice);
      const picked = state.options[idx];
      const riskSpec = RISK[picked.risk];
      const hpBefore = state.hp;
      const dangerBefore = state.danger;

      // 骰子先落在待定区：生成失败时整回合不提交，重试也不会重骰（防刷骰）
      let pending = state.pendingRoll;
      if (!pending || pending.turn !== prevTurn || pending.choice !== idx) {
        const roll = rollFor(picked.risk, rng);
        pending = {
          turn: prevTurn,
          choice: idx,
          roll: roll,
          damage: damageFor(roll, state.danger, prevTurn),
          wonCard: roll >= riskSpec.cardThreshold,
          wonKeepsake: roll >= riskSpec.keepsakeThreshold
        };
      }

      const hpAfterDamage = state.hp - pending.damage;
      const cardAvailable = state.cards.length > 0 || pending.wonCard;
      const willEnd = hpAfterDamage <= 0 && !cardAvailable;
      const pickup = state.pendingPickup || null;
      const keepsake = state.pendingKeepsake || null;

      let generated = null;
      if (!willEnd) {
        try {
          state.turn = prevTurn + 1;
          // 关键：原子提交意味着此刻 last.choiceLabel 还没写，必须把这一选择显式带进上下文，
          // 否则模型根本不知道玩家刚选了哪一条（正文就会换成别的动作）。
          const level = pending.damage >= LIMITS.hpStart * 0.25 ? '这一下很重'
            : pending.damage >= LIMITS.hpStart * 0.10 ? '这一下不轻'
            : pending.damage > 0 ? '只擦到一点' : '没有实质伤害';
          generated = await generateTurn({
            pendingChoice: { label: picked.label, level: level },
            pendingRisk: picked.risk
          });
        } catch (e) {
          state.turn = prevTurn;
          state.pendingRoll = pending;
          throw e;
        }
      }

      // —— 到这里才提交：此前任何失败都没有改动生命 / 危险度 / 回合数 ——
      state.pendingRoll = null;
      state.pendingPickup = null;
      state.pendingKeepsake = null;
      state.hp = hpAfterDamage;
      state.danger = dangerBefore + riskSpec.dangerStep;

      let cardGained = null;
      if (pending.wonCard) {
        cardGained = {
          name: (pickup && pickup.name) || FALLBACK_CARDS[Math.floor(rng() * FALLBACK_CARDS.length)],
          note: (pickup && pickup.note) || '它替你把最坏的那一下挡了过去'
        };
        state.cards.push(cardGained);
      }

      // 关键物品：比底牌更稀有的骰子结果，拿得到就真能带出去（纯叙事收益，不改数值）
      let keepsakeGained = null;
      if (pending.wonKeepsake && keepsake && keepsake.name) {
        keepsakeGained = { name: keepsake.name, note: keepsake.note || '' };
        state.keepsakes.push({ turn: prevTurn, name: keepsakeGained.name, note: keepsakeGained.note });
      }

      let savedByCard = false;
      let consumed = null;
      if (state.hp <= 0) {
        if (state.cards.length > 0) {
          consumed = state.cards.pop();
          state.cardsUsed.push({ turn: prevTurn, name: consumed.name });
          state.hp = 1;
          savedByCard = true;
        } else {
          state.ended = true;
        }
      }

      const last = state.recent[state.recent.length - 1];
      if (last && last.turn === prevTurn) {
        last.choiceLabel = picked.label;
        last.risk = picked.risk;
        last.roll = pending.roll;
        last.damage = pending.damage;
        last.cardGained = cardGained ? cardGained.name : null;
        last.savedByCard = savedByCard;
        last.cardUsed = consumed ? consumed.name : null;
        last.keepsakeGained = keepsakeGained ? keepsakeGained.name : null;
      }

      const record = {
        turn: prevTurn,
        option: picked.label,
        narration: (last && last.turn === prevTurn) ? last.narration : '',
        risk: picked.risk,
        riskZh: riskSpec.zh,
        roll: pending.roll,
        multiplier: Number((pending.damage / (pending.roll || 1)).toFixed(3)),
        damage: pending.damage,
        hpBefore: hpBefore,
        hpAfter: state.hp,
        dangerBefore: dangerBefore,
        dangerAfter: state.danger,
        cardGained: cardGained ? cardGained.name : null,
        savedByCard: savedByCard,
        cardUsed: consumed ? consumed.name : null,
        keepsakeGained: keepsakeGained ? keepsakeGained.name : null
      };
      state.log.push(record);

      if (state.ended) {
        state.death = {
          turn: record.turn,
          option: record.option,
          riskZh: record.riskZh,
          roll: record.roll,
          damage: record.damage,
          hpBefore: record.hpBefore,
          dangerAfter: record.dangerAfter,
          cardsUsed: state.cardsUsed.slice(),
          keepsakes: state.keepsakes.slice(),
          facts: state.facts.slice(),
          recap: state.recap,
          seed: state.seed
        };
        return { ending: state.death, record: record, state: snapshot() };
      }

      return finishTurn(record, keepsakeGained, savedByCard, generated);
    }

    function finishTurn(record, keepsakeGained, savedByCard, generated) {
      // 底牌替死之后，下一回合的叙述要承接「你活下来了」
      state.review = reviewTurn(generated.turn, generated.degraded);
      acceptTurn(generated.turn);
      state.pendingPickup = generated.turn.pickup;
      state.pendingKeepsake = generated.turn.keepsake;

      return {
        turn: state.turn,
        narration: state.narration,
        options: state.options,
        record: record,
        savedByCard: savedByCard,
        keepsake: keepsakeGained,
        degraded: generated.degraded,
        state: snapshot()
      };
    }

    return {
      start: start,
      step: step,
      snapshot: snapshot,
      restore: restore,
      getState: function () { return state; }
    };
  }

  /* ------------------------------------------------------------------ *
   * 战报
   * ------------------------------------------------------------------ */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function stamp(iso) {
    const d = iso ? new Date(iso) : new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
  }

  function toMarkdown(run) {
    const s = run.state || run;
    const lines = [];
    lines.push('# 活不过今晚 · 战报');
    lines.push('');
    lines.push('- 种子：' + s.seed);
    lines.push('- 回合数：' + (s.log ? s.log.length : s.turn) + ' 回合');
    lines.push('- 结束时生命：' + s.hp + ' / ' + LIMITS.hpStart);
    lines.push('- 结束时危险度：' + s.danger);
    if (s.death) {
      lines.push('- 死因：第 ' + s.death.turn + ' 回合选择「' + s.death.option + '」（' + s.death.riskZh + '档），掷出 ' +
        s.death.roll + '，受到 ' + s.death.damage + ' 点伤害');
    }
    lines.push('');
    lines.push('## 逐回合');
    lines.push('');
    lines.push('| 回合 | 选择 | 风险档 | 骰值 | 伤害 | 生命 | 危险度 | 底牌 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    const log = s.log || [];
    log.forEach(function (r) {
      const card = r.cardGained ? '＋' + r.cardGained : (r.cardUsed ? '－' + r.cardUsed : '');
      lines.push('| ' + r.turn + ' | ' + r.option + ' | ' + r.riskZh + ' | ' + r.roll + ' | ' + r.damage +
        ' | ' + r.hpAfter + ' | ' + r.dangerAfter + ' | ' + card + ' |');
    });
    if (s.cardsUsed && s.cardsUsed.length) {
      lines.push('');
      lines.push('## 替你死过的底牌');
      lines.push('');
      s.cardsUsed.forEach(function (c) { lines.push('- 第 ' + c.turn + ' 回合：' + c.name); });
    }
    if (s.keepsakes && s.keepsakes.length) {
      lines.push('');
      lines.push('## 你带出来的东西');
      lines.push('');
      s.keepsakes.forEach(function (k) { lines.push('- 第 ' + k.turn + ' 回合：' + k.name + (k.note ? '（' + k.note + '）' : '')); });
    } else {
      lines.push('');
      lines.push('## 你带出来的东西');
      lines.push('');
      lines.push('- 无。这一晚什么都没能带走。');
    }
    if (s.facts && s.facts.length) {
      lines.push('');
      lines.push('## 无法挽回的事');
      lines.push('');
      s.facts.forEach(function (f) { lines.push('- 第 ' + f.turn + ' 回合：' + f.text); });
    }
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push('内容由 AI 实时生成。');
    return lines.join('\n');
  }

  /* 纯正文导出：给 tools/noai-probe.mjs 回放用（表格和元数据都会干扰扫描） */
  function narrationDump(run) {
    const s = run.state || run;
    const lines = [];
    lines.push('# ' + (s.seed || ''));
    lines.push('');
    (s.log || []).forEach(function (r) {
      lines.push('=== 第 ' + r.turn + ' 回合 ===');
      lines.push(r.narration || '（这一回合没有存正文）');
      lines.push('');
    });
    if (!lines.length) lines.push('（没有正文）');
    return lines.join('\n');
  }

  function shareText(s) {
    const s2 = s.state || s;
    const turns = s2.log ? s2.log.length : s2.turn;
    return [
      '《活不过今晚》',
      '我撑了 ' + turns + ' 个回合，最后没能走出那一晚。',
      '种子：' + s2.seed,
      '用同一种子开局，你会走进一个相近但不相同的夜晚。'
    ].join('\n');
  }

  /* ------------------------------------------------------------------ *
   * 流式正文的增量抽取（UI 用；纯函数，可测）
   * ------------------------------------------------------------------ */
  function extractNarration(buffer) {
    if (typeof buffer !== 'string') return '';
    const key = buffer.indexOf('"narration"');
    if (key === -1) return '';
    let i = buffer.indexOf('"', key + '"narration"'.length);
    if (i === -1) return '';
    i += 1;
    let out = '';
    let esc = false;
    for (; i < buffer.length; i++) {
      const ch = buffer[i];
      if (esc) {
        if (ch === 'n') out += '\n';
        else if (ch === 't') out += '\t';
        else if (ch === '"') out += '"';
        else if (ch === '\\') out += '\\';
        else if (ch === 'u' && buffer.length >= i + 5) {
          const hex = buffer.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4; }
        }
        esc = false;
        continue;
      }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') return out;
      out += ch;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 错误分类（UI 层用它决定文案与重试次数）
   * ------------------------------------------------------------------ */
  const ERROR_ZH = {
    auth: 'Key 无效或没有权限',
    rate: '额度或频率受限',
    network: '网络连接失败',
    server: '服务端出错',
    format: '当前模型不支持 JSON 输出',
    unknown: '请求失败'
  };

  function classifyError(status, message) {
    const msg = String(message || '');
    if (/response_format/i.test(msg) && (status === 400 || status === 422)) {
      return { kind: 'format', retry: 0, dropFormat: true, zh: ERROR_ZH.format };
    }
    if (status === 401 || status === 403) return { kind: 'auth', retry: 0, dropFormat: false, zh: ERROR_ZH.auth };
    if (status === 429) return { kind: 'rate', retry: 1, dropFormat: false, zh: ERROR_ZH.rate };
    if (status === 0 || status === undefined || status === null) {
      return { kind: 'network', retry: 2, dropFormat: false, zh: ERROR_ZH.network };
    }
    if (status >= 500) return { kind: 'server', retry: 2, dropFormat: false, zh: ERROR_ZH.server };
    return { kind: 'unknown', retry: 0, dropFormat: false, zh: ERROR_ZH.unknown };
  }

  return {
    RISK: RISK,
    NARRATOR_CARD: NARRATOR_CARD,
    noaiAvailable: !!(NOAI && NOAI.available),
    noaiVersion: NOAI ? NOAI.LEXICON_VERSION : null,
    RISK_KEYS: RISK_KEYS,
    LIMITS: LIMITS,
    SEED_POOL: SEED_POOL,
    ungroundedOptions: ungroundedOptions,
    validFact: validFact,
    repeatedSentences: repeatedSentences,
    KEYWORDS: KEYWORDS,
    NEUTRAL_LINE: NEUTRAL_LINE,
    NEUTRAL_OPTIONS: NEUTRAL_OPTIONS,
    mulberry32: mulberry32,
    hashSeed: hashSeed,
    rollFor: rollFor,
    damageFor: damageFor,
    parseTurn: parseTurn,
    trimNarration: trimNarration,
    repeatedPhrases: repeatedPhrases,
    closeSentence: closeSentence,
    screen: screen,
    classifyError: classifyError,
    buildMessages: buildMessages,
    repairMessages: repairMessages,
    systemPrompt: systemPrompt,
    contextBlock: contextBlock,
    statusBlock: statusBlock,
    factsBlock: factsBlock,
    createEngine: createEngine,
    toMarkdown: toMarkdown,
    narrationDump: narrationDump,
    similarOptions: similarOptions,
    shareText: shareText,
    stamp: stamp,
    extractNarration: extractNarration
  };
});
