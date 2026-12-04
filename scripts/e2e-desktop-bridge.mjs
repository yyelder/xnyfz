/**
 * 桌面桥一致性端到端验证（以网页端代码为准）
 * ------------------------------------------------------------------
 * 通过在页面加载前注入模拟的 window.scjApi，让同一份前端代码走「桌面端 IPC 分支」，
 * 验证两端共用一套 api.js 时的行为一致性，弥补桌面端零自动化覆盖：
 *  1. 有桥时 loadBundle 走 bridge.getBundle，meta 字段与桌面端契约一致；
 *  2. saveCircuit / deleteCircuit / resetResources 都走桥且返回值正确；
 *  3. resetResources 只调用一次桥（不再二次 getBundle）；
 *  4. 导出/导入通过桥透传，返回值契约含 fallback/dir/failed 字段；
 *  5. 内置电路只读：尝试覆盖内置电路时桌面资源库拒绝（由单测覆盖，这里验证 UI 不受影响）。
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

// 在页面脚本执行前注入模拟桌面桥，记录所有 IPC 调用
await page.addInitScript(() => {
  window.__ipcCalls = [];
  window.__cloneErrors = [];
  // contextBridge 会对参数做结构化克隆检查，Proxy 会抛 "An object could not be cloned."
  const mustBeClonable = (label, value) => {
    try {
      structuredClone(value);
    } catch (e) {
      window.__cloneErrors.push(`${label}: ${e.message}`);
    }
  };
  const log = (name, args) => {
    window.__ipcCalls.push({ name, args });
  };
  window.scjApi = {
    getBundle: async () => {
      log('getBundle', []);
      return {
        deviceTypes: [{ id: 'el_lamp', name: '照明灯', short: 'EL', role: 'load', symbol: 'lamp', pins: [{ id: '1', x: -10, y: 0 }, { id: '2', x: 10, y: 0 }] }],
        circuits: [
          { id: 'builtin-a', title: '桥接测试课程', kind: 'course', category: 'lighting', order: 1, builtin: true, devices: [], nets: [] },
        ],
        meta: { source: 'desktop', seedVersion: 'test#1', updatedAt: 123, counts: { circuits: 1, deviceTypes: 1 } },
      };
    },
    saveCircuit: async (doc) => {
      mustBeClonable('saveCircuit', doc);
      log('saveCircuit', [doc.id]);
      return doc;
    },
    deleteCircuit: async (id) => {
      log('deleteCircuit', [id]);
      return true;
    },
    resetResources: async () => {
      log('resetResources', []);
      return { deviceTypes: [], circuits: [], meta: { source: 'desktop', counts: { circuits: 0, deviceTypes: 0 } } };
    },
    exportWorkFolder: async (files) => {
      mustBeClonable('exportWorkFolder', files);
      log('exportWorkFolder', [files.length]);
      return { canceled: false, count: files.length, fallback: false, dir: 'C:\\mock', failed: [] };
    },
    importWorkFolder: async (mode) => {
      log('importWorkFolder', [mode ?? null]);
      return { canceled: false, circuits: [], dir: null, mode: mode ?? null };
    },
  };
});

await page.goto(BASE + '/', { waitUntil: 'networkidle' });
await page.waitForTimeout(500);

// 1. 页面在桌面桥模式下正常渲染，徽章显示桌面版
const badge = await page.locator('.badge').first().textContent().catch(() => '');
check('桌面桥模式下页面正常渲染（徽章为桌面版）', /桌面版/.test(badge || ''), badge || '(无徽章)');

// 2. 通过动态 import 直接验证 api.js 在桥存在时的分支行为
const apiResult = await page.evaluate(async () => {
  const api = await import('/src/api.js');
  const out = {};
  out.isDesktop = api.isDesktop;

  const bundle = await api.loadBundle();
  out.bundleSource = bundle.meta.source;
  out.bundleHasCounts = !!bundle.meta.counts && typeof bundle.meta.counts.circuits === 'number';
  out.bundleCircuitCount = bundle.circuits.length;

  // 模拟 Vue 响应式代理对象（真实编辑器传入的就是这类 Proxy）
  const proxiedDoc = new Proxy({ id: 'new-work', title: '桥接作品', kind: 'work', devices: [{ id: 'd1' }] }, {});
  const saved = await api.saveCircuit(proxiedDoc);
  out.savedId = saved.id;
  out.savedBuiltin = saved.builtin;

  await api.deleteCircuit('new-work');

  const before = window.__ipcCalls.filter((c) => c.name === 'getBundle').length;
  const resetBundle = await api.resetResources();
  out.resetSource = resetBundle.meta.source;
  out.resetExtraGetBundle =
    window.__ipcCalls.filter((c) => c.name === 'getBundle').length - before;

  const proxiedFiles = new Proxy([{ name: 'a.json', content: '{}' }], {});
  const exp = await api.exportWorkFolder(proxiedFiles);
  out.exportHasFallback = 'fallback' in exp;
  out.exportHasDir = 'dir' in exp;
  out.exportCount = exp.count;

  const imp = await api.importWorkFolder('files');
  out.importMode = imp.mode;
  out.importHasCircuits = Array.isArray(imp.circuits);

  out.calls = window.__ipcCalls.map((c) => c.name);
  out.importModeArg = window.__ipcCalls.find((c) => c.name === 'importWorkFolder')?.args?.[0];
  out.cloneErrors = window.__cloneErrors || [];
  return out;
});

check('isDesktop 识别到桌面桥', apiResult.isDesktop === true);
check('loadBundle 走桥并返回桌面 meta.source', apiResult.bundleSource === 'desktop');
check('meta.counts 字段存在（两端契约一致）', apiResult.bundleHasCounts === true);
check('loadBundle 返回桥提供的电路', apiResult.bundleCircuitCount === 1, String(apiResult.bundleCircuitCount));
check('saveCircuit 走桥并强制 builtin=false', apiResult.savedId === 'new-work' && apiResult.savedBuiltin === false);
check('resetResources 只调用一次桥，无二次 getBundle', apiResult.resetExtraGetBundle === 0, `extra=${apiResult.resetExtraGetBundle}`);
check('resetResources 返回桥的最新 bundle', apiResult.resetSource === 'desktop');
check('exportWorkFolder 走桥且契约含 fallback/dir', apiResult.exportHasFallback && apiResult.exportHasDir && apiResult.exportCount === 1);
check('importWorkFolder 透传 mode=files', apiResult.importMode === 'files' && apiResult.importModeArg === 'files');
check('importWorkFolder 返回 circuits 数组', apiResult.importHasCircuits === true);
check('saveCircuit/deleteCircuit/resetResources 均走桥',
  ['saveCircuit', 'deleteCircuit', 'resetResources'].every((n) => apiResult.calls.includes(n)),
  apiResult.calls.join(','));

check('跨桥电路/导出参数可结构化克隆（无 Proxy）', apiResult.cloneErrors.length === 0, apiResult.cloneErrors.join(' | '));
check('无运行时异常', pageErrors.length === 0, pageErrors.join(' | '));

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
await browser.close();
process.exit(pass === results.length ? 0 : 1);
