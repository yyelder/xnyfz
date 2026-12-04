/**
 * Electron 登录回归：模拟桌面端 UA + 预加载桥，验证 API 基址规范化。
 * ------------------------------------------------------------------
 * 曾经的错误：桌面端 apiBase 是裸地址 http://127.0.0.1:3001，
 * 而 request() 拼接的路径不带 /api，导致请求 /auth/login 返回 404“接口不存在”。
 * 本测试覆盖手动登录与命令行会话恢复两条路径。
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const API = `${BASE}/api`;
const BRIDGE_BASE = 'http://127.0.0.1:3001';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Electron/30.0.0';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function makePage({ token = '' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: UA });
  await context.addInitScript(({ token: initialToken, apiBase }) => {
    // 模拟 contextBridge 的结构化克隆约束：传 Proxy/函数等非普通对象会像真实 Electron 一样报错
    window.__cloneErrors = [];
    const mustBeClonable = (label, value) => {
      try {
        structuredClone(value);
      } catch (e) {
        window.__cloneErrors.push(`${label}: ${e.message}`);
      }
    };
    // 模拟 preload.js 注入的桥：主进程传来的基址故意是裸地址，覆盖历史行为
    window.scjApi = {
      getSession: async () => ({ token: initialToken, user: null, apiBase }),
      saveSession: async (payload) => { mustBeClonable('saveSession', payload); return true; },
      getBundle: async () => ({ deviceTypes: [], circuits: [], meta: { source: 'desktop', updatedAt: Date.now() } }),
      saveCircuit: async (doc) => { mustBeClonable('saveCircuit', doc); },
      deleteCircuit: async () => {},
      resetResources: async () => {},
      exportWorkFolder: async (files) => { mustBeClonable('exportWorkFolder', files); return { canceled: true }; },
      importWorkFolder: async () => ({ canceled: true }),
    };
  }, { token, apiBase: BRIDGE_BASE });
  const page = await context.newPage();
  const requests = { login: [], session: [] };
  const notFound = [];
  const pageErrors = [];
  page.on('request', (r) => {
    const url = r.url();
    if (url.includes('/auth/login')) requests.login.push(url);
    if (url.includes('/auth/session')) requests.session.push(url);
  });
  page.on('response', (r) => {
    if (r.status() === 404 && !/favicon/i.test(r.url())) notFound.push(r.url());
  });
  page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
  return { context, page, requests, notFound, pageErrors };
}

try {
  const { context, page, requests, notFound, pageErrors } = await makePage();
  await page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  const ua = await page.evaluate(() => navigator.userAgent);
  const hasBridge = await page.evaluate(() => !!window.scjApi);
  check('模拟环境确为 Electron 且桥已注入', /Electron/i.test(ua) && hasBridge);

  await page.locator('.login-form input').nth(0).fill('00852');
  await page.locator('.login-form input').nth(1).fill('00852');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.admin-panel', { timeout: 10000 });
  check('桌面端手动登录成功', await page.locator('.admin-panel').isVisible());
  check(
    '登录请求命中 /api/auth/login',
    requests.login.length === 1 && requests.login[0].endsWith('/api/auth/login'),
    requests.login.join(' | '),
  );
  check('登录过程无 404', notFound.length === 0, notFound.slice(0, 3).join(' | '));
  check('手动登录无脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
  const cloneErrors = await page.evaluate(() => window.__cloneErrors || []);
  check('跨桥会话参数可结构化克隆', cloneErrors.length === 0, cloneErrors.join(' | '));
  await context.close();

  // 命令行登录场景：主进程托管 token，渲染进程通过桥恢复会话
  const loginResp = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: '00852', password: '00852', system: 'simulation' }),
  });
  const { token } = await loginResp.json();
  check('取得命令行模拟令牌', !!token);

  const restored = await makePage({ token });
  await restored.page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  await restored.page.waitForSelector('.admin-panel', { timeout: 10000 });
  check('桌面端会话恢复后直接进入管理后台', await restored.page.locator('.admin-panel').isVisible());
  check(
    '会话探测命中 /api/auth/session',
    restored.requests.session.length >= 1 && restored.requests.session.every((u) => u.includes('/api/auth/session')),
    restored.requests.session.join(' | '),
  );
  check('会话恢复无 404', restored.notFound.length === 0, restored.notFound.slice(0, 3).join(' | '));
  check('会话恢复无脚本错误', restored.pageErrors.length === 0, restored.pageErrors.join(' | '));
  const restoredCloneErrors = await restored.page.evaluate(() => window.__cloneErrors || []);
  check('会话恢复跨桥参数可克隆', restoredCloneErrors.length === 0, restoredCloneErrors.join(' | '));
  await restored.context.close();
} finally {
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
