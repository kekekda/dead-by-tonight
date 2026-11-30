/* tools/noai-probe.mjs —— 给任意文本跑一遍结构性去 AI 味扫描（零模型、零网络）。
 *
 *   node tools/noai-probe.mjs --file 某段.txt
 *   node tools/noai-probe.mjs --text "要扫的正文"
 *   node tools/noai-probe.mjs --demo          # 用内置的两段对照样本自检
 *
 * --demo 的意义：确认「短文本档案」在我们的尺度上还能把 AI 腔和叙述腔分开。
 * 分数越高越像 AI；判定只是证据，不是判决。
 */
import { readFileSync } from 'node:fs';
import NOAI from '../noai-lite.js';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const DEMO_AI = `你感到一股难以言喻的恐惧攫住了你。空气仿佛凝固了，时间在这一刻静止。

走廊尽头的那扇门缓缓打开了一条缝。缝隙里透出的光很微弱，像一只垂死的眼睛。你屏住呼吸，心脏在胸腔里剧烈地跳动着。

你意识到，某种东西正在注视着你。它就在那里，一直都在那里。你从未如此深刻地感受到，自己不过是一个渺小的存在。

一股寒意从脊椎底部升起，瞬间蔓延至四肢百骸。你的手心沁出冷汗，瞳孔骤然收缩。恐惧像潮水一般将你淹没。

而你不知道的是，这扇门后等待你的，将彻底改变一切！`;

const DEMO_CLEAN = `楼梯比你记得的多出两阶。你数到第三遍，确认没数错，然后把手按在扶手上——木头是温的。

二楼没有灯。走廊尽头有一扇门虚掩着，门缝里透出的不是光，是更黑的颜色。

你听见有人在里头翻身。床板很旧，每动一下就吱一声，很有耐心，隔三秒响一次。

你退了一步。地板在你脚后跟下面塌了一下，声音不大，但已经够了。里面的人不动了。

现在你站在两级台阶中间，一只手还按着带温度的扶手，另一只手摸到了口袋里那把钥匙——你不记得自己什么时候放进去的。`;

function report(title, text) {
  const r = NOAI.review(text, { recent: [] });
  console.log('\n=== ' + title + '（' + r.chars + ' 字）===');
  console.log('短文本档案：' + r.score + ' / ' + r.level);
  console.log('分维：模板句 ' + r.dims.cliche + ' · 库存词 ' + r.dims.stock + ' · 情绪直写 ' +
    r.dims.emotion + ' · 句式/标点 ' + r.dims.template + ' · 断章公式 ' + r.dims.formula);
  if (r.issues.length) {
    console.log('病灶：');
    r.issues.forEach((t) => console.log('  - ' + t));
  } else {
    console.log('病灶：无');
  }
  if (r.phrases.length) {
    console.log('句式腔调（report-only）：');
    r.phrases.forEach((t) => console.log('  - ' + t));
  }
  return r;
}

if (args.includes('--demo')) {
  const a = report('典型 AI 腔（我模仿模型输出写的对照样本）', DEMO_AI);
  const b = report('叙述腔对照样本', DEMO_CLEAN);
  console.log('\n=== 分离度 ===');
  console.log('AI 腔 ' + a.score + ' vs 叙述腔 ' + b.score + ' → 差值 ' + (a.score - b.score));
  console.log('结论：' + (a.score - b.score >= 20 ? '能把两类分开 ✓' : '分不开，阈值需要重调 ✗'));
  const rec = { narration: DEMO_CLEAN };
  console.log('自重合率（不该为 0）：' + NOAI.shingleOverlap(DEMO_CLEAN, DEMO_CLEAN, 8));
  console.log('跨样本重合率（应该很低）：' + NOAI.shingleOverlap(DEMO_AI, DEMO_CLEAN, 8));
} else if (arg('--file')) {
  report('文件 ' + arg('--file'), readFileSync(arg('--file'), 'utf8'));
} else if (arg('--text')) {
  report('命令行文本', arg('--text'));
} else {
  console.log('用法：node tools/noai-probe.mjs --file <路径> | --text <正文> | --demo');
  process.exitCode = 1;
}
