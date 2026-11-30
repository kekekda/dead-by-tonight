/* tests/ui-boot.test.mjs —— 界面启动冒烟测试
 *
 * 为什么要有这个：界面代码在真浏览器里从来没跑过，而「别人打开是一片空白」这类
 * 故障最可能就藏在启动路径里（引用了不存在的 #id、boot 里抛异常、渲染函数拿不到节点）。
 * 这里用一个极小的 DOM 垫片把 index.html 里的 UI 脚本跑起来，断言：
 *   ① 所有被引用的 #id 都真实存在（静态核对，不需要 DOM）
 *   ② boot() 能跑完，首屏停在「设置」而不是崩掉
 *   ③ 填 Key → 存好 → 醒过来 → 点选项，整条链路能走完（fetch 用假 SSE 流）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/** 取出最后一个 <script> 块（内联 UI 脚本） */
function uiScript(source) {
  const end = source.lastIndexOf('</script>');
  const start = source.lastIndexOf('<script>', end);
  return source.slice(start + '<script>'.length, end);
}

const UI = uiScript(html);

/* ---------------- ① 静态核对：引用的 id 都要存在 ---------------- */
test('UI 里引用的每个 #id 都在 HTML 里存在', () => {
  const declared = new Set();
  const re = /id="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) declared.add(m[1]);

  const referenced = new Set();
  const re2 = /\$\('#([^']+)'\)/g;
  while ((m = re2.exec(UI)) !== null) referenced.add(m[1]);

  const missing = [...referenced].filter((id) => !declared.has(id));
  assert.deepEqual(missing, [], '引用了不存在的 #id：' + missing.join(', '));
  assert.ok(referenced.size > 20, '应当扫到不少 id，实测 ' + referenced.size);
});

/* ---------------- 极小 DOM 垫片 ---------------- */
function makeDom(source) {
  const ids = new Set();
  const re = /id="([^"]+)"/g;
  let m;
  while ((m = re.exec(source)) !== null) ids.add(m[1]);

  const listeners = new Map();
  function makeEl(id) {
    const el = {
      _id: id,
      tagName: 'DIV',
      value: '',
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      className: '',
      dataset: {},
      children: [],
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
        contains(c) { return this._s.has(c); }
      },
      addEventListener(type, fn) {
        const key = id + ':' + type;
        if (!listeners.has(key)) listeners.set(key, []);
        listeners.get(key).push(fn);
      },
      removeEventListener() {},
      appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
      remove() {},
      click() { fire(el, 'click'); },
      querySelector() { return makeEl('__virtual'); },
      querySelectorAll() { return []; },
      focus() {},
      select() {}
    };
    return el;
  }

  const registry = new Map();
  ids.forEach((id) => registry.set(id, makeEl(id)));
  registry.set('__body', makeEl('__body'));
  let createdSeq = 0;

  function fire(el, type) {
    const key = el._id + ':' + type;
    (listeners.get(key) || []).forEach((fn) => fn({ target: el, preventDefault() {} }));
  }

  const documentObj = {
    readyState: 'complete',
    title: '',
    body: registry.get('__body'),
    createElement(tag) { createdSeq += 1; const e = makeEl('created-' + tag + '-' + createdSeq); e.tagName = tag.toUpperCase(); return e; },
    querySelector(sel) {
      if (typeof sel === 'string' && sel[0] === '#') return registry.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {}
  };

  const storage = new Map();
  const windowObj = {
    document: documentObj,
    __HBJ_LOCAL__: undefined,
    matchMedia() { return { matches: false, addEventListener() {} }; },
    localStorage: {
      getItem(k) { return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem(k) { storage.delete(k); }
    },
    navigator: { clipboard: null },
    alert() {},
    URL: { createObjectURL() { return 'blob:x'; }, revokeObjectURL() {} },
    Blob: function Blob() {},
    setTimeout,
    clearTimeout,
    TextDecoder: globalThis.TextDecoder
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;

  return { windowObj, documentObj, registry, fire, listeners, storage };
}

/** 造一个 SSE 响应，内容是一份合法的回合契约 */
function sseResponse(payload) {
  const text = 'data: ' + JSON.stringify({ choices: [{ delta: { content: payload } }] }) + '\n\ndata: [DONE]\n\n';
  const bytes = new TextEncoder().encode(text);
  let sent = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        return {
          read() {
            if (sent) return Promise.resolve({ done: true, value: undefined });
            sent = true;
            return Promise.resolve({ done: false, value: bytes });
          }
        };
      }
    },
    text: () => Promise.resolve('')
  };
}

function turnPayload(scene) {
  return JSON.stringify({
    narration: '楼梯比你记得的多出两阶。你数到第三遍，确认没数错，然后把手按在扶手上，木头是温的。',
    scene: scene || '走廊',
    options: [
      { label: '贴着墙走过去', risk: 'safe' },
      { label: '推门进去', risk: 'risky' },
      { label: '直接从窗口翻出去', risk: 'deadly' }
    ],
    recap: '你在一栋不断变长的房子里往上走。'
  });
}

/* ---------------- ②③ 启动与一条完整链路 ---------------- */
test('boot 不抛异常，且首屏停在设置页', async () => {
  const dom = makeDom(html);
  const engineStub = {
    RISK: { safe: { zh: '安全' }, risky: { zh: '冒险' }, deadly: { zh: '致命' } },
    LIMITS: { hpStart: 260, dangerWarn: 40, dangerDivisor: 40 },
    SEED_POOL: ['样本种子'],
    classifyError: () => ({ kind: 'unknown', retry: 0, zh: '失败' }),
    extractNarration: () => '',
    stamp: () => '20261129-0000',
    toMarkdown: () => '# x',
    shareText: () => 'x',
    createEngine: () => ({
      start: async () => ({ seed: 's', turn: 1, narration: 'n', options: [], degraded: false }),
      step: async () => ({}),
      snapshot: () => ({ turn: 1, hp: 260, danger: 0, cards: [], options: [], log: [], aiScores: {}, narration: 'n' }),
      restore() {},
      getState: () => ({ turn: 1, hp: 260, danger: 0, cards: [], options: [] })
    })
  };

  const fn = new Function('window', 'document', 'globalThis', 'console',
    'var HBJ = arguments[4];' + UI);
  // 上面把 HBJ 作为第 5 个参数传入
  assert.doesNotThrow(() => {
    fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, engineStub);
  }, 'UI 脚本加载时不该抛异常');

  const setup = dom.registry.get('screen-setup');
  const start = dom.registry.get('screen-start');
  assert.ok(setup.classList.contains('on'), '没有 Key 时首屏应是设置页');
  assert.ok(!start.classList.contains('on'), '不该直接进开局页');
});

test('填 Key → 存好 → 醒过来 → 点选项：整条链路不崩', async () => {
  const dom = makeDom(html);
  const calls = [];
  dom.windowObj.fetch = async () => { calls.push(1); return sseResponse(turnPayload('走廊')); };

  // 用真引擎，只把 fetch 换成假的 SSE
  const realEngine = (await import('../engine.js')).default;
  const fn = new Function('window', 'document', 'globalThis', 'console', 'HBJ', 'fetch', UI);
  fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, realEngine, dom.windowObj.fetch);

  assert.ok(dom.registry.get('screen-setup').classList.contains('on'));

  // 填 Key
  dom.registry.get('cfg-key').value = 'test-key-not-real';
  await dom.fire(dom.registry.get('btn-save'), 'click');
  assert.ok(dom.registry.get('screen-start').classList.contains('on'), '存好 Key 后应进开局页');

  // 醒过来
  dom.registry.get('seed-input').value = '测试种子：会生长的房子';
  await dom.fire(dom.registry.get('btn-start'), 'click');
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(dom.registry.get('screen-game').classList.contains('on'), '开局后应进游戏页');
  assert.ok(dom.registry.get('narration').textContent.length > 10, '正文应已渲染');
  assert.ok(calls.length >= 1, '应发生至少一次 fetch');
  assert.ok(dom.registry.get('options').children.length === 3, '应渲染三个选项，实测 ' + dom.registry.get('options').children.length);
  const optHtml = dom.registry.get('options').children.map((c) => c.innerHTML).join('');
  assert.match(optHtml, /安全|冒险|致命/, '选项上要标风险档');
  assert.ok(!/生命|血量|伤害|−\d/.test(optHtml), '选项上不该出现任何数值');
  assert.equal(dom.registry.get('status-line'), undefined, '游戏页不该再有状态行');
  const gameHtml = dom.registry.get('screen-game').innerHTML;
  assert.ok(!/生命|危险度|底牌/.test(gameHtml), '游戏页不该显示生命/危险度/底牌');
  assert.ok(!/掷出|倍率/.test(gameHtml), '游戏页不该显示掷骰明细');

  // 点第一个选项：应先把选择回显出来，再推进
  assert.equal(dom.registry.get('choice-echo').textContent, '', '开局时不该有回显');
  const firstOpt = dom.registry.get('options').children[0];
  await dom.fire(firstOpt, 'click');
  await new Promise((r) => setTimeout(r, 40));
  assert.match(dom.registry.get('choice-echo').textContent, /^你选择了「.+」$/, '点了之后应回显选择');
  assert.ok(dom.registry.get('narration').textContent.length > 10, '推进后正文应更新');
});

test('引擎缺失时给一句能读懂的话，而不是「点什么都没反应」', () => {
  const dom = makeDom(html);
  const fn = new Function('window', 'document', 'globalThis', 'console', 'HBJ', UI);
  assert.doesNotThrow(() => {
    fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, undefined);
  }, '缺引擎时也不该抛异常');

  const banner = dom.registry.get('boot-error');
  assert.ok(banner, '应有 #boot-error 节点');
  assert.equal(banner.hidden, false, '应把提示显出来');
  assert.match(banner.textContent, /index\.html/);
  assert.match(banner.textContent, /dist\/活不过今晚\.html/);
});

test('开局页与游戏页都能看到三档规则', () => {
  const start = html.slice(html.indexOf('id="screen-start"'), html.indexOf('id="screen-game"'));
  const game = html.slice(html.indexOf('id="screen-game"'), html.indexOf('id="screen-death"'));
  [start, game].forEach((block, i) => {
    const where = i === 0 ? '开局页' : '游戏页';
    assert.ok(block.includes('三档'), where + '应写明三档');
    assert.ok(block.includes('慢慢地死'), where + '应说明一直选安全会慢慢死');
    assert.ok(block.includes('带出'), where + '应说明只有冒险/致命才可能拿到东西');
    assert.ok(block.includes('底牌') && block.includes('替你死一次'), where + '必须解释底牌是干什么的');
    assert.ok(block.includes('撑不长'), where + '应说明致命档更短命');
    ['安全', '冒险', '致命'].forEach((k) => assert.ok(block.includes(k), where + '应提到「' + k + '」'));
  });
});

test('结局页把「带出过几件东西」当记分板', () => {
  assert.ok(html.includes('一共带出过'), '结局页应有累计记分');
  assert.ok(html.includes('两手空空'), '什么都没带出时也要说');
  assert.ok(html.includes("tally: 'hbj.tally'"), '应把累计写进本地存储');
});

test('讣告写得正经，且游戏页能查「再也收不回去的事」', () => {
  assert.ok(html.includes('讣　告'), '终局标题应是讣告');
  assert.ok(html.includes('再也收不回去的事'), '游戏页应有事实清单入口');
  assert.ok(html.includes('id="facts-list"'), '事实清单要有容器');
  const death = html.slice(html.indexOf('id="screen-death"'));
  assert.ok(/卒于今夜/.test(death) || /卒于今夜/.test(html), '终局正文应是讣告体');
});

test('接口预设按钮只列实测能浏览器直连的三家', async () => {
  const dom = makeDom(html);
  const engineStub = {
    RISK: { safe: { zh: '安全' }, risky: { zh: '冒险' }, deadly: { zh: '致命' } },
    LIMITS: { hpStart: 260, dangerWarn: 40, dangerDivisor: 40 },
    SEED_POOL: ['样本种子'],
    classifyError: () => ({ kind: 'unknown', retry: 0, zh: '失败' }),
    extractNarration: () => '',
    stamp: () => '20261130-0000',
    toMarkdown: () => '# x',
    shareText: () => 'x',
    narrationDump: () => 'x',
    createEngine: () => ({ getState: () => ({ turn: 1, hp: 260, danger: 0, cards: [], options: [], log: [], facts: [] }),
      snapshot: () => ({ turn: 1, hp: 260, danger: 0, cards: [], options: [], log: [], facts: [], aiScores: {} }) })
  };
  const fn = new Function('window', 'document', 'globalThis', 'console', 'HBJ', 'location', UI);
  fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, engineStub, { protocol: 'https:' });

  await dom.fire(dom.registry.get('preset-openrouter'), 'click');
  assert.equal(dom.registry.get('cfg-base').value, 'https://openrouter.ai/api/v1');
  assert.ok(dom.registry.get('cfg-model').value.includes('free'), 'OpenRouter 预设应给免费模型');

  await dom.fire(dom.registry.get('preset-dashscope'), 'click');
  assert.equal(dom.registry.get('cfg-base').value, 'https://dashscope.aliyuncs.com/compatible-mode/v1');

  // 智谱免费但没有 CORS 头，不许出现在预设里
  assert.ok(!html.includes('open.bigmodel.cn'), '不该把无 CORS 的免费服务做成预设');
});

/* ---------------- 连通性自检 ---------------- */
async function bootForDiag(fetchImpl, locationObj) {
  const dom = makeDom(html);
  const realEngine = (await import('../engine.js')).default;
  const fn = new Function('window', 'document', 'globalThis', 'console', 'HBJ', 'fetch', 'location', UI);
  fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, realEngine, fetchImpl, locationObj);
  dom.registry.get('cfg-key').value = 'test-key-not-real';
  dom.registry.get('cfg-base').value = 'https://api.deepseek.com/v1';
  dom.registry.get('cfg-model').value = 'deepseek-chat';
  await dom.fire(dom.registry.get('btn-diag'), 'click');
  await new Promise((r) => setTimeout(r, 20));
  return dom.registry.get('cfg-diag').textContent;
}

test('自检：401 会明确说「Key 无效」，而不是一句「网络失败」', async () => {
  const text = await bootForDiag(async () => ({
    ok: false,
    status: 401,
    headers: { get: () => 'application/json' },
    text: async () => '{"error":{"message":"Authentication Fails"}}'
  }), { protocol: 'https:' });
  assert.match(text, /Key 无效|没有权限/);
  assert.match(text, /401/);
  assert.match(text, /余额/);
});

test('自检：请求被浏览器挡住时，会按 file:// 给出可执行的话', async () => {
  const boom = async () => { throw new TypeError('Failed to fetch'); };
  const fileText = await bootForDiag(boom, { protocol: 'file:' });
  assert.match(fileText, /file:\/\//);
  assert.match(fileText, /https/);

  const httpsText = await bootForDiag(boom, { protocol: 'https:' });
  assert.match(httpsText, /接口地址|允许浏览器直连/);
  assert.ok(!/双击/.test(httpsText), '不是 file:// 时不该提双击');
});

test('自检：通了会给出耗时与模型名', async () => {
  const text = await bootForDiag(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({ choices: [{ message: { content: 'pong' } }] })
  }), { protocol: 'https:' });
  assert.match(text, /通了/);
  assert.match(text, /deepseek-chat/);
});

test('自检：Key 没填时不去发请求', async () => {
  const dom = makeDom(html);
  const realEngine = (await import('../engine.js')).default;
  let called = 0;
  const fn = new Function('window', 'document', 'globalThis', 'console', 'HBJ', 'fetch', 'location', UI);
  fn.call(dom.windowObj, dom.windowObj, dom.documentObj, dom.windowObj, console, realEngine,
    async () => { called += 1; return {}; }, { protocol: 'https:' });
  await dom.fire(dom.registry.get('btn-diag'), 'click');
  assert.equal(called, 0, '没填 Key 就不该发请求');
  assert.match(dom.registry.get('cfg-diag').textContent, /先把 Key 填上/);
});
