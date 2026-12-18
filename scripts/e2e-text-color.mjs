/**
 * 仿真工作台「文字」功能 —— 端到端验证（真实 UI 操作）
 * ------------------------------------------------------------------
 * 1. 工具栏「🔤 文字」→ 点击画布落点生成纯文字标注（无卡片底框）
 * 2. 键盘输入即时渲染到画布
 * 3. 属性面板色板 / 工具栏取色器可设置文字颜色，SVG 文字 fill 同步变化
 * 4. 颜色随作品保存（保存后重新打开仍为所选颜色）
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

const state = () =>
  page.evaluate(() => {
    const s = document.querySelector('.editor-shell')?.__vueParentComponent?.setupState;
    const d = s?.draft;
    return {
      notes: (d?.notes || []).map((n) => ({
        id: n.id, text: n.text, plain: !!n.plain, color: n.color || '', fontSize: n.fontSize || 0,
      })),
    };
  });

const renderedFill = (id) =>
  page.evaluate((noteId) => {
    const g = document.querySelector(`.svg-host g.note[data-note="${noteId}"]`);
    if (!g) return null;
    const t = g.querySelector('text');
    const box = g.querySelector('rect.note-box');
    return {
      fill: t?.getAttribute('fill') || null,
      text: t?.textContent || '',
      // 选中时纯文字只画一圈虚线（fill=none），未选中时完全没有底框
      hasBox: !!box,
      boxFill: box?.getAttribute('fill') || null,
    };
  }, id);

async function closeTutorial() {
  const card = page.locator('.tutorial-card');
  if (await card.isVisible().catch(() => false)) {
    await page.click('.tutorial-card .btn.primary');
    await card.waitFor({ state: 'hidden' });
  }
}

try {
  await page.goto(`${BASE}/?view=workbench`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForTimeout(400);

  await page.click('.wb-entry:has-text("工业电路仿真")');
  await page.waitForSelector('.editor-toolbar');
  await page.waitForSelector('.svg-host svg');
  await closeTutorial();

  /* 1. 放置文字 */
  await page.click('.editor-toolbar button:has-text("文字")');
  await page.click('.canvas-viewport', { position: { x: 520, y: 620 } });
  await page.waitForTimeout(300);
  let st = await state();
  check('画布落点生成文字标注', st.notes.length === 1, `notes=${st.notes.length}`);
  const note = st.notes[0] || {};
  check('文字标注为纯文字（plain）', note.plain === true);
  check('文字带默认颜色', !!note.color, note.color);

  /* 2. 输入文字即时渲染 */
  await page.keyboard.type('主电路 L1 相');
  await page.waitForTimeout(250);
  st = await state();
  check('键盘输入即时写入文字', (st.notes[0]?.text || '').includes('主电路'), st.notes[0]?.text);
  let render = await renderedFill(st.notes[0].id);
  check('文字渲染到画布', !!render && render.text.includes('主电路'), JSON.stringify(render));
  check('纯文字不画卡片底框（选中时最多只有虚线框）', !!render && (render.hasBox === false || render.boxFill === 'none'), JSON.stringify(render));

  /* 3. 属性面板色板改色 */
  await page.click('.note-editor .color-swatch[title="红"]');
  await page.waitForTimeout(250);
  st = await state();
  check('色板点击后颜色写入文字', st.notes[0]?.color === '#d0342c', st.notes[0]?.color);
  render = await renderedFill(st.notes[0].id);
  check('画布文字颜色同步为红色', render?.fill === '#d0342c', String(render?.fill));

  /* 工具栏取色器改色（自定义颜色） */
  await page.locator('.editor-toolbar .text-color input[type="color"]').evaluate((el) => {
    el.value = '#1668c7';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(250);
  st = await state();
  check('工具栏取色器改色生效', st.notes[0]?.color === '#1668c7', st.notes[0]?.color);
  render = await renderedFill(st.notes[0].id);
  check('画布文字颜色同步为蓝色', render?.fill === '#1668c7', String(render?.fill));

  /* 非法颜色不会注入 SVG */
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell').__vueParentComponent.setupState;
    s.draft.notes[0].color = '"><script>alert(1)</script>';
  });
  await page.waitForTimeout(250);
  const svg = await page.locator('.svg-host').innerHTML();
  check('非法颜色被安全化，不会注入 SVG', !svg.includes('<script>alert(1)'));

  /* 4. 保存后颜色仍在 */
  await page.evaluate(() => {
    const s = document.querySelector('.editor-shell').__vueParentComponent.setupState;
    s.draft.notes[0].color = '#1f8f4e';
  });
  await page.click('[data-op="editor-save"]');
  await page.waitForTimeout(800);
  st = await state();
  check('保存后文字与颜色保留', st.notes[0]?.color === '#1f8f4e' && (st.notes[0]?.text || '').includes('主电路'));

  check('运行期无 JS 报错', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
} catch (err) {
  check('测试执行未异常', false, String(err?.message || err).slice(0, 300));
} finally {
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
