# 无后端：单文件静态页 + BYOK

这个游戏要能发到 GitHub Pages 给别人玩。我们不建任何服务端，也不内置作者自己的 API Key：玩家在页面上粘自己的 Key（存在浏览器 localStorage，只发给 provider），Provider 一律走 OpenAI 兼容协议（`base_url` / `model` / `key` 三项可配），因此换一家厂商只改配置、代码不动。

依据有两条，都是实测或原文，不是偏好：

1. **DeepSeek 的接口允许浏览器直连。** 实测 `OPTIONS https://api.deepseek.com/chat/completions` 对任意 `Origin`（含 GitHub Pages 域名与 `file://` 的 `null`）都回 `access-control-allow-origin`，401 错误响应同样带头。所以既不需要后端，也不需要 CORS 代理——双击本地 html 就能玩。
2. **内置作者的 Key 是双重禁忌。** 《DeepSeek 开放平台服务协议》§2.4 明确要求「不要与他人共享或对外公开您的 API key，不要将其暴露在浏览器或其他客户端代码中」；同时公开页面上的 Key 会被刷爆额度。

## Considered Options

- **Cloudflare Worker 代理 + 作者的 Key + 限流**：协议不禁止（Key 留在服务端）、陌生人零门槛可玩，但作者要出钱、要担滥用、还要独自承担服务协议 §3 赋予「生成式人工智能服务提供者」的全部义务。为一个玩具不值得。**否决**。
- **纯单文件 HTML（含 Key）**：直接违反 §2.4，且等于把 Key 送人。**否决**。

## Consequences

- 作者零成本、零运维、零数据（不上传任何东西到作者服务器，隐私说明因此可以写得很硬）。
- 门槛转移给玩家：每个玩家需要自备一个 OpenAI 兼容的 Key。页面必须把这一步讲清楚，并在首次进入时引导。
- 页面源码里永远不存在任何 Key；`.gitignore` 排除本地预填文件，README 顶部写明这一条。
