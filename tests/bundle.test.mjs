import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selfCheck, bundle, buildHtml, distPath } from '../tools/bundle.mjs';
import { existsSync, readFileSync } from 'node:fs';

test('自检能抓出未内联的 engine.js', () => {
  const problems = selfCheck('<html><script src="engine.js"></script></html>');
  assert.ok(problems.some((p) => p.includes('没有被内联')));
});

test('自检能抓出 config.local.js 引用', () => {
  const problems = selfCheck('<html><script src="config.local.js"></script></html>');
  assert.ok(problems.some((p) => p.includes('config.local.js')));
});

test('自检能抓出密钥字面量', () => {
  // 故意拼出来，避免仓库里出现一个能被密钥扫描器误报的完整字面量
  const fake = 'sk-' + 'abcdefgh12345678';
  const problems = selfCheck('<html>const k = "' + fake + '";</html>');
  assert.ok(problems.some((p) => p.includes('密钥')));
});

test('干净的产物通过自检', () => {
  assert.deepEqual(selfCheck('<html><script>var a = 1;</script></html>'), []);
});

test('bundle 产出单文件且通过自检', () => {
  const r = bundle();
  assert.ok(r.bytes > 1000);
  assert.ok(existsSync(r.path));
});

test('dist 与源码同步（改完代码忘了重建，这里就红）', () => {
  const expected = buildHtml();
  const onDisk = readFileSync(distPath(), 'utf8');
  assert.equal(
    onDisk === expected,
    true,
    'dist/活不过今晚.html 已过期：跑 node tools/bundle.mjs 重建后再提交（差 ' +
      (expected.length - onDisk.length) + ' 字符）'
  );
});
