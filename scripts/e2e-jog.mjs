/**
 * 点动与连续混合电路 —— 真实 UI 端到端验证
 * ------------------------------------------------------------------
 * 用真实鼠标「按住 → 松开」操作按钮图形（走 pointerdown / pointerup → sim.press），
 * 验证复合按钮（点动按钮）松开后不会误自锁：
 *   - SB1（连续启动）：按下得电、松开自锁保持
 *   - SB3（点动，复合按钮）：按下得电、松开必须失电
 *   - SB2（停止）：按下失电
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
page.on('console', (m) => {
  if (m.type() === 'error' && !/favicon|404 \(Not Found\)/i.test(m.text())) pageErrors.push(m.text());
});

const snapshot = () =>
  page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const snap = s?.sim?.snapshot?.value;
    if (!snap) return null;
    return {
      coil: !!snap.loads?.KM2coil?.energized,
      aux: !!snap.devices?.KM2aux?.closed,
      sb3no: !!snap.devices?.SB3no?.closed,
      sb3nc: !!snap.devices?.SB3nc?.closed,
      stable: snap.stable !== false,
    };
  });

async function applyCircuit(patch) {
  await page.evaluate((p) => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const d = s.draft;
    d.devices.splice(0, d.devices.length, ...p.devices);
    d.nets.splice(0, d.nets.length, ...p.nets);
    s.sim.rebuild();
  }, patch);
  await page.waitForTimeout(200);
}

/** 真实鼠标按住某个元件图形中心，停留后松开 */
async function holdDevice(devId, ms = 260) {
  const box = await page.locator(`.svg-host [data-dev="${devId}"]`).boundingBox();
  if (!box) throw new Error(`找不到元件 ${devId}`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  const during = await snapshot();
  await page.mouse.up();
  await page.waitForTimeout(260);
  const after = await snapshot();
  return { during, after };
}

try {
  await page.goto(`${BASE}/?view=workbench`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.wb-entry');
  await page.click('.wb-entry:has-text("工业电路仿真")');
  await page.waitForSelector('.editor-toolbar');
  await page.waitForSelector('.svg-host svg');
  const card = page.locator('.tutorial-card');
  if (await card.isVisible().catch(() => false)) {
    await page.click('.tutorial-card .btn.primary');
    await card.waitFor({ state: 'hidden' });
  }

  // 原理图：L → FR1 → SB2(停止) → P；P → SB1 / SB3常开 / (SB3常闭 + KM2自锁) → Q → KM2 线圈 → N
  await applyCircuit({
    devices: [
      { id: 'FR1', type: 'fr_nc', label: 'FR1', x: 480, y: 120, rot: 0, props: {} },
      { id: 'SB2', type: 'sb_nc', label: 'SB2', x: 480, y: 220, rot: 0, props: {} },
      { id: 'SB1', type: 'sb_no', label: 'SB1', x: 380, y: 400, rot: 0, props: {} },
      { id: 'SB3no', type: 'sb_no', label: 'SB3', x: 560, y: 400, rot: 0, props: {} },
      { id: 'SB3nc', type: 'sb_nc', label: 'SB3', x: 740, y: 400, rot: 0, props: {} },
      { id: 'KM2aux', type: 'km_no', label: 'KM2', x: 740, y: 520, rot: 0, props: {} },
      { id: 'KM2coil', type: 'km_coil', label: 'KM2', x: 480, y: 660, rot: 0, props: {} },
    ],
    nets: [
      { id: 'L', phase: 'L', pins: [['FR1', '1']] },
      { id: 'n1', pins: [['FR1', '2'], ['SB2', '1']] },
      { id: 'P', pins: [['SB2', '2'], ['SB1', '1'], ['SB3no', '1'], ['SB3nc', '1']] },
      { id: 'R', pins: [['SB3nc', '2'], ['KM2aux', '1']] },
      { id: 'Q', pins: [['SB1', '2'], ['SB3no', '2'], ['KM2aux', '2'], ['KM2coil', 'A1']] },
      { id: 'N', phase: 'N', pins: [['KM2coil', 'A2']] },
    ],
  });

  await page.click('.editor-toolbar button:has-text("运行仿真")');
  await page.waitForTimeout(250);
  let s = await snapshot();
  check('运行态初始：KM2 未得电', s && !s.coil);

  /* 1. 点动：按住 SB3 得电，松开必须失电（核心） */
  let r = await holdDevice('SB3no');
  check('点动：按住 SB3 → KM2 得电', !!r.during?.coil, JSON.stringify(r.during));
  check('点动：按住 SB3 → 同编号常闭断开', !!r.during && !r.during.sb3nc);
  check('点动：松开 SB3 → KM2 立即失电（不自锁）', !!r.after && !r.after.coil, JSON.stringify(r.after));
  check('点动：松开 SB3 → 自锁触点 KM2 断开', !!r.after && !r.after.aux);

  /* 2. 连续：按住 SB1 得电，松开自锁保持 */
  r = await holdDevice('SB1');
  check('连续：按住 SB1 → KM2 得电', !!r.during?.coil);
  check('连续：松开 SB1 → 自锁保持（KM2 仍得电）', !!r.after?.coil, JSON.stringify(r.after));

  /* 3. 停止：按 SB2 → 失电，松开不自启动 */
  r = await holdDevice('SB2');
  check('停止：按住 SB2 → KM2 失电', !!r.during && !r.during.coil);
  check('停止：松开 SB2 → 仍失电', !!r.after && !r.after.coil, JSON.stringify(r.after));

  /* 4. 连续运行中切点动：按住 SB3 保持得电，松开停车 */
  r = await holdDevice('SB1');
  check('混合：SB1 自锁运行', !!r.after?.coil);
  r = await holdDevice('SB3nc'); // 这次点的是常闭那只
  check('混合：按住 SB3（点常闭那只）→ 仍得电', !!r.during?.coil, JSON.stringify(r.during));
  check('混合：松开 SB3 → 停车（自锁已被切断）', !!r.after && !r.after.coil, JSON.stringify(r.after));

  /* 5. 电路求解必须收敛（无振荡） */
  s = await snapshot();
  check('求解收敛（stable）', !!s?.stable);

  check('无未捕获页面异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | ').slice(0, 200));
} catch (e) {
  check('流程异常中断', false, String(e.message || e).slice(0, 240));
} finally {
  const pass = results.filter((x) => x.ok).length;
  console.log(`\n=== 点动/连续 E2E：${pass} 通过 / ${results.length - pass} 失败 ===`);
  await browser.close();
  process.exit(pass === results.length ? 0 : 1);
}
