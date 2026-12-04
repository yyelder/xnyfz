/**
 * 工作台改造端到端验证
 * ------------------------------------------------------------------
 * 1. 我的作品按「家庭作品 / 工业作品」分区展示，卡片使用真实原理图缩略图
 * 2. 卡片与名称放大，名称清晰可读
 * 3. 复制为新作品：空名 / 同名被拒绝，改名后生成副本
 * 4. 分区排序开关开启后可拖动排序，刷新后顺序保持
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));

async function createWork(entryText, title) {
  await page.click(`.wb-entry:has-text("${entryText}")`);
  await page.waitForSelector('.title-input');
  const tutorial = page.locator('.tutorial-card');
  if (await tutorial.isVisible().catch(() => false)) {
    await page.click('.tutorial-card .btn.primary');
    await tutorial.waitFor({ state: 'hidden' });
  }
  await page.fill('.title-input', title);
  await page.click('[data-op="editor-save"]');
  await page.waitForTimeout(180);
  await page.click('[data-op="editor-back"]');
  await page.waitForSelector('.workbench');
}

const titlesOf = (section) =>
  page
    .locator(`[data-section="${section}"] .wb-card .wb-card-title`)
    .evaluateAll((els) => els.map((e) => e.textContent.trim()));

try {
  await page.goto(`${BASE}/?view=workbench`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('.wb-entry');

  await createWork('家庭电路仿真', '客厅照明电路');
  await createWork('家庭电路仿真', '卧室双控照明');
  await createWork('工业电路仿真', '电机自锁控制');

  /* --- 分区 --- */
  check('家庭作品分区存在', await page.locator('[data-section="home"]').count() === 1);
  check('工业作品分区存在', await page.locator('[data-section="industrial"]').count() === 1);
  check('家庭作品有 2 个', (await titlesOf('home')).length === 2, (await titlesOf('home')).join(' / '));
  check('工业作品有 1 个', (await titlesOf('industrial')).length === 1, (await titlesOf('industrial')).join(' / '));

  /* --- 真实缩略图 --- */
  const thumb = await page.evaluate(() => {
    const svg = document.querySelector('[data-section="home"] .wb-thumb-art svg');
    if (!svg) return null;
    return {
      viewBox: svg.getAttribute('viewBox'),
      texts: [...svg.querySelectorAll('text')].map((t) => t.textContent).filter(Boolean),
      cardTitleFont: getComputedStyle(document.querySelector('.wb-card-title')).fontSize,
      thumbWidth: document.querySelector('.wb-thumb').getBoundingClientRect().width,
    };
  });
  check('缩略图由真实电路渲染', !!thumb, thumb ? JSON.stringify(thumb.texts.slice(0, 5)) : 'no svg');
  check('缩略图取景裁到内容（非整张 2400x1500 画布）', !!thumb && !thumb.viewBox.includes('2400'), thumb?.viewBox);
  check('缩略图包含真实元件编号', !!thumb && thumb.texts.some((t) => /EL1|SA1|SA2|L|N/.test(t)));
  check('作品名称字号已放大 (>=16px)', !!thumb && parseFloat(thumb.cardTitleFont) >= 16, thumb?.cardTitleFont);
  check('缩略图宽度放大 (>=280px)', !!thumb && thumb.thumbWidth >= 280, `${thumb?.thumbWidth}px`);

  /* --- 复制（必须改名） --- */
  await page.click('[data-section="home"] .wb-card:first-child [data-copy]');
  await page.waitForSelector('[data-copy-input]');
  await page.fill('[data-copy-input]', '');
  await page.click('[data-copy-confirm]');
  check('空名称被拒绝', await page.locator('[data-copy-error]').isVisible());
  check('空名称未产生副本', (await titlesOf('home')).length === 2);

  await page.fill('[data-copy-input]', '客厅照明电路');
  await page.click('[data-copy-confirm]');
  check('同名被拒绝', (await page.locator('[data-copy-error]').textContent()).includes('不能与原名称相同'));

  await page.fill('[data-copy-input]', '客厅照明电路-副本');
  await page.click('[data-copy-confirm]');
  await page.waitForTimeout(250);
  const afterCopy = await titlesOf('home');
  check('改名后成功复制', afterCopy.length === 3 && afterCopy.includes('客厅照明电路-副本'), afterCopy.join(' / '));
  check('复制不影响工业分区', (await titlesOf('industrial')).length === 1);

  /* --- 分区排序开关 + 拖动 --- */
  check('排序开关存在', await page.locator('[data-sort-toggle="home"]').count() === 1);
  await page.click('[data-sort-toggle="home"]');
  check('开启排序后显示提示', await page.locator('[data-section="home"] .wb-sort-hint').isVisible());
  const before = await titlesOf('home');
  const cards = page.locator('[data-section="home"] .wb-card');
  await cards.nth(2).dragTo(cards.nth(0));
  await page.waitForTimeout(250);
  const after = await titlesOf('home');
  check('拖动后组内顺序改变', before.join('|') !== after.join('|'), `${before.join('/')} → ${after.join('/')}`);

  await page.reload();
  await page.waitForSelector('[data-section="home"] .wb-card');
  const persisted = await titlesOf('home');
  check('刷新后排序保持', persisted.join('|') === after.join('|'), persisted.join(' / '));

  await page.screenshot({ path: 'scripts/workbench-verification.png', fullPage: true });
  check('页面无运行时错误', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
} catch (err) {
  check('E2E 流程未抛错', false, String(err && err.message ? err.message : err));
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
await browser.close();
process.exit(pass === results.length ? 0 : 1);
