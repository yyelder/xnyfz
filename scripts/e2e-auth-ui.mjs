/**
 * 登录与权限界面端到端验证
 * ------------------------------------------------------------------
 * 1. 默认登录页只有一个入口，管理员登录后自动打开管理后台
 * 2. 管理后台把工作台电路与课程电路分成独立页签，各自再按照明/电力拖动分成两个分组并内置排序
 * 3. 普通用户没有管理后台入口，也没有后台弹窗
 * 4. 管理员可重置用户密码（接口层断言，重置后旧令牌失效）
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const API = `${BASE}/api`;
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'}${name}${extra ? ` — ${extra}` : ''}`);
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
let tempUser = null;

try {
  const adminLogin = await api('/auth/login', {
    method: 'POST',
    body: { username: '00852', password: '00852', system: 'simulation' },
  });
  check('管理员通过统一入口登录', adminLogin.status === 200 && adminLogin.data.user?.role === 'admin');
  const adminToken = adminLogin.data.token;

  const username = `ui-${Date.now().toString(36)}`;
  const created = await api('/users', {
    method: 'POST',
    token: adminToken,
    body: { username, password: 'ui1234', role: 'user' },
  });
  tempUser = created.data.user;
  check('管理员创建测试普通用户', created.status === 200 && !!tempUser?.id);

  await page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  check('默认显示登录界面', await page.locator('.login-card').isVisible());
  check('已去掉管理员系统登录入口', (await page.locator('.login-system').count()) === 0);

  await page.locator('.login-form input').nth(0).fill('00852');
  await page.locator('.login-form input').nth(1).fill('00852');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.admin-panel', { timeout: 10000 });
  check('管理员登录自动打开管理后台', await page.locator('.admin-panel').isVisible());

  const tabs = await page.locator('.admin-tabs button').allTextContents();
  check('管理后台含独立的工作台/课程电路页签', tabs.includes('工作台电路') && tabs.includes('课程电路'), tabs.join('/'));

  await page.locator('.admin-tabs button', { hasText: /^工作台电路$/ }).click();
  // 分组表格数据来自异步接口，固定等待在慢机器上会读到尚未填充的空表；等电路行出现再断言
  await page.waitForSelector('.admin-group tbody tr[data-circuit-id]', { timeout: 8000 }).catch(() => {});
  check('工作台电路页独立展示', await page.locator('.admin-filter strong', { hasText: '仿真工作台电路' }).isVisible());
  const wbGroups = await page.locator('.admin-group .admin-group-name').allTextContents();
  check('工作台页按照明/电力拖动分成两组', wbGroups.join('/') === '照明电路/电力拖动电路', wbGroups.join('/'));
  const moveButtons = await page.locator('.admin-group [data-op="up"], .admin-group [data-op="down"]').count();
  check('分组内提供上移/下移排序按钮', moveButtons > 0, `按钮数=${moveButtons}`);

  await page.locator('.admin-tabs button', { hasText: /^课程电路$/ }).click();
  await page.waitForSelector('.admin-group tbody tr', { timeout: 8000 }).catch(() => {});
  check('课程电路页独立展示', await page.locator('.admin-filter strong', { hasText: '课程仿真电路' }).isVisible());
  const courseGroups = await page.locator('.admin-group .admin-group-name').allTextContents();
  check('课程页按照明/电力拖动分成两组', courseGroups.join('/') === '照明电路/电力拖动电路', courseGroups.join('/'));

  await page.locator('.admin-tabs button', { hasText: '用户管理' }).click();
  check('用户列表提供重置密码按钮', (await page.getByRole('button', { name: '重置密码' }).count()) >= 1);

  const reset = await api(`/users/${encodeURIComponent(tempUser.id)}/reset-password`, {
    method: 'POST',
    token: adminToken,
    body: { password: 'reset7788' },
  });
  check('管理员可重置用户密码', reset.status === 200 && reset.data.reset === true);
  const oldLogin = await api('/auth/login', {
    method: 'POST',
    body: { username, password: 'ui1234', system: 'simulation' },
  });
  check('重置后旧密码无法登录', oldLogin.status === 401, `status=${oldLogin.status}`);

  await page.locator('.admin-panel header button', { hasText: '关闭' }).click();
  await page.locator('.auth-area button', { hasText: '退出' }).click();
  await page.locator('.login-form input').nth(0).fill(username);
  await page.locator('.login-form input').nth(1).fill('reset7788');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.auth-area .auth-user', { timeout: 10000 });
  check('普通用户可用重置后的密码登录', await page.locator('.auth-area .auth-user').isVisible());
  check('普通用户看不到管理后台入口', (await page.getByRole('button', { name: '管理后台' }).count()) === 0);
  check('普通用户看不到管理后台弹窗', (await page.locator('.admin-panel').count()) === 0);

  check('页面运行无脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
} finally {
  if (tempUser?.id) {
    const admin = await api('/auth/login', {
      method: 'POST',
      body: { username: '00852', password: '00852', system: 'simulation' },
    });
    if (admin.data.token) await api(`/users/${encodeURIComponent(tempUser.id)}`, { method: 'DELETE', token: admin.data.token });
  }
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
