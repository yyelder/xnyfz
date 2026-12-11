/**
 * 在真实 Electron（CDP 连接）中复现复合按钮联动。
 * 用法：先启动 Electron（带 --remote-debugging-port=9222），再运行本脚本。
 */
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
const pages = ctx.pages().filter((p) => !p.url().startsWith('devtools://'));
const page = pages[0];
if (!page) { console.error('未找到 Electron 页面'); process.exit(2); }

const log = (...a) => console.log(...a);
const st = () => page.evaluate(() => {
  const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
  return {
    mode: s?.mode,
    running: s?.running,
    snap: s?.sim?.snapshot?.value,
    devLabels: s?.draft?.devices?.map((d) => ({ id: d.id, type: d.type, label: d.label })),
  };
});

try {
  log('页面初始 URL:', page.url());
  // 进入工作台 → 工业电路
  await page.goto('http://127.0.0.1:5176/?view=workbench', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.wb-entry', { timeout: 15000 });
  // 管理员会话会弹出后台遮罩，点关闭按钮
  if (await page.locator('.admin-mask button:has-text("关闭")').isVisible().catch(() => false)) {
    await page.locator('.admin-mask button:has-text("关闭")').first().click();
    await page.locator('.admin-mask').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(100);
  log('工作台入口数:', await page.locator('.wb-entry').count());
  await page.locator('.wb-entry', { hasText: '工业电路仿真' }).first().click();
  await page.waitForSelector('.svg-host svg', { timeout: 15000 });
  // 关闭引导卡片
  const tut = page.locator('.tutorial-card');
  if (await tut.isVisible().catch(() => false)) {
    await page.locator('.tutorial-card .btn.primary').first().click();
    await tut.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
  await page.waitForTimeout(200);

  // 注入同编号的常开 + 常闭按钮
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const d = s.draft;
    d.devices.splice(0, d.devices.length,
      { id: 'cbtn_no', type: 'sb_no', label: 'SB1', x: 420, y: 300, rot: 0, props: {} },
      { id: 'cbtn_nc', type: 'sb_nc', label: 'SB1', x: 680, y: 300, rot: 0, props: {} });
    d.nets.splice(0, d.nets.length);
    s.sim.rebuild();
  });
  await page.waitForTimeout(150);
  log('注入后:', JSON.stringify(await st()));

  // 运行仿真
  await page.locator('.editor-toolbar button', { hasText: '运行仿真' }).first().click();
  await page.waitForTimeout(200);
  log('运行态:', JSON.stringify(await st()));

  // 精确点击常开按钮的 actuator（命中区）
  const act = page.locator('.svg-host [data-dev="cbtn_no"] .button-actuator line, .svg-host [data-dev="cbtn_no"] .button-actuator path').first();
  log('actuator  count:', await page.locator('.svg-host [data-dev="cbtn_no"] .button-actuator *').count());
  const ab = await act.boundingBox();
  log('actuator box:', JSON.stringify(ab));
  if (!ab) { log('!! actuator 不存在，无法点击'); process.exit(3); }
  await page.mouse.move(ab.x + ab.width / 2, ab.y + ab.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  const pressed = await st();
  log('按下后:', JSON.stringify({ no: pressed.snap?.devices?.cbtn_no, nc: pressed.snap?.devices?.cbtn_nc }));
  await page.mouse.up();
  await page.waitForTimeout(200);
  const released = await st();
  log('松开后:', JSON.stringify({ no: released.snap?.devices?.cbtn_no, nc: released.snap?.devices?.cbtn_nc }));

  await page.screenshot({ path: 'scripts/electron-composite-repro.png' });
  log('截图: scripts/electron-composite-repro.png');
} finally {
  await browser.close(); // 仅断开 CDP，不影响 Electron 进程
}
