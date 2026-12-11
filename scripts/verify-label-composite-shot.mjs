/** 生成编号编辑 + 复合按钮联动的可视化核验截图 */
import { chromium } from 'playwright-core';
const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const OUT = 'scripts/label-composite-verification.png';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
try {
  await page.goto(`${BASE}/?view=workbench`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.wb-entry');
  await page.click('.wb-entry:has-text("工业电路仿真")');
  await page.waitForSelector('.svg-host svg');
  await page.waitForTimeout(250);
  const c = page.locator('.tutorial-card');
  if (await c.isVisible().catch(() => false)) { await page.click('.tutorial-card .btn.primary'); await c.waitFor({ state: 'hidden' }); }

  // 构造复合按钮电路并把编号改到一致（模拟用户操作结果）
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const d = s.draft;
    d.devices.splice(0, d.devices.length,
      { id: 'cbtn_no', type: 'sb_no', label: 'SB1', x: 420, y: 300, rot: 0, props: {} },
      { id: 'cbtn_nc', type: 'sb_nc', label: 'SB1', x: 640, y: 300, rot: 0, props: {} });
    d.nets.splice(0, d.nets.length);
    s.sim.rebuild();
  });
  await page.waitForTimeout(150);

  // 选中常开按钮，展示属性面板里的编号（编辑态截图）
  const dev = page.locator('.svg-host [data-dev="cbtn_no"]');
  const bb = await dev.boundingBox();
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.waitForTimeout(120);
  await page.screenshot({ path: OUT.replace('.png', '-edit.png') });

  // 运行态按下常开按钮，截图展示常开闭合 / 常闭断开
  await page.click('.editor-toolbar button:has-text("运行仿真")');
  await page.waitForTimeout(150);
  const act = page.locator('.svg-host [data-dev="cbtn_no"] .button-actuator line, .svg-host [data-dev="cbtn_no"] .button-actuator path').first();
  const ab = await act.boundingBox();
  await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(250);
  const snap = await page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const dv = s?.sim?.snapshot?.value?.devices || {};
    return { no: !!dv.cbtn_no?.closed, nc: !!dv.cbtn_nc?.closed };
  });
  await page.screenshot({ path: OUT });
  await page.mouse.up();
  console.log('截图已保存:', OUT, '| 按下状态:', JSON.stringify(snap));
} finally { await browser.close(); }
