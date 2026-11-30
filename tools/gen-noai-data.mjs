/* tools/gen-noai-data.mjs —— 把 vendor/ 下的 JSON 词库转成浏览器经典脚本可加载的 .js
 *
 * 为什么要这一步：单文件分发版不能 fetch 本地 JSON（file:// 下被 CORS 拦），
 * 也不能用 ES module（同样被 file:// 拦），所以词库必须以经典脚本赋值的形式存在。
 *
 * 用法：node tools/gen-noai-data.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const noai = JSON.parse(readFileSync(new URL('vendor/noai-lexicon.json', root), 'utf8'));
const style = JSON.parse(readFileSync(new URL('vendor/style-lexicon.json', root), 'utf8'));

const payload = JSON.stringify({ noai, style });

const out = `/* 自动生成，不要手改。
 * 来源：dsh-novel-forge v1.11.1（Apache-2.0，见 vendor/LICENSE-dsh-novel-forge）
 *   vendor/noai-lexicon.json  → noai 八维词库（version ${noai.version}）
 *   vendor/style-lexicon.json → 文风六维词库（version ${style.version}）
 * 重新生成：node tools/gen-noai-data.mjs
 */
(function (root, data) {
  if (typeof module === 'object' && module.exports) module.exports = data;
  else root.__HBJ_LEXICONS__ = data;
})(typeof globalThis !== 'undefined' ? globalThis : this, ${payload});
`;

writeFileSync(new URL('noai-data.js', root), out, 'utf8');
console.log('已生成 noai-data.js（' + Buffer.byteLength(out, 'utf8') + ' 字节）');
console.log('noai 词库 version ' + noai.version + ' · style 词库 version ' + style.version);
