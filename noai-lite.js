/* noai-lite.js —— 结构性去 AI 味扫描（纯本地、零模型、零网络）
 *
 * 来源与许可：port of dsh-novel-forge v1.11.1 `lib/noai.js`（Apache-2.0，
 * 见 vendor/LICENSE-dsh-novel-forge）。算法、词库、权重与原实现一致；
 * 本文件对原文件的改动只有三处，且都在头部注释与本段说明里记录了：
 *   1. ESM → UMD（浏览器经典脚本 + node 双用；file:// 下浏览器禁止 module）；
 *   2. 词库从 import JSON 改为注入（noai-data.js，见 tools/gen-noai-data.mjs）；
 *   3. 新增 scanShort / shingleOverlap / review 三个面向「每回合 300–600 字」的函数，
 *      原实现假设一「章」几千字，短样本上部分维度是噪声（见下）。
 * splitParagraphs / maskWhitelistSpans 原实现在 lib/paragraphs.js 与
 * lib/style-whitelist.js，这里按同口径重写了最小版本。
 *
 * 八维（越高越 AI）：cliche 模板句 / stock 库存词密度 / emotion 情绪直写 /
 * template 句式模板+标点滥用 / structure 段落句长方差 / dilution 信息稀释 /
 * formula 断章公式 / defaultword AI 默认值词。判定结果只是证据，不是判决。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./noai-data.js'));
  } else {
    root.HBJ_NOAI = factory(root.__HBJ_LEXICONS__);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (DATA) {
  'use strict';

  if (!DATA || !DATA.noai) {
    // 词库没加载上时不要炸整个游戏：扫描退化为「不判定」
    return {
      available: false,
      scan: function () { return null; },
      scanShort: function () { return null; },
      scanPhrases: function () { return { counts: {}, issues: [] }; },
      shingleOverlap: function () { return 0; },
      review: function () { return null; },
      LEXICON_VERSION: null
    };
  }

  const lexicon = DATA.noai;
  const styleLexicon = DATA.style || null;

  /* ---------------- 词库口径（与原实现一致） ---------------- */
  function ruleText(entry) { return typeof entry === 'string' ? entry : entry.pattern; }

  function entryQualifies(count, chars, entry) {
    if (typeof entry === 'string') return count > 0;
    if (entry.enabled === false) return false;
    if (count <= 0) return false;
    const minHits = Number.isFinite(entry.minHits) ? entry.minHits : 1;
    if (count < minHits) return false;
    const perKilo = Number.isFinite(entry.perKilo) ? entry.perKilo : 0;
    if (perKilo <= 0) return true;
    if (chars <= 0) return false;
    return (count * 1000) / chars >= perKilo;
  }

  function clamp01(x) { return Math.max(0, Math.min(1, x)); }

  function densityScore(count, chars, t0, t1) {
    if (chars === 0) return 0;
    const per1k = (count * 1000) / chars;
    return Math.round(100 * clamp01((per1k - t0) / (t1 - t0)));
  }

  function lineOf(text, index) {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1;
    return line;
  }

  function std(values) {
    if (values.length < 2) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
    return Math.sqrt(variance);
  }

  function coefficientOfVariation(values) {
    if (values.length === 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    if (mean === 0) return 0;
    return std(values) / mean;
  }

  function countAll(text, needle) {
    const hay = String(text == null ? '' : text);
    const n = String(needle == null ? '' : needle);
    if (n === '') return 0;
    let count = 0;
    let idx = hay.indexOf(n);
    while (idx !== -1) { count += 1; idx = hay.indexOf(n, idx + n.length); }
    return count;
  }

  function scoreFromCv(cv) {
    return Math.round(95 * clamp01((0.55 - cv) / 0.55)) + 5 * (cv < 0.1 ? 1 : 0);
  }

  /* ---------------- 两个被依赖的小工具（同口径最小实现） ---------------- */
  function splitParagraphs(text) {
    return String(text == null ? '' : text)
      .replace(/\r/g, '')
      .split(/\n+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 0; });
  }

  const MASK_CHAR = '\u0000';

  function maskWhitelistSpans(text, whitelist) {
    let out = String(text == null ? '' : text);
    const list = Array.isArray(whitelist) ? whitelist : [];
    for (let i = 0; i < list.length; i += 1) {
      const span = String(list[i] || '');
      if (!span) continue;
      out = out.split(span).join(MASK_CHAR.repeat(span.length));
    }
    return { text: out };
  }

  function emptyCategories() {
    return {
      cliche: { score: 0, total: 0, hits: [] },
      stock: { score: 0, total: 0, hits: [] },
      emotion: { score: 0, total: 0, hits: [] },
      template: { score: 0, paired: 0, summary: 0, ellipsis: 0, dash: 0, hits: [] },
      structure: { score: 0, paraCount: 0, avgPara: 0, paraCv: 0, sentCv: 0 },
      dilution: { score: 0, bigramRate: 0, dePerSentence: 0 },
      formula: { score: 0, endFormula: false, exclaimShort: 0, exclaimRatio: 0 },
      defaultword: { score: 0, total: 0, hits: [] }
    };
  }

  const WEIGHTS = { cliche: 0.17, stock: 0.12, emotion: 0.12, template: 0.17, structure: 0.15, dilution: 0.11, formula: 0.09, defaultword: 0.07 };
  const LEVELS = [[20, '清爽'], [40, '轻微'], [60, '明显'], [Number.POSITIVE_INFINITY, '严重']];

  /* ---------------- 八维扫描（与原实现逐条对齐） ---------------- */
  function scan(text, opts) {
    const o = opts || {};
    const topK = o.topK || 8;
    const whitelist = o.whitelist || [];
    const raw = maskWhitelistSpans(String(text == null ? '' : text), whitelist).text;
    const chars = raw.replace(/\s/g, '').length;
    if (chars === 0) {
      return { score: 0, level: '清爽', chars: 0, categories: emptyCategories(), topIssues: ['（空文本）'] };
    }

    // ① cliche 模板句
    const clicheHits = [];
    let clicheCount = 0;
    lexicon.cliche.forEach(function (entry) {
      const phrase = ruleText(entry);
      let count = 0;
      const lines = [];
      let idx = raw.indexOf(phrase);
      while (idx !== -1) {
        count += 1;
        if (lines.length < 3) lines.push(lineOf(raw, idx));
        idx = raw.indexOf(phrase, idx + phrase.length);
      }
      if (entryQualifies(count, chars, entry)) { clicheCount += count; clicheHits.push({ term: phrase, count: count, lines: lines }); }
    });
    clicheHits.sort(function (a, b) { return b.count - a.count; });
    const clicheScore = densityScore(clicheCount, chars, 0.8, 6);

    // ② stock 库存词
    const stockHits = [];
    let stockCount = 0;
    lexicon.stock.forEach(function (entry) {
      const term = ruleText(entry);
      const count = countAll(raw, term);
      if (entryQualifies(count, chars, entry)) {
        stockCount += count;
        stockHits.push({ term: term, count: count, per1k: Math.round(((count * 1000) / chars) * 10) / 10 });
      }
    });
    stockHits.sort(function (a, b) { return b.count - a.count; });
    const stockScore = densityScore(stockCount, chars, 6, 22);

    // ③ emotion 情绪直写
    const emotionHits = [];
    let emotionCount = 0;
    const emotionRules = []
      .concat((lexicon.emotion.patterns || []).map(function (entry) { return { entry: entry, source: ruleText(entry) }; }))
      .concat((lexicon.emotion.singles || []).map(function (entry) {
        return { entry: entry, source: ruleText(entry).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
      }));
    emotionRules.forEach(function (rule) {
      const re = new RegExp(rule.source, 'g');
      const found = [];
      let m = re.exec(raw);
      while (m !== null) { found.push({ match: m[0], index: m.index }); m = re.exec(raw); }
      if (!entryQualifies(found.length, chars, rule.entry)) return;
      emotionCount += found.length;
      found.forEach(function (f) {
        if (emotionHits.length < topK * 2) emotionHits.push({ match: f.match, line: lineOf(raw, f.index) });
      });
    });
    const emotionScore = densityScore(emotionCount, chars, 0.5, 5);

    // ④ template 句式模板 + 标点滥用
    const templateHits = [];
    let pairedCount = 0;
    (lexicon.templates.paired || []).forEach(function (p) {
      const matches = raw.match(new RegExp(p.regex, 'g')) || [];
      if (entryQualifies(matches.length, chars, p)) { pairedCount += matches.length; templateHits.push({ term: p.name, count: matches.length }); }
    });
    let summaryCount = 0;
    (lexicon.templates.summaryPatterns || []).forEach(function (p) {
      const matches = raw.match(new RegExp(p.regex, 'g')) || [];
      if (entryQualifies(matches.length, chars, p)) { summaryCount += matches.length; templateHits.push({ term: p.name, count: matches.length }); }
    });
    const markers = lexicon.templates.markers || {};
    const ellipsis = countAll(raw, markers.ellipsis || '…');
    const dash = countAll(raw, markers.dash || '—');
    const per1kEll = (ellipsis * 1000) / chars;
    const per1kDash = (dash * 1000) / chars;
    templateHits.push({ term: '省略号……', count: ellipsis }, { term: '破折号——', count: dash });
    const templateScore = Math.min(100, Math.round(
      densityScore(pairedCount, chars, 0.4, 3) * 0.4
      + densityScore(summaryCount, chars, 0.3, 2.5) * 0.25
      + Math.min(100, per1kEll * 9) * 0.2
      + Math.min(100, per1kDash * 9) * 0.15
    ));

    // ⑤ structure 段落/句长方差
    const paragraphs = splitParagraphs(raw);
    const paraLens = paragraphs.map(function (p) { return p.replace(/\s/g, '').length; });
    const sentences = raw.split(/[。！？!?…]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
    const sentLens = sentences.map(function (s) { return s.replace(/\s/g, '').length; });
    const paraCv = coefficientOfVariation(paraLens);
    const sentCv = coefficientOfVariation(sentLens);
    const structureScore = Math.round(scoreFromCv(paraCv) * 0.6 + scoreFromCv(sentCv) * 0.4);

    // ⑥ dilution 信息稀释
    const clean = raw.replace(/\s/g, '');
    const narrationOnly = raw.split('\n').filter(function (l) { return !/[「『“"]/.test(l); }).join('\n').replace(/\s/g, '');
    const bigramSource = narrationOnly.length >= 40 ? narrationOnly : '';
    const bigrams = new Map();
    for (let i = 0; i < bigramSource.length - 1; i += 1) {
      const bg = bigramSource.slice(i, i + 2);
      bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
    }
    let repeated = 0;
    let total = 0;
    bigrams.forEach(function (c) { total += c; if (c > 1) repeated += c - 1; });
    const bigramRate = total === 0 ? 0 : repeated / total;
    const deCount = countAll(clean, '的');
    const dePerSent = sentences.length === 0 ? 0 : deCount / sentences.length;
    const dilutionScore = Math.round(
      Math.min(100, Math.max(0, (bigramRate - 0.18) * 480)) * 0.6
      + Math.min(100, Math.max(0, (dePerSent - 2.2) * 40)) * 0.4
    );

    // ⑦ formula 断章公式
    const endingPara = paragraphs[paragraphs.length - 1] || '';
    const endSents = endingPara.split(/[。…]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
    const lastSent = (endSents[endSents.length - 1] || '').replace(/[」”"]$/, '');
    const endFormula = /[！!]\s*$/.test(lastSent) && lastSent.replace(/[！!]/g, '').replace(/\s/g, '').length <= 24;
    const exclaimShort = sentences.filter(function (s) { return s.length <= 24 && /[！!]\s*$/.test(s); }).length;
    const exclaimRatio = sentences.length === 0 ? 0 : exclaimShort / sentences.length;
    const formulaScore = Math.round((endFormula ? 60 : 0) + Math.min(40, Math.max(0, (exclaimRatio - 0.03) * 320)));

    // ⑧ defaultword AI 默认值词
    const defaultwordHits = [];
    let defaultwordCount = 0;
    lexicon.defaultword.forEach(function (entry) {
      const term = ruleText(entry);
      const count = countAll(raw, term);
      if (entryQualifies(count, chars, entry)) {
        defaultwordCount += count;
        defaultwordHits.push({ term: term, count: count, per1k: Math.round(((count * 1000) / chars) * 10) / 10 });
      }
    });
    defaultwordHits.sort(function (a, b) { return b.count - a.count; });
    const defaultwordScore = defaultwordCount < 3 || chars < 800 ? 0 : densityScore(defaultwordCount, chars, 1, 5);

    const categories = {
      cliche: { score: clicheScore, total: clicheCount, hits: clicheHits.slice(0, topK) },
      stock: { score: stockScore, total: stockCount, hits: stockHits.slice(0, topK) },
      emotion: { score: emotionScore, total: emotionCount, hits: emotionHits.slice(0, topK) },
      template: { score: templateScore, paired: pairedCount, summary: summaryCount, ellipsis: ellipsis, dash: dash, hits: templateHits.filter(function (h) { return h.count > 0; }).slice(0, topK) },
      structure: { score: structureScore, paraCount: paragraphs.length, avgPara: Math.round(paraLens.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, paraLens.length)), paraCv: Math.round(paraCv * 100) / 100, sentCv: Math.round(sentCv * 100) / 100 },
      dilution: { score: dilutionScore, bigramRate: Math.round(bigramRate * 1000) / 1000, dePerSentence: Math.round(dePerSent * 10) / 10 },
      formula: { score: formulaScore, endFormula: endFormula, exclaimShort: exclaimShort, exclaimRatio: Math.round(exclaimRatio * 1000) / 1000 },
      defaultword: { score: defaultwordScore, total: defaultwordCount, hits: defaultwordHits.slice(0, topK) }
    };

    const score = Math.round(
      clicheScore * WEIGHTS.cliche + stockScore * WEIGHTS.stock + emotionScore * WEIGHTS.emotion
      + templateScore * WEIGHTS.template + structureScore * WEIGHTS.structure + dilutionScore * WEIGHTS.dilution
      + formulaScore * WEIGHTS.formula + defaultwordScore * WEIGHTS.defaultword
    );
    const level = (LEVELS.find(function (pair) { return score < pair[0]; }) || [0, '严重'])[1];

    const topIssues = buildTopIssues(categories, topK);
    if (chars < 1500) topIssues.push('文本较短（' + chars + ' 字），密度类指标的参考性有限，建议以章为单位扫描');

    return { score: score, level: level, chars: chars, categories: categories, topIssues: topIssues };
  }

  function buildTopIssues(cats, topK) {
    const issues = [];
    if (cats.cliche.score >= 20) issues.push('模板句 ' + cats.cliche.total + ' 处（如「' + (cats.cliche.hits[0] ? cats.cliche.hits[0].term : '') + '」第' + (cats.cliche.hits[0] && cats.cliche.hits[0].lines ? cats.cliche.hits[0].lines[0] : '?') + '行）——整句重写，不要换词');
    if (cats.stock.score >= 20) issues.push('库存词密度过高：' + cats.stock.hits.slice(0, 4).map(function (h) { return h.term + '×' + h.count; }).join('、'));
    if (cats.emotion.score >= 20) issues.push('情绪直写 ' + cats.emotion.total + ' 处——改为动作/环境/留白暗示');
    if (cats.template.score >= 20) {
      const t = cats.template;
      if (t.paired > 0) issues.push('配对句式 ' + t.paired + ' 处——削减到每章≤1');
      if (t.summary > 0) issues.push('段尾升华腔 ' + t.summary + ' 处——删掉「这让/这使得」式总结');
      if (t.ellipsis >= 5) issues.push('省略号 ' + t.ellipsis + ' 处——留白不靠标点');
    }
    if (cats.structure.score >= 40) issues.push('段落/句长方差过低（paraCv=' + cats.structure.paraCv + ', sentCv=' + cats.structure.sentCv + '）——节奏单调，长短段交错');
    if (cats.dilution.score >= 40) issues.push('信息稀释：重复 bigram 率 ' + cats.dilution.bigramRate + '，平均每句 ' + cats.dilution.dePerSentence + ' 个「的」——删冗余修饰');
    if (cats.formula.score >= 40) {
      const f = cats.formula;
      issues.push('断章公式' + (f.endFormula ? '（章末正是「短宣言+叹号」）' : '') + '：短叹号句占比 ' + Math.round(f.exclaimRatio * 100) + '%——至少三分之一章节改为场景收束/对话收束，叹号收尾不算钩子');
    }
    if (cats.defaultword.score >= 20) {
      issues.push('AI 默认值词 ' + cats.defaultword.total + ' 处：' + cats.defaultword.hits.slice(0, 4).map(function (h) { return h.term + '×' + h.count; }).join('、') + '——换成具体的、属于这个人物的动作/部位，别用通用款');
    }
    return issues.slice(0, topK);
  }

  /* ---------------- 句式腔调判据（report-only，不进分数） ---------------- */
  function scanPhrases(text, opts) {
    const o = opts || {};
    const raw = maskWhitelistSpans(String(text == null ? '' : text), o.whitelist || []).text;
    const narration = raw.split('\n').filter(function (l) { return !/[「『“"]/.test(l); }).join('\n');
    const narrChars = narration.replace(/\s/g, '').length;

    const microHits = (narration.match(/了(?:[一两三几半])?[下阵圈道声眼口气会]/g) || []).length;
    const voiceHits = (narration.match(/(?:声音|嗓音|语气|气音)(?:不大|不高|不轻|很轻|平平|平淡)[^。！？\n]{0,14}却/g) || []).length;
    const negHits = (narration.match(/(?:没有|没|不)(?:有)?[^，。！？\n]{0,10}[,，;；]\s*(?:也)?(?:没有|没|不)[^，。！？\n]{0,12}/g) || []).length;

    const narrSentences = narration.split(/[。！？!?]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
    const lastWindow = narrSentences.slice(-3).join(' ');
    const trailerHits = (lastWindow.match(/他(?:们)?不知道的是|她(?:们)?不知道的是|殊不知|才刚刚(?:开始|拉开帷幕)|更大的(?:风暴|危机|风雨|变故)(?:正在|即将|眼看|就要)|正(?:朝|往)[^。！？\n]{0,10}压了(?:过来|过去)|多年以后/g) || []).length;

    const issues = [];
    if (microHits >= 5) issues.push('微动作补语「了下/了一下」叙述里 ' + microHits + ' 处——删掉无功能的轻量补语，把动作写具体');
    if (voiceHits >= 3) issues.push('音量反差腔「声音/语气不大…却…」' + voiceHits + ' 处——换成具体的声音细节，或干脆改动作');
    if (negHits >= 3) issues.push('否定排比「没有X也没有Y」' + negHits + ' 处——否定堆叠是腔调，直接肯定陈述');
    if (trailerHits >= 1) issues.push('预告式收尾（「他不知道的是 / 才刚刚开始 / 更大的危机」）——越过本次揭露边界，收在具体的场景/动作上');

    return { counts: { microTic: microHits, voiceContrast: voiceHits, negationPair: negHits, trailerEnding: trailerHits }, issues: issues, narrationChars: narrChars };
  }

  /* ---------------- 短文本档案（本仓新增） ----------------
   * 原实现假设一「章」几千字：structure / dilution / defaultword 三维在 300–600 字上
   * 是小样本噪声（defaultword 更是直接按 <800 字归 0）。所以给每回合的正文单开一份
   * 「短文本档案」：只用四个在短样本上稳定、且**从原始计数重算密度窗**的维，
   * 加上一个尺度无关的断章公式维，按下面的权重归一。
   *
   * 为什么必须重算密度窗而不是直接用上游的分数：上游 cliche 的窗口是 [0.8, 6]/千字，
   * 在 400 字的一回合里「命中 1 次」就等于 2.5/千字，直接把这一维推到 33 分——
   * 一句话就把分打起来，等于每回合都在报警。本仓的窗口是 [1.5, 8]，
   * 单次命中只有约 15 分，扎堆才痛。这套数字用自动对局的真实样本回放校准。 */
  const SHORT_WEIGHTS = { cliche: 0.30, stock: 0.22, emotion: 0.22, template: 0.18, formula: 0.08 };
  const SHORT_WINDOWS = {
    cliche: [1.5, 8],
    stock: [8, 26],
    emotion: [1.2, 6],
    paired: [1.2, 8],
    summary: [1.0, 6]
  };

  // 本仓补充的情绪直写模式（**非上游词库**，上游 emotion 只有 13 条，
  // 在本作的惊悚语境里覆盖不足）。false positive 由「命中即重生成一次」兜住。
  const LOCAL_EMOTION_EXTRA = [
    '感到[^，。！？\\n]{0,4}(?:恐惧|害怕|不安|绝望|愤怒|恶心|激动|紧张)',
    '(?:恐惧|寒意|凉意|暖意|不安)[^，。！？\\n]{0,3}(?:攫住|淹没|席卷|袭来|涌上|爬上|笼罩|蔓延)',
    '(?:心脏|心跳)[^，。！？\\n]{0,6}(?:狂跳|加速|剧烈|漏跳)',
    '(?:血液|浑身|全身)[^，。！？\\n]{0,4}(?:凝固|冰凉|发冷|一沉)',
    '(?:难以言喻|无法形容|说不出的|莫名的)(?:恐惧|寒意|不安|压迫)'
  ];

  function localEmotionCount(text) {
    let n = 0;
    for (let i = 0; i < LOCAL_EMOTION_EXTRA.length; i += 1) {
      const m = text.match(new RegExp(LOCAL_EMOTION_EXTRA[i], 'g'));
      if (m) n += m.length;
    }
    return n;
  }

  function scanShort(text, opts) {
    const o = opts || {};
    const full = scan(text, o);
    if (!full || !full.chars) {
      return { score: 0, level: '清爽', chars: 0, dims: { cliche: 0, stock: 0, emotion: 0, template: 0, formula: 0 }, issues: [], phraseIssues: [], full: full };
    }
    const chars = full.chars;
    const c = full.categories;
    const raw = maskWhitelistSpans(String(text == null ? '' : text), o.whitelist || []).text;

    const emotionTotal = c.emotion.total + localEmotionCount(raw);
    const ellPer1k = (c.template.ellipsis * 1000) / chars;
    const dashPer1k = (c.template.dash * 1000) / chars;
    const templateDim = Math.min(100, Math.round(
      densityScore(c.template.paired, chars, SHORT_WINDOWS.paired[0], SHORT_WINDOWS.paired[1]) * 0.4
      + densityScore(c.template.summary, chars, SHORT_WINDOWS.summary[0], SHORT_WINDOWS.summary[1]) * 0.25
      + Math.min(100, ellPer1k * 9) * 0.2
      + Math.min(100, dashPer1k * 9) * 0.15
    ));

    const dims = {
      cliche: densityScore(c.cliche.total, chars, SHORT_WINDOWS.cliche[0], SHORT_WINDOWS.cliche[1]),
      stock: densityScore(c.stock.total, chars, SHORT_WINDOWS.stock[0], SHORT_WINDOWS.stock[1]),
      emotion: densityScore(emotionTotal, chars, SHORT_WINDOWS.emotion[0], SHORT_WINDOWS.emotion[1]),
      template: templateDim,
      formula: Math.round((c.formula.endFormula ? 70 : 0) + Math.min(30, Math.max(0, (c.formula.exclaimRatio - 0.05) * 300)))
    };

    const score = Math.round(
      dims.cliche * SHORT_WEIGHTS.cliche
      + dims.stock * SHORT_WEIGHTS.stock
      + dims.emotion * SHORT_WEIGHTS.emotion
      + dims.template * SHORT_WEIGHTS.template
      + dims.formula * SHORT_WEIGHTS.formula
    );
    const level = (LEVELS.find(function (pair) { return score < pair[0]; }) || [0, '严重'])[1];

    return {
      score: score,
      level: level,
      chars: chars,
      dims: dims,
      counts: {
        cliche: c.cliche.total,
        stock: c.stock.total,
        emotion: emotionTotal,
        paired: c.template.paired,
        summary: c.template.summary,
        ellipsis: c.template.ellipsis,
        dash: c.template.dash,
        endFormula: c.formula.endFormula,
        exclaimRatio: c.formula.exclaimRatio
      },
      terms: {
        cliche: c.cliche.hits.map(function (h) { return h.term; }),
        stock: c.stock.hits.map(function (h) { return h.term; })
      },
      issues: full.topIssues,
      phraseIssues: scanPhrases(text, { whitelist: o.whitelist || [] }).issues,
      full: full
    };
  }

  /* 给模型看的「上一回合病志」——刻意不回用上游的 issue 文案：
   * 上游是写给作者看的（「至少三分之一章节改为场景收束」），
   * 这里是写给模型看的祈使句，要短、要具体、要能照着改。 */
  function feedbackLines(rev, max) {
    if (!rev) return [];
    const out = [];
    const c = rev.counts || {};
    if (rev.dims.cliche >= 20 && c.cliche > 0) {
      const terms = (rev.terms.cliche || []).slice(0, 3).join('、');
      out.push('模板句 ' + c.cliche + ' 处' + (terms ? '（' + terms + '）' : '') + '——整句重写，不要只换同义词');
    }
    if (rev.dims.stock >= 20 && c.stock > 0) {
      out.push('库存词扎堆：' + (rev.terms.stock || []).slice(0, 4).join('、') + '——这一回合不要再用这些词');
    }
    if (rev.dims.emotion >= 20 && c.emotion > 0) {
      out.push('情绪直写 ' + c.emotion + ' 处——不要写「你感到恐惧」，用动作、环境或留白逼出它');
    }
    if (rev.dims.template >= 20) {
      const bits = [];
      if (c.paired > 0) bits.push('配对句式 ' + c.paired + ' 处');
      if (c.summary > 0) bits.push('段尾升华腔 ' + c.summary + ' 处');
      if (c.ellipsis >= 3) bits.push('省略号 ' + c.ellipsis + ' 处');
      if (bits.length) out.push(bits.join('、') + '——删掉总结与排比，留白不靠标点');
    }
    if (rev.dims.formula >= 20) {
      out.push('收尾又在用「短宣言＋叹号」——这一回合收在具体的场景、动作或一句没说完的话上');
    }
    if (rev.shingle >= 0.12 && rev.shingleTurn != null) {
      out.push('这一回合与第 ' + rev.shingleTurn + ' 回合有 ' + Math.round(rev.shingle * 100) + '% 的八字片段重合——换空间、换感官、换动作，别把同一个画面再写一遍');
    }
    if (rev.phrases && rev.phrases.length) {
      rev.phrases.slice(0, 1).forEach(function (t) { out.push(t); });
    }
    return out.slice(0, max || 4);
  }

  /* ---------------- 8 字 shingle 重合率（反重复的第二道闸） ----------------
   * 比「场景标签不同」强：模型完全可以换个标签继续写同一个意象，
   * 但只要片段级重合，8 字 shingle 就会亮。返回 0–1（新的那条片段里
   * 有多少比例在旧的里出现过），Jaccard 口径。 */
  function shingles(text, n) {
    const size = n || 8;
    const set = new Set();
    const clean = String(text == null ? '' : text).replace(/\s/g, '');
    for (let i = 0; i + size <= clean.length; i += 1) set.add(clean.slice(i, i + size));
    return set;
  }

  function shingleOverlap(a, b, n) {
    const A = shingles(a, n);
    const B = shingles(b, n);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    A.forEach(function (s) { if (B.has(s)) inter += 1; });
    return inter / Math.min(A.size, B.size);
  }

  /* ---------------- 给引擎用的合成入口 ----------------
   * 返回这一回合的「病志」：分数 + 建议 + 与最近几回合的最高重合率。
   * 引擎不拿它当门禁，只把它喂进下一回合的系统提示（零额外模型调用）。 */
  function review(narration, opts) {
    const o = opts || {};
    const short = scanShort(narration, { topK: o.topK || 6, whitelist: o.whitelist || [] });
    if (!short) return null;
    const recent = Array.isArray(o.recent) ? o.recent : [];
    let maxOverlap = 0;
    let mostSimilarTurn = null;
    recent.forEach(function (r) {
      if (!r || !r.narration) return;
      const v = shingleOverlap(narration, r.narration, 8);
      if (v > maxOverlap) { maxOverlap = v; mostSimilarTurn = r.turn; }
    });
    const out = {
      score: short.score,
      level: short.level,
      chars: short.chars,
      dims: short.dims,
      counts: short.counts,
      terms: short.terms,
      issues: short.issues,
      phrases: short.phraseIssues,
      shingle: Math.round(maxOverlap * 1000) / 1000,
      shingleTurn: mostSimilarTurn
    };
    out.feedback = feedbackLines(out, o.maxFeedback || 4);
    return out;
  }

  return {
    available: true,
    LEXICON_VERSION: lexicon.version,
    STYLE_LEXICON_VERSION: styleLexicon ? styleLexicon.version : null,
    scan: scan,
    scanShort: scanShort,
    scanPhrases: scanPhrases,
    shingleOverlap: shingleOverlap,
    feedbackLines: feedbackLines,
    review: review,
    SHORT_WEIGHTS: SHORT_WEIGHTS,
    SHORT_WINDOWS: SHORT_WINDOWS,
    LOCAL_EMOTION_EXTRA: LOCAL_EMOTION_EXTRA
  };
});
