/**
 * 验证（2026-11-01）：qqgroup.js 微信内不渲染导流、只出「浏览器打开」引导条。
 * UA=MicroMessenger：#qq-entry 内无 .qq-card/二维码/#qqwrap，有 .qq-wxhint，TOC solo 隐藏
 * UA=普通 Chrome：.qq-card 渲染、#qqwrap 存在、无 .qq-wxhint
 * 截图 tools/_ap_hover_shots/wx-hint.png
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME =
  'C:/Users/23159/AppData/Local/ms-playwright/chromium-1234/chrome-win64/chrome.exe';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = 9345;
const url = 'file:///' + path.join(ROOT, 'index.html').replace(/\\/g, '/');
const outDir = path.join(ROOT, 'tools', '_ap_hover_shots');
fs.mkdirSync(outDir, { recursive: true });

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wx-hint-'));
const proc = spawn(
  CHROME,
  ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
   `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'],
  { stdio: 'ignore' }
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => {
  try { proc.kill(); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
};

let targets = null;
for (let i = 0; i < 80 && !targets; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const j = await r.json();
    if (j.some((t) => t.type === 'page')) targets = j;
  } catch {}
  if (!targets) await sleep(150);
}
if (!targets) { console.error('DevTools 端点没起来'); done(1); }

const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',
  { width: 420, height: 860, deviceScaleFactor: 2, mobile: true });

const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

/* 大页面 + mobile 仿真下 defer 脚本执行可能晚于固定 sleep，改成条件等待：
   等 qqgroup.js 的执行标志（两个分支都会注入 #qq-style），最多 15s。 */
const waitScriptBooted = async (maxMs) => {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if (await evalJs('!!document.getElementById("qq-style")')) return true;
    await sleep(300);
  }
  return false;
};

const probe = async () => evalJs(`(()=>{
  const dbgOut = window.__qqdbg || ['NO-DBG'];
  const uaNow = navigator.userAgent.slice(0, 80);
  const slot = document.querySelector('#qq-entry');
  return {
    wxhint: !!document.querySelector('.qq-wxhint'),
    wxhintText: (document.querySelector('.qq-wxhint .wxh-lead')||{}).textContent || null,
    qqCard: !!document.querySelector('#qq-entry .qq-card'),
    qrImg: !!document.querySelector('#qq-entry img'),
    topbarBtn: !!document.getElementById('qqwrap'),
    tocSoloHidden: (document.querySelector('a[href="#qq-entry"]')||{style:{}}).style.display === 'none',
    slotHTMLlen: slot ? slot.innerHTML.length : -1,
    uaNow,
    dbg: dbgOut,
  };
})()`);

let fails = 0;
const chk = (name, ok) => { console.log((ok ? '  ✅ ' : '  ❌ ') + name); if (!ok) fails++; };

/* ---- 微信 UA ---- */
await send('Emulation.setUserAgentOverride',
  { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.49.2600(0x28003135) XWEB/1160117' });
await send('Page.navigate', { url });
const bootedWx = await waitScriptBooted(15000);
const wx = await probe();
console.log('微信 UA (booted=' + bootedWx + '):', JSON.stringify(wx, null, 1));
chk('脚本已执行（埋点存在）', bootedWx === true);
chk('微信内：渲染引导条', wx.wxhint === true);
chk('微信内：引导文案正确', wx.wxhintText === '这篇内容在微信里是简化版');
chk('微信内：无 QQ 群卡片', wx.qqCard === false);
chk('微信内：无二维码图片', wx.qrImg === false);
chk('微信内：无顶栏导流按钮', wx.topbarBtn === false);
chk('微信内：TOC「加 QQ 群」已隐藏', wx.tocSoloHidden === true);

await evalJs(`document.querySelector('.qq-wxhint').scrollIntoView({behavior:'instant', block:'center'}); 'ok'`);
await sleep(500);
const s = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(outDir, 'wx-hint.png'), Buffer.from(s.data, 'base64'));

/* ---- 普通 UA ---- */
await send('Emulation.setUserAgentOverride',
  { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' });
await send('Page.navigate', { url });
const bootedNormal = await waitScriptBooted(15000);
const normal = await probe();
console.log('普通 UA (booted=' + bootedNormal + '):', JSON.stringify(normal, null, 1));
chk('普通：脚本已执行', bootedNormal === true);
chk('普通：QQ 卡片正常渲染', normal.qqCard === true);
chk('普通：二维码存在', normal.qrImg === true);
chk('普通：顶栏导流按钮存在', normal.topbarBtn === true);
chk('普通：无引导条', normal.wxhint === false);
chk('普通：TOC 链接可见', normal.tocSoloHidden === false);

console.log(fails === 0 ? '\nALL-PASS' : `\nFAILED: ${fails}`);
done(fails === 0 ? 0 : 1);
