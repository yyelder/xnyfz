/**
 * 课程仿真删除 → 管理后台同步 —— 端到端验证
 * ------------------------------------------------------------------
 * 管理员在「课程仿真」里删除一门官方课程后：
 *  1. 服务端记录被软删除，管理后台「课程电路」不再显示该电路
 *  2. 电路进入管理后台「回收站」，可导出文件 / 恢复
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const API = `${BASE}/api`;
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

async function api(path, { method = 'GET', token, body } = {}) {
  const resp = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: resp.status, data: await resp.json().catch(() => ({})) };
}

const id = `verify-course-del-${Date.now().toString(36)}`;
const title = '课程删除同步验证';
let token = '';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
page.on('dialog', (d) => d.accept());

try {
  const login = await api('/auth/login', {
    method: 'POST',
    body: { username: '00852', password: '00852', system: 'simulation' },
  });
  token = login.data.token;

  const created = await api('/circuits', {
    method: 'POST',
    token,
    body: { id, title, kind: 'course', category: 'drive', official: true, devices: [], nets: [], theory: ['验证用'] },
  });
  check('创建官方课程电路', created.status === 200 && created.data.circuit?.official === true);

  await page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  await page.locator('.login-form input').nth(0).fill('00852');
  await page.locator('.login-form input').nth(1).fill('00852');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.admin-panel', { timeout: 15000 });
  await page.locator('.admin-panel header button', { hasText: '关闭' }).click();

  /* 展开「电力拖动控制」大类并打开刚建的课程 */
  const body = page.locator('.cat-body[data-cat-body="drive"]');
  if (!(await body.isVisible().catch(() => false))) {
    await page.locator('.cat-head[data-cat="drive"]').click();
    await page.waitForTimeout(300);
  }
  const item = page.locator(`.course-item[data-course-id="${id}"]`).first();
  await item.click({ force: true });
  await page.waitForTimeout(500);

  // 只点「打开页面上端」目录操作条里的删除，避免误删别的课程
  await page.locator('[data-catalog-bar] [data-op="delete"]').click();
  await page.locator('[data-catalog-bar] [data-op="del-confirm"]').click();
  await page.waitForTimeout(1200);

  const all = (await api('/circuits/all', { token })).data.circuits || [];
  check('删除后管理后台「课程电路」不再显示', !all.some((c) => c.id === id));

  const trash = (await api('/circuits/trash', { token })).data.circuits || [];
  const row = trash.find((c) => c.id === id);
  check('被删课程进入回收站', !!row);
  check('回收站保留完整电路数据（可导出）', !!row && Array.isArray(row.devices) && row.title === title);

  /* 恢复后重新出现在课程电路 */
  const restored = await api(`/circuits/${id}/restore`, { method: 'POST', token });
  check('可从回收站恢复', restored.status === 200);
  const allAfter = (await api('/circuits/all', { token })).data.circuits || [];
  check('恢复后课程电路重新显示', allAfter.some((c) => c.id === id));

  check('页面运行无脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
} catch (err) {
  check('测试执行未异常', false, String(err?.message || err).slice(0, 300));
} finally {
  if (token) {
    await api(`/circuits/${id}`, { method: 'DELETE', token }).catch(() => {});
    await api(`/circuits/${id}/purge`, { method: 'DELETE', token }).catch(() => {});
  }
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
