/* tools/push-via-api.mjs —— 当 github.com 的 git 端点连不通时，用 Git Data API 推送
 *
 * 背景：国内网络常见「api.github.com 通、github.com:443 被重置」，于是
 * `git push` 必失败而 `gh api` 正常。这个脚本把工作区当前内容整棵打包成
 * **一个**初始提交，直接写进远端 main。
 *
 * 代价：远端历史会被压成一个提交（本地历史保留不动）。只在 git 端点不通时用。
 *
 * 用法：
 *   $env:GH_TOKEN = (gh auth token)
 *   node tools/push-via-api.mjs --repo kekekda/dead-by-tonight --message "初始提交"
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const repo = arg('--repo');
const message = arg('--message', 'chore: 同步工作区内容');
if (!repo) { console.error('需要 --repo owner/name'); process.exit(1); }
const token = process.env.GH_TOKEN;
if (!token) { console.error('需要环境变量 GH_TOKEN（用 gh auth token 取）'); process.exit(1); }

const API = 'https://api.github.com';
async function api(path, method, body) {
  const res = await fetch(API + path, {
    method: method || 'GET',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
  if (!res.ok) {
    throw new Error(method + ' ' + path + ' -> ' + res.status + ' ' + (json && json.message ? json.message : text.slice(0, 200)));
  }
  return json;
}

// 用 git 自己列出被跟踪的文件，避免把 .git 或忽略物带上去。
// -c core.quotepath=false：否则中文/空格路径会被 git 加上引号与八进制转义。
const files = execFileSync('git', ['-C', root, '-c', 'core.quotepath=false', 'ls-files'], { encoding: 'utf8' })
  .split('\n').map((s) => s.trim()).filter(Boolean);

console.log('待上传文件：' + files.length + ' 个');

// 空仓库时 git/blobs 会 409（Git Repository is empty），先用 Contents API 造第一个提交
let parentSha = null;
try {
  const ref = await api('/repos/' + repo + '/git/ref/heads/main');
  parentSha = ref.object.sha;
  console.log('远端 main 已有提交：' + parentSha.slice(0, 8));
} catch (e) {
  const readme = readFileSync(join(root, 'README.md'));
  const init = await api('/repos/' + repo + '/contents/README.md', 'PUT', {
    message: 'chore: 初始化仓库',
    content: readme.toString('base64')
  });
  parentSha = init.commit.sha;
  console.log('空仓已初始化，首个提交：' + parentSha.slice(0, 8));
}

const tree = [];
let done = 0;
for (const rel of files) {
  const buf = readFileSync(join(root, rel));
  const blob = await api('/repos/' + repo + '/git/blobs', 'POST', {
    content: buf.toString('base64'),
    encoding: 'base64'
  });
  tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
  done += 1;
  if (done % 10 === 0) console.log('  已上传 ' + done + '/' + files.length);
}

const treeRes = await api('/repos/' + repo + '/git/trees', 'POST', { tree: tree });
console.log('tree：' + treeRes.sha);

const commit = await api('/repos/' + repo + '/git/commits', 'POST', {
  message: message,
  tree: treeRes.sha,
  parents: parentSha ? [parentSha] : []
});
console.log('commit：' + commit.sha);

await api('/repos/' + repo + '/git/refs/heads/main', 'PATCH', { sha: commit.sha, force: true });
console.log('已更新 refs/heads/main');

/* 开 Pages（根目录、main 分支）。已经存在则跳过。 */
try {
  const pages = await api('/repos/' + repo + '/pages');
  console.log('Pages 已存在：' + (pages.html_url || ''));
} catch (e) {
  const created = await api('/repos/' + repo + '/pages', 'POST', {
    source: { branch: 'main', path: '/' }
  });
  console.log('已开启 Pages：' + (created.html_url || ''));
}

console.log('\n完成：https://github.com/' + repo);
console.log('Pages：https://' + repo.split('/')[0] + '.github.io/' + repo.split('/')[1] + '/');
