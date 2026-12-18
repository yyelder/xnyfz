/**
 * 管理后台：用户管理隐藏管理员 / 重置密码弹窗 / 回收站 —— 端到端验证（真实 UI 操作）
 * ------------------------------------------------------------------
 * 1. 用户管理页签只列普通用户，管理员账号不出现在列表里
 * 2. 重置密码：应用内弹窗输入 → 成功弹窗明确回显「重置成功，密码为 XXX」
 * 3. 删除电路后「课程电路」不再显示，电路进入「回收站」
 * 4. 回收站可导出 JSON 文件（内容完整）、可恢复、可彻底删除
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';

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

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
// 管理后台的删除确认走原生 confirm，这里统一接受
page.on('dialog', (d) => d.accept());

const suffix = Date.now().toString(36);
const tempUser = `trash-ui-${suffix}`;
const circuitId = `verify-trash-ui-${suffix}`;
let token = '';
let userId = '';

try {
  const login = await api('/auth/login', {
    method: 'POST',
    body: { username: '00852', password: '00852', system: 'simulation' },
  });
  token = login.data.token;
  check('管理员登录接口', login.status === 200 && !!token);

  const created = await api('/users', {
    method: 'POST',
    token,
    body: { username: tempUser, password: 'ui1234', role: 'user', displayName: '回收站测试' },
  });
  userId = created.data.user?.id;
  check('创建测试普通用户', created.status === 200 && !!userId);

  await api('/circuits', {
    method: 'POST',
    token,
    body: {
      id: circuitId,
      title: '回收站验证电路',
      kind: 'course',
      category: 'drive',
      devices: [],
      nets: [],
      notes: [{ id: 'T1', text: '彩色文字', plain: true, color: '#d0342c', x: 100, y: 100 }],
    },
  });

  await page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  await page.locator('.login-form input').nth(0).fill('00852');
  await page.locator('.login-form input').nth(1).fill('00852');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.admin-panel', { timeout: 15000 });

  /* 1. 用户管理不显示管理员（账号写在输入框里，取 input 的值判断） */
  await page.locator('.admin-tabs button', { hasText: '用户管理' }).click();
  await page.waitForSelector('.admin-table tbody tr', { timeout: 8000 });
  const userNames = await page
    .locator('.admin-body:visible .admin-table tbody tr')
    .evaluateAll((rows) => rows.map((r) => r.querySelector('td input')?.value || ''));
  check('用户管理列出普通用户', userNames.includes(tempUser), userNames.join(','));
  check('用户管理不显示管理员账号', !userNames.includes('00852'), userNames.join(','));

  /* 2. 重置密码弹窗 */
  const rowIndex = userNames.indexOf(tempUser);
  const row = page.locator('.admin-body:visible .admin-table tbody tr').nth(Math.max(0, rowIndex));
  await row.getByRole('button', { name: '重置密码' }).click();
  await page.waitForSelector('[data-modal="reset-input"]', { timeout: 5000 });
  check('重置密码弹出输入框（不再用 window.prompt）', await page.locator('[data-modal="reset-input"]').isVisible());
  await page.locator('[data-modal="reset-input"] input').fill('reset8899');
  await page.locator('[data-modal="reset-input"]').getByRole('button', { name: '确认重置' }).click();
  await page.waitForSelector('[data-modal="reset-result"]', { timeout: 8000 });
  const resultText = (await page.locator('[data-modal="reset-result"]').innerText()).replace(/\s+/g, ' ');
  check('成功弹窗提示「重置成功」', resultText.includes('重置成功'), resultText);
  check('成功弹窗回显新密码', resultText.includes('reset8899'), resultText);
  await page.locator('[data-modal="reset-result"]').getByRole('button', { name: '知道了' }).click();
  check('关闭后弹窗消失', (await page.locator('[data-modal="reset-result"]').count()) === 0);

  const relogin = await api('/auth/login', {
    method: 'POST',
    body: { username: tempUser, password: 'reset8899', system: 'simulation' },
  });
  check('新密码可登录', relogin.status === 200);

  /* 3. 删除后课程电路不再显示，进回收站 */
  await page.locator('.admin-tabs button', { hasText: /^课程电路$/ }).click();
  await page.waitForSelector('.admin-group tbody tr[data-circuit-id]', { timeout: 8000 });
  const before = await page.locator(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`).count();
  check('删除前课程电路可见', before === 1);

  await page.locator(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`)
    .getByRole('button', { name: '删除' }).click();
  await page
    .locator(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`)
    .waitFor({ state: 'detached', timeout: 10000 })
    .catch(() => {});
  const after = await page.locator(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`).count();
  check('删除后课程电路不再显示', after === 0);

  await page.locator('.admin-tabs button', { hasText: '回收站' }).click();
  await page.waitForSelector(`tr[data-trash-id="${circuitId}"]`, { timeout: 8000 });
  check('回收站出现被删电路', (await page.locator(`tr[data-trash-id="${circuitId}"]`).count()) === 1);

  /* 4. 导出文件 */
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator(`tr[data-trash-id="${circuitId}"]`).getByRole('button', { name: '导出文件' }).click(),
  ]);
  const savePath = await download.path();
  const raw = fs.readFileSync(savePath, 'utf8');
  const doc = JSON.parse(raw);
  check('导出文件名以电路名命名', download.suggestedFilename().includes('回收站验证电路'), download.suggestedFilename());
  check('导出内容为完整电路数据', doc.id === circuitId && doc.notes?.[0]?.color === '#d0342c');

  /* 恢复 */
  await page.locator(`tr[data-trash-id="${circuitId}"]`).getByRole('button', { name: '恢复' }).click();
  await page
    .locator(`tr[data-trash-id="${circuitId}"]`)
    .waitFor({ state: 'detached', timeout: 10000 })
    .catch(() => {});
  check('恢复后离开回收站', (await page.locator(`tr[data-trash-id="${circuitId}"]`).count()) === 0);
  await page.locator('.admin-tabs button', { hasText: /^课程电路$/ }).click();
  await page.waitForSelector(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`, { timeout: 8000 }).catch(() => {});
  check('恢复后回到课程电路', (await page.locator(`.admin-group tbody tr[data-circuit-id="${circuitId}"]`).count()) === 1);

  /* 彻底删除（走接口清理，UI 按钮另有确认弹窗） */
  await api(`/circuits/${circuitId}`, { method: 'DELETE', token });
  const purge = await api(`/circuits/${circuitId}/purge`, { method: 'DELETE', token });
  check('彻底删除', purge.status === 200 && purge.data.purged === true);

  check('页面运行无脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
} finally {
  if (userId && token) await api(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE', token });
  if (circuitId && token) await api(`/circuits/${encodeURIComponent(circuitId)}/purge`, { method: 'DELETE', token }).catch(() => {});
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
