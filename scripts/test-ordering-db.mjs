/**
 * 排序与官方只读 —— 数据库权限集成测试（需先启动 npm run server）
 * 验证：
 *  1. 列表按「官方在前」返回，且官方电路带 official / builtin 标记
 *  2. 普通用户重排自己的电路成功；官方电路被服务端跳过（顺序不变）
 *  3. 普通用户不能重排官方电路、不能重排他人电路
 *  4. 管理员可重排官方电路（版本 +1，触发全体用户同步）
 *  5. 跨分组（照明 / 电力拖动）重排被拒绝
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:3001';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
};

async function call(path, { token, method = 'GET', body } = {}) {
  const resp = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await resp.json().catch(() => ({}));
  return { status: resp.status, data };
}

const stamp = Date.now().toString(36);
const adminLogin = await call('/auth/login', {
  method: 'POST',
  body: { username: '00852', password: '00852', system: 'simulation' },
});
check('管理员登录成功', adminLogin.status === 200 && adminLogin.data.user?.role === 'admin');
const admin = adminLogin.data.token;

const username = `ord-${stamp}`;
const created = await call('/users', {
  token: admin,
  method: 'POST',
  body: { username, password: 'test1234', role: 'user', displayName: '排序测试用户' },
});
check('创建普通用户', created.status === 200);
const userId = created.data.user?.id;

const userLogin = await call('/auth/login', {
  method: 'POST',
  body: { username, password: 'test1234', system: 'simulation' },
});
const user = userLogin.data.token;
check('普通用户登录成功', userLogin.status === 200);

/* ------------------------------------------------ 0. 前后端分组规则一致 */
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const serverSvc = require('../server/services/circuit.service.js');
const shared = await import('../shared/ordering.js');
const samples = [
  { kind: 'course', category: 'lighting', supply: { system: '1ph' } },
  { kind: 'course', category: 'drive', supply: { system: '3ph' } },
  { kind: 'course', category: '', supply: { system: '3ph' } },
  { kind: 'course', category: '', data: JSON.stringify({ supply: { system: '3ph' } }) },
  { kind: 'workbench', category: 'home', supply: { system: '1ph' } },
  { kind: 'workbench', category: 'industrial', supply: { system: '3ph' } },
  { kind: 'workbench', category: '', data: JSON.stringify({ supply: { system: '1ph' } }) },
];
const mismatch = samples.filter(
  (s) =>
    serverSvc.normalizeCategory(s) !== shared.normalizeCategory(s) ||
    serverSvc.groupKeyOf(s) !== shared.groupKeyOf(s)
);
check('前后端分组规则一致（分类 / 分组键）', mismatch.length === 0,
  mismatch.map((s) => `${serverSvc.groupKeyOf(s)}≠${shared.groupKeyOf(s)}`).join(','));

/* ------------------------------------------------ 准备数据 */
/** 课程域 · 照明分类：官方课由管理员创建，两门用户课由普通用户创建 */
const lightDocs = [
  { id: `${username}-l1`, title: '官方照明课', kind: 'course', category: 'lighting', official: true, by: 'admin' },
  { id: `${username}-l2`, title: '我的照明课A', kind: 'course', category: 'lighting', by: 'user' },
  { id: `${username}-l3`, title: '我的照明课B', kind: 'course', category: 'lighting', by: 'user' },
];
/** 课程域 · 电力拖动分类：另一门电路（跨分组重排用） */
const driveDoc = { id: `${username}-d1`, title: '我的拖动课', kind: 'course', category: 'drive', by: 'user' };
/** 工作台域 · 照明分类：官方工作台电路 */
const workDoc = { id: `${username}-w1`, title: '官方工作台电路', kind: 'workbench', category: 'lighting', official: true, by: 'admin' };

for (const d of [...lightDocs, driveDoc, workDoc]) {
  const r = await call('/circuits', {
    token: d.by === 'admin' ? admin : user,
    method: 'POST',
    body: { id: d.id, title: d.title, kind: d.kind, category: d.category, official: !!d.official, devices: [], nets: [] },
  });
  if (r.status !== 200) check(`准备电路 ${d.id}`, false, JSON.stringify(r.data));
}
check('准备完成：3 门照明课程 + 1 门拖动课程 + 1 门官方工作台电路', true);

/* ------------------------------------------------ 1. 列表：官方在前 */
const list = await call('/circuits/all', { token: admin });
const docs = list.data.circuits || [];
const idxOfficial = docs.findIndex((c) => c.id === `${username}-l1`);
const idxMine = docs.findIndex((c) => c.id === `${username}-l2`);
check('列表中官方电路排在用户电路之前', idxOfficial >= 0 && idxMine >= 0 && idxOfficial < idxMine,
  `official=${idxOfficial} mine=${idxMine}`);
check('官方电路带 official 与 builtin 标记',
  docs.find((c) => c.id === `${username}-l1`)?.official === true &&
  docs.find((c) => c.id === `${username}-l1`)?.builtin === true);
check('用户电路不带官方标记', docs.find((c) => c.id === `${username}-l2`)?.official === false);

/* ------------------------------------------------ 2. 普通用户重排自己的电路 */
const orderBefore = docs.find((c) => c.id === `${username}-l2`)?.order;
const reorderOwn = await call('/circuits/reorder', {
  token: user,
  method: 'POST',
  body: { ids: [`${username}-l3`, `${username}-l2`] },
});
check('普通用户可重排自己的电路', reorderOwn.status === 200, `status=${reorderOwn.status}`);
const afterOwn = (reorderOwn.data.circuits || []).map((c) => c.id);
check('返回顺序与提交一致', afterOwn[0] === `${username}-l3` && afterOwn[1] === `${username}-l2`, JSON.stringify(afterOwn));

/* 官方电路被跳过：顺序与版本都不变 */
const list2 = await call('/circuits/all', { token: admin });
const officialAfter = (list2.data.circuits || []).find((c) => c.id === `${username}-l1`);
check('普通用户重排不影响官方电路（版本不变）',
  officialAfter?.order === docs.find((c) => c.id === `${username}-l1`)?.order &&
  officialAfter?.version === docs.find((c) => c.id === `${username}-l1`)?.version,
  `order=${officialAfter?.order} version=${officialAfter?.version}`);

/* ------------------------------------------------ 3. 普通用户不能重排官方 / 他人电路 */
const onlyOfficial = await call('/circuits/reorder', {
  token: user,
  method: 'POST',
  body: { ids: [`${username}-l1`] },
});
check('普通用户不能只重排官方电路（403）', onlyOfficial.status === 403, `status=${onlyOfficial.status}`);

const otherUserDoc = await call('/circuits', {
  token: admin,
  method: 'POST',
  body: { id: `${username}-other`, title: '他人电路', kind: 'course', category: 'lighting', devices: [], nets: [] },
});
check('准备他人电路', otherUserDoc.status === 200);
const reorderOther = await call('/circuits/reorder', {
  token: user,
  method: 'POST',
  body: { ids: [`${username}-other`] },
});
check('普通用户不能重排他人电路（403）', reorderOther.status === 403, `status=${reorderOther.status}`);

/* ------------------------------------------------ 4. 管理员可重排官方电路 */
const adminReorder = await call('/circuits/reorder', {
  token: admin,
  method: 'POST',
  body: { ids: [`${username}-l1`, `${username}-l2`, `${username}-l3`] },
});
check('管理员可重排官方电路', adminReorder.status === 200, `status=${adminReorder.status}`);
const list3 = await call('/circuits/all', { token: admin });
const officialNow = (list3.data.circuits || []).find((c) => c.id === `${username}-l1`);
check('官方电路重排后版本 +1（触发全体用户同步）',
  Number(officialNow?.version) > Number(docs.find((c) => c.id === `${username}-l1`)?.version),
  `version=${officialNow?.version}`);
check('官方电路重排后顺序写库', Number(officialNow?.order) === 1, `order=${officialNow?.order}`);

/* 普通用户能看到官方更新提示 */
const userList = await call('/circuits', { token: user });
check('官方重排后普通用户收到同步提示',
  userList.data.circuits?.find((c) => c.id === `${username}-l1`)?.hasUpdate === true);

/* ------------------------------------------------ 5. 跨分组重排被拒绝 */
const crossGroup = await call('/circuits/reorder', {
  token: admin,
  method: 'POST',
  body: { ids: [`${username}-l2`, `${username}-d1`] },
});
check('跨分组（照明 / 拖动）重排被拒绝（400）', crossGroup.status === 400, `status=${crossGroup.status}`);

/* ------------------------------------------------ 清理 */
for (const id of [`${username}-l1`, `${username}-l2`, `${username}-l3`, `${username}-d1`, `${username}-w1`, `${username}-other`]) {
  await call(`/circuits/${encodeURIComponent(id)}`, { token: admin, method: 'DELETE' });
}
await call(`/users/${encodeURIComponent(userId)}`, { token: admin, method: 'DELETE' });

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
