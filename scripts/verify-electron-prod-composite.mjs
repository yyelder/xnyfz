/**
 * 生产版 Electron 真机：完整真实 UI 路径验证复合按钮联动（画面 + 状态）。
 * 路径：元件库搜索放置 → 属性面板改编号为 SB1 → 运行 → 点击常开按钮中心。
 * 用 DOM 读取（生产构建拿不到 setupState）。
 */
import { chromium } from 'playwright-core';

const CDP = process.env.CDP || 'http://127.0.0.1:9224';
const browser = await chromium.connectOverCDP(CDP);
const ctx = browser.contexts()[0];
const page = ctx.pages().filter((p) => !p.url().startsWith('devtools://'))[0];
const log = (...a) => console.log(...a);

const domState = () => page.evaluate(() => {
  const devs = [...document.querySelectorAll('.svg-host g.dev[data-dev]')].map((g) => {
    const bc = g.querySelector('.blade-contact');
    return {
      id: g.getAttribute('data-dev'),
      label: g.querySelector('text[data-dev-label]')?.textContent,
      actuatorPressed: g.querySelector('.button-actuator')?.getAttribute('data-pressed') === '1',
      nc: bc?.getAttribute('data-nc') === '1',
      angle: Number(bc?.getAttribute('data-angle')),
    };
  });
  const statusPanel = (document.querySelector('.editor-side')?.innerText || '').replace(/\s+/g, ' ');
  return { devs, statusPanel: statusPanel.slice(0, 400) };
});

const check = (name, ok, extra = '') => log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);

try {
  log('URL:', page.url().slice(0, 90));
  const adminClose = page.locator('.admin-mask button:has-text("关闭")');
  if (await adminClose.isVisible().catch(() => false)) { await adminClose.first().click(); await page.waitForTimeout(300); }

  const inEditor = await page.locator('.editor-shell').count();
  if (!inEditor) {
    // 先点顶部导航「仿真工作台」，再点工业电路入口
    const wbBtn = page.locator('button.view-tab:has-text("仿真工作台"), button:has-text("仿真工作台")').first();
    if (await wbBtn.isVisible().catch(() => false)) { await wbBtn.click(); await page.waitForTimeout(600); }
    const adminClose2 = page.locator('.admin-mask button:has-text("关闭")');
    if (await adminClose2.isVisible().catch(() => false)) { await adminClose2.first().click(); await page.waitForTimeout(300); }
    await page.waitForSelector('.wb-entry', { timeout: 15000 });
    await page.locator('.wb-entry', { hasText: '工业电路仿真' }).first().click();
    await page.waitForSelector('.editor-shell', { timeout: 15000 });
  }
  const tut = page.locator('.tutorial-card');
  if (await tut.isVisible().catch(() => false)) { await page.locator('.tutorial-card .btn.primary').first().click(); await page.waitForTimeout(300); }

  // 若上一轮停在运行态，先退出运行态回到搭建态
  const stopBtn = page.locator('.editor-toolbar button:has-text("停止"), .editor-toolbar button:has-text("结束仿真"), .editor-toolbar button:has-text("编辑")').first();
  if (await stopBtn.isVisible().catch(() => false)) { await stopBtn.click().catch(() => {}); await page.waitForTimeout(500); }
  // 元件库可能被折叠，展开
  const unfold = page.locator('.editor-toolbar button:has-text("折叠"), .editor-toolbar button:has-text("展开")').first();
  if (await unfold.isVisible().catch(() => false)) {
    const hasSearch = await page.locator('.devlib-search input').count();
    if (!hasSearch) { await unfold.click().catch(() => {}); await page.waitForTimeout(400); }
  }
  await page.waitForSelector('.devlib-search input', { timeout: 10000 });

  // 清空
  const clearBtn = page.locator('.editor-toolbar button:has-text("清空元件"), .editor-toolbar button:has-text("清空")').first();
  if (await clearBtn.isVisible().catch(() => false)) {
    page.once('dialog', (d) => d.accept());
    await clearBtn.click();
    await page.waitForTimeout(500);
  }

  // 放置常开
  const search = page.locator('.devlib-search input').first();
  await search.click(); await search.fill('按钮'); await page.waitForTimeout(300);
  await page.locator('.devlib-item', { hasText: '按钮（常开）' }).first().click();
  await page.waitForTimeout(200);
  const vp = page.locator('.canvas-viewport').first();
  const vb = await vp.boundingBox();
  await page.mouse.click(vb.x + 300, vb.y + 240);
  await page.waitForTimeout(500);
  // 放置常闭
  await search.click(); await search.fill('按钮'); await page.waitForTimeout(300);
  await page.locator('.devlib-item', { hasText: '按钮（常闭）' }).first().click();
  await page.waitForTimeout(200);
  await page.mouse.click(vb.x + 520, vb.y + 240);
  await page.waitForTimeout(500);

  let st = await domState();
  log('放置后:', JSON.stringify(st.devs.map((d) => ({ id: d.id, label: d.label, nc: d.nc }))));
  const noDev = st.devs.find((d) => d.nc === false);
  const ncDev = st.devs.find((d) => d.nc === true);
  if (!noDev || !ncDev) { log('!! 未找到常开+常闭'); process.exit(3); }

  // 属性面板把常闭编号改成 SB1
  const ncLabel = page.locator(`.svg-host text[data-dev-label="${ncDev.id}"]`).first();
  const nlb = await ncLabel.boundingBox();
  if (nlb) await page.mouse.click(nlb.x + nlb.width / 2, nlb.y + nlb.height / 2);
  await page.waitForTimeout(400);
  const input = page.locator('.editor-side input.text-input').first();
  await input.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('SB1', { delay: 80 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  st = await domState();
  log('改编号后:', JSON.stringify(st.devs.map((d) => ({ id: d.id, label: d.label, nc: d.nc }))));
  check('两个按钮编号同为 SB1', st.devs.every((d) => d.label === 'SB1'), JSON.stringify(st.devs.map((d) => d.label)));

  // 运行
  await page.locator('.editor-toolbar button:has-text("运行仿真")').first().click();
  await page.waitForTimeout(500);
  st = await domState();
  const sNo = st.devs.find((d) => d.id === noDev.id);
  const sNc = st.devs.find((d) => d.id === ncDev.id);
  check('未按：常开断开、常闭闭合', !sNo.actuatorPressed && sNo.angle < -10 && sNc.angle > 10,
    JSON.stringify({ no: { p: sNo.actuatorPressed, a: sNo.angle }, nc: { p: sNc.actuatorPressed, a: sNc.angle } }));

  // 点击常开按钮中心
  const noBox = await page.locator(`.svg-host g.dev[data-dev="${noDev.id}"]`).first().boundingBox();
  await page.mouse.move(noBox.x + noBox.width / 2, noBox.y + noBox.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(450);
  st = await domState();
  const pNo = st.devs.find((d) => d.id === noDev.id);
  const pNc = st.devs.find((d) => d.id === ncDev.id);
  log('按下后:', JSON.stringify({ no: { p: pNo.actuatorPressed, a: pNo.angle }, nc: { p: pNc.actuatorPressed, a: pNc.angle } }));
  check('按下常开：常开闭合（推杆按下+刀身合上）', pNo.actuatorPressed && pNo.angle > -10, JSON.stringify({ p: pNo.actuatorPressed, a: pNo.angle }));
  check('按下常开：同编号常闭也联动（推杆按下+刀身断开）', pNc.actuatorPressed && pNc.angle < 10, JSON.stringify({ p: pNc.actuatorPressed, a: pNc.angle }));
  log('状态面板:', st.statusPanel.slice(0, 200));

  await page.mouse.up();
  await page.waitForTimeout(350);
  st = await domState();
  const rNo = st.devs.find((d) => d.id === noDev.id);
  const rNc = st.devs.find((d) => d.id === ncDev.id);
  log('松开后:', JSON.stringify({ no: { p: rNo.actuatorPressed, a: rNo.angle }, nc: { p: rNc.actuatorPressed, a: rNc.angle } }));
  check('松开复原：常开断开、常闭闭合', !rNo.actuatorPressed && rNo.angle < -10 && !rNc.actuatorPressed && rNc.angle > 10,
    JSON.stringify({ no: { p: rNo.actuatorPressed, a: rNo.angle }, nc: { p: rNc.actuatorPressed, a: rNc.angle } }));
} finally {
  await browser.close();
}
