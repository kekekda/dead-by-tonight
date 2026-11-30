# 永远不要提交 API Key

这个仓库里不存在、也不应该存在任何真实密钥。`config.local.js` 已被 `.gitignore` 排除；打包产物会自动剥离它，并在生成后自检有没有漏出 `sk-` 字面量。

---

# 活不过今晚

一个没有剧本的选择式文字冒险：每一回合的场景、选项与后果都由你自己的 API Key 现场生成，你只能在一个随机选项里选一个往前走，走到主角死为止。

界面是日式极简：米白纸面、明朝体正文、全页只有一处朱红（危险度进入危险区时的数字，以及终局的那枚印章）。

## 怎么玩

**线上就能玩：<https://kekekda.github.io/dead-by-tonight/>**
（手机也能开；第一次进要填你自己的 API Key，页面不存任何东西到作者这边。）

本地三种方式，选一种：

1. **双击就能玩（推荐发给朋友的那种）**
   直接打开 `dist/活不过今晚.html`。单文件、零依赖、离线也能开；联网只为了跟模型说话。

2. **开发态**
   打开仓库根的 `index.html`（和上面是同一份界面，只是引擎没有内联，方便改代码）。
   想用本地服务起：`py -m http.server 8000`，然后访问 `http://localhost:8000/`。

3. **部署到 GitHub Pages**
   已经部署好了（根目录 main 分支）。页面本身不需要任何构建步骤。

   推代码时注意：国内网络常出现「api.github.com 通、github.com:443 被重置」，于是
   `git push` 必失败。备用通道：

   ```powershell
   $env:GH_TOKEN = (gh auth token)
   node tools/push-via-api.mjs --repo kekekda/dead-by-tonight --message "说明"
   ```

   它用 Git Data API 把当前工作区整棵打包成一个提交写进远端（本地历史不动）。
   注意两点：公开仓的 Pages 免费，**私有仓需要 GitHub Pro**；另外 `github.io` 在部分网络环境下访问不稳定，所以主渠道仍然是单文件直发。

## 先拿到一把「钥匙」

页面第一次打开会要你填三样东西：接口地址、模型、API Key。默认是 DeepSeek：

- 接口地址：`https://api.deepseek.com/v1`
- 模型：`deepseek-chat`
- Key：去 [DeepSeek 开放平台](https://platform.deepseek.com/) 注册、充值、创建

因为走的是 **OpenAI 兼容协议**，所以任何一家兼容的实现都能用（硅基流动、智谱、自建网关……），只改接口地址和模型名，代码不用动。

### 不想每次都粘 Key

在仓库根建一个 `config.local.js`（已被 git 忽略，不会进仓库、也不会进打包产物）：

```js
window.__HBJ_LOCAL__ = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '你的 Key' };
```

它的优先级最高，会覆盖页面里填的设置。**注意它是经典脚本**：`file://` 协议下浏览器禁止加载 ES module，所以这里不能写 `export`。

## 隐私

- 没有后端，没有账号，没有统计，没有请求日志。
- 你的 Key 只存在你自己浏览器的 localStorage 里，只发给你自己填的那个接口地址。
- 局中数据（种子、每回合的掷骰、战报）同样只在本地。刷新能接着上一局，关掉浏览器就只剩你自己导出的文件。

## 合规

- 页面常驻「内容由 AI 实时生成」「16+」「虚构内容，可能引起不适」。
- 生成内容经过一层本地关键词表过滤：命中就重生成一次，再命中则以中性文本降级收场。**这是最低实现，不是完整内容审查**，也拦不住语义变体。
- 本页不使用任何厂商的商标或标识，页面底部有一句事实性说明：与深度求索无隶属关系。

## 给改代码的人

目录结构与三条纪律（引擎不碰 DOM/网络/存储、死亡由代码裁定、上下文靠 recap 折叠）见：

- `CONTEXT.md` —— 术语表（本局、回合、选项、风险档、危险度、底牌、种子、recap、场景标签、终局）
- `docs/adr/0001` 死亡由代码裁定 · `0002` 无后端 + BYOK · `0003` 上下文折叠 · `0004` 发布合规
- 需求与拆票在仓库外的 `.scratch/text-adventure-v1/`（spec.md + issues/01–10）

跑测试与离线对局（本机 `npm` 已损坏，直接用 Electron 捆绑的 node，零依赖）：

```powershell
$node = "G:\ds工作区\Oh-DSH Desktop\resources\node-runtime\node.exe"
& $node --test                       # 60 个测试：契约解析 / 骰子 / 上下文折叠 / 反重复 / 内容过滤 / 战报 / 打包 / 文本质量
& $node tools/autoplay.mjs --runs 1000   # 离线跑 1000 局，统计死亡回合分布（零网络、零 token）
& $node tools/autoplay.mjs --policy safe --runs 1000   # 极端策略也必须在 200 回合内死
& $node tools/bundle.mjs             # 产出 dist/活不过今晚.html 并自检
& $node tools/noai-probe.mjs --demo  # 对照样本自检：AI 腔 vs 叙述腔的分离度
& $node tools/gen-noai-data.mjs      # 词库升级后重新生成 noai-data.js
```

`tools/autoplay.mjs` 输出什么、怎么用它调平衡：死亡回合中位数要落在 15–35；出带就改 `engine.js` 顶部的 `LIMITS`（`hpStart` / `dangerDivisor`）和 `RISK` 表，再重跑。当前基线：中位数 20（P10 16 / P90 24）。

```
engine.js             纯逻辑引擎（UMD：浏览器当经典脚本，node 里 require/import 同一份）
noai-lite.js          结构去 AI 味扫描器 + 短文本档案 + 8 字 shingle（port of novel-forge）
noai-data.js          由 vendor 词库生成的经典脚本（勿手改）
vendor/               noai 词库、文风词库与 Apache-2.0 LICENSE
index.html            界面 + provider（fetch）+ 存档
tools/autoplay.mjs    离线自动对局
tools/noai-probe.mjs  给任意文本跑扫描
tools/bundle.mjs      内联打包成单文件
tests/*.test.mjs      node:test，零依赖
dist/活不过今晚.html    分发给朋友的那个文件
```

## 文本质量是怎么管的

一次生成最容易出的丑不是逻辑崩，是**同一种 AI 腔反复出现**：模板句、库存词扎堆、情绪直写、每回合都用「短宣言＋叹号」收尾。这套东西来自 `dsh-novel-forge` 的 `noai` 扫描器（Apache-2.0，`vendor/` 里有原样许可证），我把它移植成了零依赖的 `noai-lite.js`：

- **每回合正文算一次 AI 味分**（模板句／库存词／情绪直写／句式标点／断章公式五维，窗口按 300–600 字重算——上游是按「章」调的，直接搬过来会「一句话就报警」）。
- **不当门禁**：超阈值不重写、不多跑一次模型，而是把「上一回合你用了『仿佛』『瞬间』，这一回合禁用」写进**下一回合**的系统提示。零额外调用，钱和延迟都不变。
- **8 字 shingle 重合率**：与最近 6 回合比，>12% 就点名「与第 N 回合重合」。这是「场景标签黑名单」的互补闸门——模型换个标签照样能写同一个画面。
- **叙述者基因卡**：句长／逻辑／口头禅／绝不说／行为规则／动作／语域，七项写死在系统提示里。盯的是叙述者的声音会不会每回合漂。
- **锚段**（可选）：设置里贴一段你认可的语感样本，系统被要求模仿它的句长与呼吸、不许抄词句与专名。它只影响「怎么写」，不影响「写什么」。

想自己验一下这套判据有没有说服力：`node tools/noai-probe.mjs --demo`（内置一段 AI 腔和一段叙述腔对照，目前 76 vs 2）。

来源与许可：`noai-lite.js` 是 dsh-novel-forge v1.11.1 `lib/noai.js` 的移植（Apache-2.0），改动只有三处——ESM 改 UMD、词库改为注入、新增短文本档案与 shingle，都写在文件头。词库是锁定快照，插件升级后跑 `tools/gen-noai-data.mjs` 重建并回放 demo。

## 一个已知的设计取舍

模型不能直接杀死主角——它只负责叙事和给选项标风险档，伤害与死亡由代码掷骰裁定。换来的是可复盘、可测、可调平衡；代价是「剧情必然致死」的桥段只能用高伤害的致命档近似。理由见 `docs/adr/0001`。

另：底牌的获得门槛（冒险 ≥16、致命 ≥38）是离线跑出来的，不是拍脑袋——最初致命档的门槛是 13，落在它自己的伤害区间里，导致「选致命必得一张底牌」，而底牌能在生命归零的同一回合被消费，于是致命档等于永生。这个洞是自动化对局暴露的。
