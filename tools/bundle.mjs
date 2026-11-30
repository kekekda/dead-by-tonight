/* tools/bundle.mjs —— 把 engine.js 内联进 index.html，产出单文件分发版本。
 * 零依赖、只做字符串替换；绝不内联 config.local.js。
 * 用法：node tools/bundle.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const CONFIG_TAG = /<script\s+src=["']\.?\/?config\.local\.js["']\s*><\/script>/;

// 要内联的脚本，顺序即依赖顺序（词库 → 扫描器 → 引擎）
const INLINE = ['noai-data.js', 'noai-lite.js', 'engine.js'];

function tagFor(file) {
  const esc = file.replace(/\./g, '\\.');
  return new RegExp('<script\\s+src=["\']\\.?\\/?' + esc + '["\']\\s*><\\/script>');
}

export function selfCheck(html) {
  const problems = [];
  INLINE.forEach(function (file) {
    if (tagFor(file).test(html)) problems.push(file + ' 没有被内联（仍存在 <script src="' + file + '">）');
  });
  if (/config\.local\.js/.test(html)) problems.push('产物里引用了 config.local.js（本地预填文件绝不能进产物）');
  const leaked = html.match(/sk-[A-Za-z0-9_-]{8,}/g);
  if (leaked) problems.push('产物里出现疑似密钥字面量：' + leaked.slice(0, 3).join(', '));
  return problems;
}

/** 只算出单文件内容，不落盘（测试用它比对 dist 有没有过期） */
export function buildHtml() {
  const indexPath = join(root, 'index.html');
  let html = readFileSync(indexPath, 'utf8');

  INLINE.forEach(function (file) {
    const tag = tagFor(file);
    if (!tag.test(html)) {
      throw new Error('index.html 里找不到 <script src="' + file + '"></script>，无法内联');
    }
    const src = readFileSync(join(root, file), 'utf8').replace(/<\/script>/gi, '<\\/script>');
    // 必须用函数式替换：源码里存在 `$&`（正则转义用的），把它当替换串会把标签又插回来
    html = html.replace(tag, function () { return '<script>\n' + src + '\n</script>'; });
  });
  html = html.replace(CONFIG_TAG, function () { return ''; });

  const problems = selfCheck(html);
  if (problems.length) {
    const err = new Error('产物自检不通过：\n- ' + problems.join('\n- '));
    err.problems = problems;
    throw err;
  }
  return html;
}

export function distPath() {
  return join(root, 'dist', '活不过今晚.html');
}

export function bundle() {
  const html = buildHtml();

  const outDir = join(root, 'dist');
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const outPath = distPath();
  writeFileSync(outPath, html, 'utf8');
  return { path: outPath, bytes: Buffer.byteLength(html, 'utf8') };
}

const invokedDirectly = process.argv[1] && /bundle\.mjs$/.test(process.argv[1]);
if (invokedDirectly) {
  try {
    const r = bundle();
    console.log('已产出单文件：' + r.path + '（' + r.bytes + ' 字节）');
    console.log('自检：通过（无 config.local.js 引用、无密钥字面量、engine.js 已内联）');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
