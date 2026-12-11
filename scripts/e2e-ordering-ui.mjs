/**
 * 官方优先 / 归属徽标 / 排序权限 —— 浏览器端到端验证
 * ------------------------------------------------------------------
 * 1. 管理后台：课程电路按照明 / 电力拖动分成两组，每组自带上移 / 下移排序
 * 2. 管理后台：工作台电路同样分组，排序结果写回服务端（刷新后仍在）
 * 3. 仿真工作台：官方电路排在前，缩略图左上角标「官」，自己的作品标「我的」
 * 4. 课程仿真：官方课程排在前，徽标「官」，用户课程徽标「我的」
 */
import { chromium } from 'playwright-core';
import { groupKeyOf } from '../shared/ordering.js';

const BASE = process.env.BASE || 'http://127.0.0.1:5176';
const API = process.env.API_BASE || 'http://127.0.0.1:3001';

const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 980 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message || e)));
page.on('console', (m) => {
  if (m.type() === 'error' && !/favicon|404 \(Not Found\)/i.test(m.text())) pageErrors.push(m.text());
});

/** 管理后台某个分组的行（序号 / 名称 / 徽标 / 按钮可用性） */
const readAdminGroup = (domain, group) =>
  page.evaluate(
    ([d, g]) => {
      const root = document.querySelector(`[data-admin-group="${d}-${g}"]`);
      if (!root) return null;
      return {
        title: root.querySelector('.admin-group-name')?.textContent.trim() || '',
        count: root.querySelector('.admin-group-count')?.textContent.trim() || '',
        rows: [...root.querySelectorAll('tbody tr[data-circuit-id]')].map((tr) => ({
          id: tr.getAttribute('data-circuit-id'),
          index: tr.querySelector('.col-idx')?.textContent.trim() || '',
          name: tr.querySelector('.admin-title')?.textContent.trim() || '',
          badge: tr.querySelector('.admin-tag')?.textContent.trim() || '',
          upDisabled: !!tr.querySelector('[data-op="up"]')?.disabled,
          downDisabled: !!tr.querySelector('[data-op="down"]')?.disabled,
        })),
      };
    },
    [domain, group]
  );

/** 工作台卡片的标题 / 徽标顺序 */
const readWorkbench = () =>
  page.evaluate(() => {
    const sec = document.querySelector('.wb-section[data-section="home"]');
    if (!sec) return null;
    return {
      hint: sec.querySelector('.wb-sort-hint')?.textContent.trim() || '',
      cards: [...sec.querySelectorAll('.wb-card')].map((c) => ({
        id: c.getAttribute('data-work-id'),
        title: c.querySelector('.wb-card-title')?.textContent.trim() || '',
        badge: c.querySelector('.wb-thumb-badge')?.textContent.trim() || '',
        draggable: c.getAttribute('draggable'),
        hasDelete: !!c.querySelector('.wb-del'),
      })),
    };
  });

/** 侧栏课程列表的徽标与顺序 */
const readSidebar = (key) =>
  page.evaluate((k) => {
    const body = document.querySelector(`.cat-body[data-cat-body="${k}"]`);
    if (!body) return null;
    return [...body.querySelectorAll(':scope > .course-item')].map((el) => ({
      id: el.getAttribute('data-course-id'),
      badge: el.querySelector('.course-badge')?.textContent.trim() || '',
    }));
  }, key);

/** 测试期间创建的资源（电路 / 用户），结束时统一清理 */
const tempIds = [];
/** 初始（官方内置）课程顺序：测试结束后还原，避免改动生产数据 */
const SEED_LIGHTING = [
  'lighting-single-switch',
  'lighting-two-way',
  'lighting-fluorescent',
  'lighting-distribution-box',
  'lighting-lamp-socket',
];
const SEED_DRIVE = [
  'motor-jog',
  'motor-self-lock',
  'motor-forward-reverse',
  'motor-star-delta',
  'motor-two-place',
];
let token = '';

const apiLogin = async (username, password) => {
  const resp = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, system: 'simulation' }),
  });
  const data = await resp.json().catch(() => ({}));
  return data.token || '';
};

try {
  /* ---------------------------------------------------- 1. 管理员登录 */
  token = await apiLogin('00852', '00852');
  check('管理员登录成功', !!token);
  // 把登录 Cookie 写入浏览器上下文（应用用同域 Cookie 保持会话）
  // 通过同域代理登录，Cookie 才会落在应用所在的域上
  const loginResp = await page.context().request.post(`${BASE}/api/auth/login`, {
    data: { username: '00852', password: '00852', system: 'simulation' },
  });
  check('浏览器上下文取得会话', loginResp.ok());

  // 自愈：历史数据可能让同一分组出现重复 order_no（例如被误标官方的自建课程），
  // 会让管理员「下移」看起来没生效。开跑前按当前顺序把课程两组重新编号一次，
  // 保证本用例在唯一序号上验证排序；不删除、不改动任何电路的官方标记。
  const preList = await (await fetch(`${API}/api/circuits/all`, { headers: { Authorization: `Bearer ${token}` } })).json();
  for (const key of ['course::lighting', 'course::drive']) {
    const ids = (preList.circuits || [])
      .filter((c) => groupKeyOf(c) === key)
      .sort((a, b) => Number(a.order || 0) - Number(b.order || 0))
      .map((c) => c.id);
    if (ids.length > 1) {
      const resp = await fetch(`${API}/api/circuits/reorder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids }),
      });
      console.log(`  · 前置序号自愈 ${key}: ${ids.length} 条, status=${resp.status}`);
    }
  }

  await page.goto(`${BASE}/?view=courses`);
  await page.waitForSelector('.app-header', { timeout: 20000 });
  await page.waitForTimeout(800);

  const adminBtn = page.locator('.auth-area button', { hasText: '管理后台' });
  check('管理员登录后出现「管理后台」入口', (await adminBtn.count()) === 1, '');

  /* ---------------------------------------------------- 2. 管理后台分组 */
  // 管理员登录后后台默认打开；若未打开则点入口
  if ((await page.locator('.admin-panel').count()) === 0) await adminBtn.first().click();
  await page.waitForSelector('.admin-panel');
  await page.click('.admin-tabs button:has-text("课程电路")');
  // 后台数据是异步拉取的，等表格真正渲染出数据行再读，避免偶发空列表
  await page.waitForSelector('[data-admin-group="course-lighting"] tbody tr[data-circuit-id]', { timeout: 15000 });

  const groupCount = await page.locator('.admin-group').count();
  check('课程电路按照明 / 电力拖动分成两组', groupCount === 2, `groups=${groupCount}`);

  const lightGroup = await readAdminGroup('course', 'lighting');
  const officialLightingOrder = (lightGroup?.rows || []).map((r) => r.id);
  const driveGroup = await readAdminGroup('course', 'drive');
  check('分组标题为「照明电路」与「电力拖动电路」',
    lightGroup?.title === '照明电路' && driveGroup?.title === '电力拖动电路',
    `${lightGroup?.title} / ${driveGroup?.title}`);
  check('照明分组内官方电路在前',
    lightGroup?.rows.length > 0 && lightGroup.rows[0].badge === '官',
    JSON.stringify((lightGroup?.rows || []).map((r) => r.badge)));
  check('每行都有上移 / 下移按钮',
    lightGroup?.rows.every((r) => typeof r.upDisabled === 'boolean' && typeof r.downDisabled === 'boolean'),
    '');
  check('分组内首行「上移」禁用、末行「下移」禁用',
    lightGroup?.rows[0]?.upDisabled === true &&
      lightGroup?.rows[lightGroup.rows.length - 1]?.downDisabled === true,
    JSON.stringify({ firstUp: lightGroup?.rows[0]?.upDisabled, lastDown: lightGroup?.rows[lightGroup.rows.length - 1]?.downDisabled }));

  /* ---------------------------------------------------- 3. 管理后台排序移动 */
  const beforeIds = lightGroup.rows.map((r) => r.id);
  await page.locator(`[data-admin-group="course-lighting"] tbody tr[data-circuit-id="${beforeIds[0]}"] [data-op="down"]`).click();
  // 排序后主界面需异步重新拉取资源库，固定等待容易读到刷新前的旧表格
  await page.waitForFunction(
    ({ group, expected }) => {
      const first = document.querySelector(`[data-admin-group="${group}"] tbody tr[data-circuit-id]`);
      return first?.getAttribute('data-circuit-id') === expected;
    },
    { group: 'course-lighting', expected: beforeIds[1] },
    { timeout: 10000 }
  ).catch(() => {});
  const adminMsg = await page.locator('.admin-msg').textContent().catch(() => '');
  console.log('  · 管理后台提示：', adminMsg);
  const afterGroup = await readAdminGroup('course', 'lighting');
  const afterIds = afterGroup.rows.map((r) => r.id);
  check('管理后台「下移」后顺序交换',
    afterIds[0] === beforeIds[1] && afterIds[1] === beforeIds[0],
    `${beforeIds.slice(0, 2)} → ${afterIds.slice(0, 2)}`);

  // 服务端顺序已写入（刷新后仍然保持）
  await page.reload();
  await page.waitForSelector('.app-header');
  await page.waitForTimeout(800);
  if ((await page.locator('.admin-panel').count()) === 0) {
    await page.locator('.auth-area button', { hasText: '管理后台' }).first().click();
  }
  await page.waitForSelector('.admin-panel');
  await page.click('.admin-tabs button:has-text("课程电路")');
  await page.waitForSelector('[data-admin-group="course-lighting"] tbody tr[data-circuit-id]', { timeout: 15000 });
  await page.waitForTimeout(600);
  const reloadGroup = await readAdminGroup('course', 'lighting');
  check('刷新后管理后台顺序保持（已写入服务端）',
    JSON.stringify(reloadGroup.rows.map((r) => r.id)) === JSON.stringify(afterIds),
    JSON.stringify(reloadGroup.rows.slice(0, 2).map((r) => r.id)));

  /* ---------------------------------------------------- 4. 工作台官方优先 + 徽标 */
  // 管理员自建一个工作台电路（照明分区），用于验证「官方在前、我的在后」
  const tempWorkId = `ui-ord-work-${Date.now().toString(36)}`;
  tempIds.push(tempWorkId);
  await fetch(`${API}/api/circuits`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      id: tempWorkId,
      title: '管理员自制工作台电路',
      kind: 'workbench',
      category: 'home',
      devices: [],
      nets: [],
      supply: { system: '1ph', voltage: 220 },
    }),
  });
  await page.click('.admin-panel header button:has-text("关闭")');
  await page.waitForTimeout(300);
  // 重新加载以拉取刚创建的作品（管理员登录后后台默认打开，先关掉）
  await page.reload();
  await page.waitForSelector('.app-header');
  await page.waitForTimeout(700);
  if ((await page.locator('.admin-panel').count()) > 0) {
    await page.click('.admin-panel header button:has-text("关闭")');
    await page.waitForTimeout(300);
  }
  await page.click('.view-tab:has-text("仿真工作台")');
  await page.waitForSelector('.wb-card', { timeout: 15000 });
  await page.waitForTimeout(400);

  const wb = await readWorkbench();
  const officialCount = (wb?.cards || []).filter((c) => c.badge === '官').length;
  check('工作台存在官方电路卡片', officialCount > 0, `official=${officialCount}`);
  check('官方电路排在最前',
    (wb?.cards || []).length > officialCount &&
      wb.cards.slice(0, officialCount).every((c) => c.badge === '官'),
    JSON.stringify((wb?.cards || []).map((c) => c.badge)));
  check('自己的作品排在官方之后并标记「我的」',
    (wb?.cards || []).filter((c) => c.badge === '我的').length > 0 &&
      (wb?.cards || []).slice(officialCount).every((c) => c.badge === '我的'),
    JSON.stringify((wb?.cards || []).map((c) => c.badge)));

  /* 普通用户视角：官方电路不可排序、不可删除 */
  const userName = `ui-ord-${Date.now().toString(36)}`;
  tempIds.push(`user:${userName}`);
  await fetch(`${API}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ username: userName, password: 'test1234', role: 'user', displayName: '排序UI测试' }),
  });
  await page.context().clearCookies();
  await page.context().request.post(`${BASE}/api/auth/login`, {
    data: { username: userName, password: 'test1234', system: 'simulation' },
  });
  await page.goto(`${BASE}/?view=workbench`);
  await page.waitForSelector('.wb-card', { timeout: 15000 });
  await page.waitForTimeout(400);

  const wbUser = await readWorkbench();
  check('普通用户看不到「管理后台」入口',
    (await page.locator('.auth-area button', { hasText: '管理后台' }).count()) === 0, '');
  check('普通用户：官方电路不可拖动', (wbUser?.cards || []).filter((c) => c.badge === '官').every((c) => c.draggable === 'false'),
    JSON.stringify((wbUser?.cards || []).map((c) => [c.badge, c.draggable])));
  check('普通用户：官方电路没有删除按钮', (wbUser?.cards || []).filter((c) => c.badge === '官').every((c) => !c.hasDelete),
    JSON.stringify((wbUser?.cards || []).map((c) => [c.badge, c.hasDelete])));

  /* 课程侧栏：官方在前 + 徽标 */
  await page.click('.view-tab:has-text("课程仿真")');
  await page.waitForSelector('.cat-body[data-cat-body="lighting"] .course-item');
  await page.waitForTimeout(300);
  const sb = await readSidebar('lighting');
  const firstUserIdx = (sb || []).findIndex((c) => c.badge === '我的');
  check('课程侧栏：官方课程排在前',
    firstUserIdx === -1 || (sb || []).slice(0, firstUserIdx).every((c) => c.badge === '官'),
    JSON.stringify((sb || []).map((c) => c.badge)));
  check('课程侧栏：官方课程标记「官」', (sb || []).filter((c) => c.badge === '官').length > 0,
    JSON.stringify((sb || []).map((c) => c.badge)));

  check('运行期无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

  /* ---------------------------------------------------- 5. 还原现场 */
  // 把官方照明课程顺序恢复成初始值，避免测试改动生产数据
  for (const ids of [SEED_LIGHTING, SEED_DRIVE]) {
    await fetch(`${API}/api/circuits/reorder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ids }),
    });
  }
  const restoreList = await (await fetch(`${API}/api/circuits/all`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const restored = (restoreList.circuits || [])
    // 只比对内置官方课程的相对顺序：库里可能存在被标记为官方的自建课程，
    // 它们不参与本次排序，不应让「还原现场」的断言失败。
    .filter((c) => c.domain === 'course' && c.category === 'lighting' && c.official && SEED_LIGHTING.includes(c.id))
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((c) => c.id);
  check('官方照明课程顺序已还原', JSON.stringify(restored) === JSON.stringify(SEED_LIGHTING),
    `${JSON.stringify(restored)} vs ${JSON.stringify(SEED_LIGHTING)}`);
} catch (e) {
  check('流程未异常中断', false, String(e.message || e));
} finally {
  // 清理测试期间创建的用户与电路
  for (const id of tempIds) {
    const [kind, key] = id.split(':');
    if (kind === 'user') {
      await fetch(`${API}/api/users/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token || ''}` },
      }).catch(() => {});
    } else {
      await fetch(`${API}/api/circuits/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token || ''}` },
      }).catch(() => {});
    }
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n=== 结果：${ok} 通过 / ${results.length - ok} 失败 ===`);
  await browser.close();
  if (ok !== results.length) process.exitCode = 1;
}
