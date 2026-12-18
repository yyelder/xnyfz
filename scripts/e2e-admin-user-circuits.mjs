/**
 * 管理后台：管理员电路 / 普通用户电路分页签 + 搜索 + 分页 + 导出（真实 UI 操作）
 * ------------------------------------------------------------------
 * 1. 「工作台电路 / 课程电路」只显示管理员的电路（官方 + 管理员自建）
 * 2. 新增「用户工作台电路 / 用户课程电路」两个页签，只显示普通用户的电路
 * 3. 两个新页签与回收站都支持关键字搜索、分页（每页条数 / 上下页 / 跳页）
 * 4. 「导出全部」只弹一次目录选择，把所有电路一次性写进同一个文件夹
 *
 * 导出走网页端 File System Access API：这里用桩替换 showDirectoryPicker，
 * 记录「弹了几次目录选择」与「实际写入了哪些文件」，从而断言只选一次目录。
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

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
await context.addInitScript(() => {
  window.__pickerCalls = 0;
  window.__written = [];
  window.showDirectoryPicker = async () => {
    window.__pickerCalls += 1;
    return {
      kind: 'directory',
      name: 'stub-dir',
      async getFileHandle(name) {
        return {
          kind: 'file',
          async createWritable() {
            const chunks = [];
            return {
              async write(chunk) {
                chunks.push(String(chunk));
              },
              async close() {
                window.__written.push({ name, content: chunks.join('') });
              },
            };
          },
        };
      },
    };
  };
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
page.on('dialog', (d) => d.accept());

const suffix = Date.now().toString(36);
const tempUser = `ucirc-${suffix}`;
const workIds = [];
const courseIds = [];
const trashedIds = [];
const adminWorkId = `admin-work-${suffix}`;
let adminToken = '';
let userToken = '';
let userId = '';

const pad = (n) => String(n).padStart(2, '0');
const resetExportProbe = () =>
  page.evaluate(() => {
    window.__pickerCalls = 0;
    window.__written = [];
  });
const readExportProbe = () =>
  page.evaluate(() => ({ calls: window.__pickerCalls, written: window.__written }));

try {
  /* ---------------------------------------------------------- 准备数据 */
  const login = await api('/auth/login', {
    method: 'POST',
    body: { username: '00852', password: '00852', system: 'simulation' },
  });
  adminToken = login.data.token;
  check('管理员登录接口', login.status === 200 && !!adminToken);

  const created = await api('/users', {
    method: 'POST',
    token: adminToken,
    body: { username: tempUser, password: 'ui1234', role: 'user', displayName: '用户电路测试', college: '新能源学院' },
  });
  userId = created.data.user?.id;
  check('创建测试普通用户', created.status === 200 && !!userId);

  const userLogin = await api('/auth/login', {
    method: 'POST',
    body: { username: tempUser, password: 'ui1234', system: 'simulation' },
  });
  userToken = userLogin.data.token;
  check('普通用户登录', userLogin.status === 200 && !!userToken);

  for (let i = 1; i <= 14; i += 1) {
    const id = `uwork-${suffix}-${pad(i)}`;
    workIds.push(id);
    const r = await api('/circuits', {
      method: 'POST',
      token: userToken,
      body: {
        id,
        title: `用户工作电路${pad(i)}`,
        kind: 'workbench',
        category: 'lighting',
        devices: [],
        nets: [],
        supply: { system: '1ph', voltage: 220 },
      },
    });
    if (r.status !== 200) check(`创建用户工作电路 ${id}`, false, JSON.stringify(r.data).slice(0, 120));
  }
  for (let i = 1; i <= 3; i += 1) {
    const id = `ucourse-${suffix}-${pad(i)}`;
    courseIds.push(id);
    await api('/circuits', {
      method: 'POST',
      token: userToken,
      body: {
        id,
        title: `用户课程电路${pad(i)}`,
        kind: 'course',
        category: 'drive',
        devices: [],
        nets: [],
        supply: { system: '3ph', voltage: 380 },
      },
    });
  }
  const adminOwn = await api('/circuits', {
    method: 'POST',
    token: adminToken,
    body: {
      id: adminWorkId,
      title: '管理员自制工作台电路',
      kind: 'workbench',
      category: 'lighting',
      devices: [],
      nets: [],
      supply: { system: '1ph', voltage: 220 },
    },
  });
  check('管理员自建电路创建成功', adminOwn.status === 200 && adminOwn.data.circuit?.id === adminWorkId);

  // 删 3 条用户电路进回收站
  for (const id of workIds.slice(0, 3)) {
    const r = await api(`/circuits/${id}`, { method: 'DELETE', token: userToken });
    if (r.status === 200) trashedIds.push(id);
  }
  check('删除 3 条用户电路进回收站', trashedIds.length === 3, trashedIds.join(','));

  const all = (await api('/circuits/all', { token: adminToken })).data.circuits || [];
  const mine = all.find((c) => c.id === workIds[3]);
  const adminRow = all.find((c) => c.id === adminWorkId);
  check('接口返回归属人角色（普通用户）', mine?.ownerRole === 'user' && mine?.ownerName === tempUser, JSON.stringify(mine?.ownerRole));
  check('接口返回归属人角色（管理员）', adminRow?.ownerRole === 'admin', JSON.stringify(adminRow?.ownerRole));

  /* ---------------------------------------------------------- 界面 */
  await page.goto(`${BASE}/?login=1`, { waitUntil: 'networkidle' });
  await page.locator('.login-form input').nth(0).fill('00852');
  await page.locator('.login-form input').nth(1).fill('00852');
  await page.locator('.login-submit').click();
  await page.waitForSelector('.admin-panel', { timeout: 15000 });

  const tabs = await page.locator('.admin-tabs button').allTextContents();
  check('新增「用户工作台电路 / 用户课程电路」页签',
    tabs.includes('用户工作台电路') && tabs.includes('用户课程电路'), tabs.join('/'));

  /* 1. 管理员页签只显示管理员电路 */
  await page.locator('.admin-tabs button', { hasText: /^工作台电路$/ }).click();
  await page.waitForSelector('.admin-group tbody tr[data-circuit-id]', { timeout: 10000 });
  const adminTabIds = await page
    .locator('.admin-group tbody tr[data-circuit-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-circuit-id')));
  check('工作台电路页签不含普通用户电路', !adminTabIds.some((id) => workIds.includes(id)), `rows=${adminTabIds.length}`);
  check('工作台电路页签含管理员自建电路', adminTabIds.includes(adminWorkId));

  await page.locator('.admin-tabs button', { hasText: /^课程电路$/ }).click();
  await page.waitForTimeout(400);
  const adminCourseIds = await page
    .locator('.admin-group tbody tr[data-circuit-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-circuit-id')));
  check('课程电路页签不含普通用户电路', !adminCourseIds.some((id) => courseIds.includes(id)), `rows=${adminCourseIds.length}`);

  /* 2. 用户工作台电路页签 */
  await page.locator('.admin-tabs button', { hasText: /^用户工作台电路$/ }).click();
  await page.waitForSelector('[data-user-circuit-id]', { timeout: 10000 });
  const liveWorkIds = workIds.filter((id) => !trashedIds.includes(id));
  const userTabIds = await page
    .locator('[data-user-circuit-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-user-circuit-id')));
  check('用户工作台电路只列普通用户电路', userTabIds.every((id) => liveWorkIds.includes(id)), `rows=${userTabIds.length}`);
  check('用户工作台电路不含管理员电路', !userTabIds.includes(adminWorkId));
  const rowOps = await page
    .locator('[data-user-circuit-id]')
    .first()
    .locator('td.ops button')
    .evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
  check('用户电路行提供编辑 / 导出 / 标记官方 / 删除',
    rowOps.join('/') === '编辑/导出文件/标记官方/删除', rowOps.join('/'));

  /* 3. 分页（库里可能已有其他用户的电路，总数按分页条实际值计算） */
  const pager = page.locator('.admin-body:visible [data-pager]');
  check('用户电路页出现分页条', (await pager.count()) === 1);
  const totalBefore = Number(await pager.getAttribute('data-total'));
  const pagesBefore = Number(await pager.getAttribute('data-pages'));
  check('分页条显示总数与页数',
    totalBefore >= liveWorkIds.length && pagesBefore === Math.ceil(totalBefore / 10),
    `total=${totalBefore} pages=${pagesBefore}`);
  check('首页默认 10 条', (await page.locator('[data-user-circuit-id]').count()) === 10);
  await page.locator('.admin-body:visible [data-pager-next]').click();
  await page.waitForTimeout(300);
  check('下一页后显示剩余条目', (await page.locator('[data-user-circuit-id]').count()) === totalBefore - 10);
  check('页码切换到第 2 页', (await pager.getAttribute('data-page')) === '2');
  await page.locator('.admin-body:visible [data-pager-first]').click();
  await page.waitForTimeout(300);
  check('回到首页', (await pager.getAttribute('data-page')) === '1');

  /* 4. 搜索 */
  const search = page.locator('[data-user-search]');
  await search.fill(`用户工作电路${pad(5)}`);
  await page.waitForTimeout(400);
  const searched = await page
    .locator('[data-user-circuit-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-user-circuit-id')));
  check('搜索按名称过滤', searched.length === 1 && searched[0] === workIds[4], searched.join(','));
  await search.fill('不存在的电路名称');
  await page.waitForTimeout(400);
  check('搜索无结果时显示空态', (await page.locator('[data-user-circuit-id]').count()) === 0);
  await search.fill('');
  await page.waitForTimeout(400);
  check('清空搜索后恢复全部', Number(await pager.getAttribute('data-total')) === totalBefore);

  /* 5. 导出：单条（网页端直接下载） + 全部（只选一次目录） */
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.locator('[data-user-circuit-id]').first().locator('[data-op="export"]').click(),
  ]);
  check('单条导出以电路名命名', download.suggestedFilename().endsWith('.json'), download.suggestedFilename());

  await resetExportProbe();
  await page.locator('.admin-body:visible [data-op="export-all"]').click();
  await page.waitForTimeout(1200);
  let probe = await readExportProbe();
  check('导出全部只弹一次目录选择', probe.calls === 1, `calls=${probe.calls}`);
  check('导出全部写入所有电路', probe.written.length === totalBefore, `written=${probe.written.length} total=${totalBefore}`);
  check('导出文件名互不重复', new Set(probe.written.map((f) => f.name)).size === probe.written.length);
  const sampleDoc = JSON.parse(probe.written[0].content);
  check('导出内容为完整电路数据', !!sampleDoc.id && Array.isArray(sampleDoc.devices));

  /* 6. 用户课程电路页签 */
  await page.locator('.admin-tabs button', { hasText: /^用户课程电路$/ }).click();
  await page.waitForSelector('[data-user-circuit-id]', { timeout: 10000 });
  const userCourseRows = await page
    .locator('[data-user-circuit-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-user-circuit-id')));
  check('用户课程电路包含本用例的 3 条', courseIds.every((id) => userCourseRows.includes(id)), `rows=${userCourseRows.length}`);
  check('用户课程电路不含管理员电路', !userCourseRows.includes(adminWorkId));

  /* 7. 回收站：搜索 + 分页 + 导出全部 */
  await page.locator('.admin-tabs button', { hasText: /^回收站$/ }).click();
  await page.waitForSelector(`tr[data-trash-id="${trashedIds[0]}"]`, { timeout: 10000 });
  const trashRows = await page
    .locator('tr[data-trash-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-trash-id')));
  check('回收站出现被删电路', trashedIds.every((id) => trashRows.includes(id)), `rows=${trashRows.length}`);
  check('回收站出现分页条', (await page.locator('.admin-body:visible [data-pager]').count()) === 1);

  const trashSearch = page.locator('[data-trash-search]');
  await trashSearch.fill(`用户工作电路${pad(2)}`);
  await page.waitForTimeout(400);
  const trashFiltered = await page
    .locator('tr[data-trash-id]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-trash-id')));
  check('回收站搜索按名称过滤', trashFiltered.length === 1 && trashFiltered[0] === trashedIds[1], trashFiltered.join(','));

  await trashSearch.fill('');
  await page.waitForTimeout(400);
  await resetExportProbe();
  await page.locator('.admin-body:visible [data-op="export-all"]').click();
  await page.waitForTimeout(900);
  probe = await readExportProbe();
  const trashTotal = Number(await page.locator('.admin-body:visible [data-pager]').getAttribute('data-total'));
  check('回收站导出全部只弹一次目录选择', probe.calls === 1, `calls=${probe.calls}`);
  check('回收站导出全部写入当前筛选的全部电路', probe.written.length === trashTotal, `written=${probe.written.length} total=${trashTotal}`);

  check('页面运行无脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
} catch (e) {
  check('流程未异常中断', false, String(e.message || e));
} finally {
  const ids = [...workIds, ...courseIds, adminWorkId];
  for (const id of ids) {
    await api(`/circuits/${encodeURIComponent(id)}`, { method: 'DELETE', token: adminToken }).catch(() => {});
    await api(`/circuits/${encodeURIComponent(id)}/purge`, { method: 'DELETE', token: adminToken }).catch(() => {});
  }
  if (userId && adminToken) await api(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE', token: adminToken }).catch(() => {});
  await browser.close();
}

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
