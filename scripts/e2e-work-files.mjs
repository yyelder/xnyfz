/**
 * 工作台分区导出 / 导入端到端验证
 * ------------------------------------------------------------------
 * 1. 家庭 / 工业分区各有「导出」「导入」按钮
 * 2. 导出到所选文件夹：每个电路一个独立 JSON 文件，内容为该电路完整数据
 * 3. 从文件夹导入 JSON：归入目标分区、换新 id、持久化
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

// 模拟 File System Access API 的目录选择器，精确检查写入的文件名与内容
await page.addInitScript(() => {
  window.__exported = [];
  window.__importFiles = [];
  window.showDirectoryPicker = async () => ({
    getFileHandle: async (name) => {
      let content = '';
      return {
        createWritable: async () => ({
          write: async (text) => {
            content = text;
          },
          close: async () => {
            window.__exported.push({ name, content });
          },
        }),
      };
    },
    entries: async function* () {
      for (const f of window.__importFiles || []) {
        yield [f.name, { kind: 'file', getFile: async () => ({ text: async () => f.content }) }];
      }
    },
  });
});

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

  check('家庭分区有导出/导入按钮',
    await page.locator('[data-export="home"]').count() === 1 && await page.locator('[data-import="home"]').count() === 1);
  check('工业分区有导出/导入按钮',
    await page.locator('[data-export="industrial"]').count() === 1 && await page.locator('[data-import="industrial"]').count() === 1);

  /* --- 导出家庭作品 --- */
  await page.click('[data-export="home"]');
  await page.waitForFunction(() => window.__exported.length === 2);
  const homeFiles = await page.evaluate(() => window.__exported);
  check('家庭作品导出为 2 个独立文件', homeFiles.length === 2);
  check('文件名使用作品名', homeFiles.map((f) => f.name).join(',') === '客厅照明电路.json,卧室双控照明.json', homeFiles.map((f) => f.name).join(','));
  const parsedHome = homeFiles.map((f) => JSON.parse(f.content));
  check('每个文件只含一个电路', parsedHome.every((c) => c.kind === 'work' && Array.isArray(c.devices) && Array.isArray(c.nets)));
  check('导出内容含真实电路数据', parsedHome[0].devices.some((d) => d.type === 'el_lamp'), `${parsedHome[0].devices.length} 个元件`);
  check('导出提示出现', (await page.locator('[data-toast]').textContent()).includes('所选文件夹'));

  /* --- 导出工业作品 --- */
  await page.evaluate(() => { window.__exported = []; });
  await page.click('[data-export="industrial"]');
  await page.waitForFunction(() => window.__exported.length === 1);
  const industrialFiles = await page.evaluate(() => window.__exported);
  check('工业作品单独导出为 1 个文件', industrialFiles.length === 1 && industrialFiles[0].name === '电机自锁控制.json', industrialFiles[0]?.name);
  check('工业文件内容为工业电路', JSON.parse(industrialFiles[0].content).category === 'industrial');

  /* --- 导入到工业分区 --- */
  await page.evaluate((files) => {
    window.__importFiles = files.map((f) => {
      const data = JSON.parse(f.content);
      data.title = `导入-${data.title}`;
      data.id = `source-${data.id}`;
      data.category = 'home';
      data.sourceWorkId = 'course-old';
      return { name: `导入-${f.name}`, content: JSON.stringify(data) };
    });
  }, homeFiles);
  await page.click('[data-import="industrial"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-section="industrial"] .wb-card').length === 3);
  const industrialTitles = await titlesOf('industrial');
  check('导入的作品出现在工业分区', industrialTitles.includes('导入-客厅照明电路') && industrialTitles.includes('导入-卧室双控照明'), industrialTitles.join(' / '));

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('scj.user-circuits.v1') || '[]'));
  const imported = stored.filter((c) => c.title.startsWith('导入-'));
  check('导入作品已存入资源库', imported.length === 2);
  check('导入作品强制归入目标分区', imported.every((c) => c.category === 'industrial' && c.kind === 'work'));
  check('导入作品换新 id 且清除课程关联',
    imported.every((c) => c.id.startsWith('work-') && !('sourceWorkId' in c)));

  await page.reload();
  await page.waitForSelector('[data-section="industrial"] .wb-card');
  check('刷新后导入作品仍在', (await titlesOf('industrial')).includes('导入-客厅照明电路'));

  await page.screenshot({ path: 'scripts/work-files-verification.png', fullPage: true });
  check('页面无运行时错误', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
} catch (err) {
  check('E2E 流程未抛错', false, String(err && err.message ? err.message : err));
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
await browser.close();
process.exit(pass === results.length ? 0 : 1);
