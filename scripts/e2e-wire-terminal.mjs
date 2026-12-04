/**
 * 走线模式双击生成空心接线端子 —— 端到端验证
 * ------------------------------------------------------------------
 * 1. 走线工具下双击画布空白处 → 在双击位置生成 terminal_node（网格吸附）
 * 2. 端子渲染为单个空心圆点，无编号文字，且带可接线的命中点
 * 3. Ctrl+Z 一次撤销 → 端子消失（与普通元件放置同粒度）
 * 4. 两个端子之间可正常走线连接（悬空端子也能被接入网络）
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 980 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

const STATE = () =>
  page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    if (!s) return null;
    return {
      tool: s.tool,
      devices: (s.draft?.devices || []).map((d) => ({ id: d.id, type: d.type, label: d.label, x: d.x, y: d.y })),
      nets: (s.draft?.nets || []).map((n) => ({ id: n.id, pins: JSON.parse(JSON.stringify(n.pins || [])) })),
    };
  });

const toScreen = (pt) =>
  page.evaluate((p) => {
    const svg = document.querySelector('.svg-host svg');
    const m = new DOMPoint(p.x, p.y).matrixTransform(svg.getScreenCTM());
    return { x: m.x, y: m.y };
  }, pt);

async function clearCircuit() {
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    s.draft.devices = [];
    s.draft.nets = [];
    s.selected = null;
    s.selectedIds = [];
    s.selectedSegs = [];
    s.selectedNet = null;
    s.sim.rebuild();
  });
  await page.waitForTimeout(200);
}

try {
  await page.goto(`${BASE}/?view=workbench`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.wb-entry');
  await page.click('.wb-entry:has-text("工业电路仿真")');
  await page.waitForSelector('.svg-host svg');
  const tutorial = page.locator('.tutorial-card');
  if (await tutorial.isVisible().catch(() => false)) {
    await page.click('.tutorial-card .btn.primary');
    await tutorial.waitFor({ state: 'hidden' });
  }
  await clearCircuit();

  // 进入走线工具
  await page.click('.tool-group button:has-text("走线")');
  await page.waitForTimeout(150);
  check('已进入走线工具', (await STATE())?.tool === 'wire');

  /* ------------------------------------------------------- 1. 双击生成 */
  const p1 = await toScreen({ x: 400, y: 300 });
  await page.mouse.dblclick(p1.x, p1.y);
  await page.waitForTimeout(300);
  let st = await STATE();
  const t1 = st.devices.find((d) => d.type === 'terminal_node');
  check('走线模式双击生成接线端子', st.devices.length === 1 && !!t1, JSON.stringify(st.devices));
  check('端子落在双击位置（吸附到网格）', t1?.x === 400 && t1?.y === 300, t1 ? `(${t1.x},${t1.y})` : '');
  check('端子不带编号文字', t1?.label === '');

  /* ------------------------------------------------------- 2. 渲染形态 */
  const shape = await page.evaluate((id) => {
    const g = document.querySelector(`[data-dev="${id}"]`);
    return {
      circles: g ? [...g.querySelectorAll('circle')].map((c) => ({
        r: c.getAttribute('r'), fill: c.getAttribute('fill'), pin: c.getAttribute('data-pin'),
      })) : [],
      labels: document.querySelectorAll('[data-dev-label]').length,
    };
  }, t1.id);
  check('端子画成单个空心圆点（r=6）', shape.circles.some((c) => c.r === '6' && c.fill && c.fill !== 'none'), JSON.stringify(shape.circles));
  check('无编号文字', shape.labels === 0);
  check('保留可接线命中点', shape.circles.some((c) => c.pin === `${t1.id}:1`));

  /* ------------------------------------------------------- 3. 撤销 */
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(250);
  st = await STATE();
  check('Ctrl+Z 一次撤销端子', st.devices.length === 0, `剩余 ${st.devices.length}`);

  /* ------------------------------------------------------- 4. 端子可接线 */
  const a = await toScreen({ x: 300, y: 250 });
  const b = await toScreen({ x: 620, y: 250 });
  await page.mouse.dblclick(a.x, a.y);
  await page.waitForTimeout(220);
  await page.mouse.dblclick(b.x, b.y);
  await page.waitForTimeout(220);
  st = await STATE();
  const [na, nb] = st.devices.filter((d) => d.type === 'terminal_node');
  check('可连续放置多个端子', st.devices.length === 2 && !!na && !!nb);

  await page.mouse.click(a.x, a.y);
  await page.waitForTimeout(400); // 与双击区分，避免再次生成端子
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(400);
  st = await STATE();
  const linked = st.nets.find((n) => n.pins.some(([d]) => d === na?.id) && n.pins.some(([d]) => d === nb?.id));
  check('两端子可直接走线连接', !!linked, JSON.stringify(st.nets));
  check('连接后仍为两个端子（未重复生成）', st.devices.length === 2);

  /* ------------------------------------------------------- 5. 双击线段：吸附并接入导线 */
  await clearCircuit();
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    s.draft.nets = [{ id: 'wline', pins: [], geometry: [[[200, 300], [600, 300]]] }];
    s.sim.rebuild();
  });
  await page.waitForTimeout(250);

  const onLine = await toScreen({ x: 412, y: 306 }); // 故意偏离线段 6px，验证投影吸附
  await page.mouse.dblclick(onLine.x, onLine.y);
  await page.waitForTimeout(320);
  st = await STATE();
  const tLine = st.devices.find((d) => d.type === 'terminal_node');
  check('双击线段生成端子', st.devices.length === 1 && !!tLine, JSON.stringify(st.devices));
  check('端子沿线段吸附到网格', tLine?.x === 410 && tLine?.y === 300, tLine ? `(${tLine.x},${tLine.y})` : '');
  check('端子并入被双击的导线网络', st.nets.some((n) => n.id === 'wline' && n.pins.some(([d, p]) => d === tLine?.id && p === '1')), JSON.stringify(st.nets));

  const junction = await page.evaluate(() => {
    const j = document.querySelector('circle.junction');
    return j ? { cx: j.getAttribute('cx'), cy: j.getAttribute('cy') } : null;
  });
  check('线段接点渲染为实心节点', junction?.cx === '410' && junction?.cy === '300', JSON.stringify(junction));

  // 从该端子继续引支线：证明它确实是可连接的节点
  const below = await toScreen({ x: 410, y: 440 });
  await page.mouse.dblclick(below.x, below.y);
  await page.waitForTimeout(260);
  st = await STATE();
  const tBelow = st.devices.filter((d) => d.type === 'terminal_node')[1];
  check('可放置第二个悬空端子', !!tBelow);
  await page.mouse.click(onLine.x, onLine.y);
  await page.waitForTimeout(420);
  await page.mouse.click(below.x, below.y);
  await page.waitForTimeout(420);
  st = await STATE();
  check(
    '线段端子可继续引出支线',
    st.nets.some((n) => n.pins.some(([d]) => d === tLine?.id) && n.pins.some(([d]) => d === tBelow?.id)),
    JSON.stringify(st.nets)
  );

  await page.screenshot({ path: 'scripts/wire-terminal-verification.png' });
  check('页面无运行时错误', pageErrors.length === 0, pageErrors.join(' | '));
} finally {
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
