/**
 * 数据库权限边界集成测试（需先启动 npm run server）
 * 验证：单一登录入口、普通用户隔离、工作台/课程电路分域、官方电路只读与同步、管理员重置密码、配置页仅管理员可用。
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

const adminLogin = await call('/auth/login', {
  method: 'POST',
  body: { username: '00852', password: '00852', system: 'admin' },
});
check('管理员系统登录成功', adminLogin.status === 200 && adminLogin.data.user?.role === 'admin');
const admin = adminLogin.data.token;

const wrongSystem = await call('/auth/login', {
  method: 'POST',
  body: { username: '00852', password: '00852', system: 'simulation' },
});
check('管理员账号也能登录仿真系统', wrongSystem.status === 200);

const username = `test-${Date.now().toString(36)}`;
const created = await call('/users', {
  token: admin,
  method: 'POST',
  body: { username, password: 'test1234', role: 'user', displayName: '权限测试用户' },
});
check('管理员创建普通用户', created.status === 200 && created.data.user?.role === 'user');
const userId = created.data.user?.id;

const userLogin = await call('/auth/login', {
  method: 'POST',
  body: { username, password: 'test1234', system: 'simulation' },
});
check('普通用户登录仿真系统', userLogin.status === 200);
const user = userLogin.data.token;

const userAdminLogin = await call('/auth/login', {
  method: 'POST',
  body: { username, password: 'test1234', system: 'admin' },
});
check('普通用户不能登录管理员系统', userAdminLogin.status === 403, `status=${userAdminLogin.status}`);

const configAsUser = await call('/config', { token: user });
check('普通用户不能读取集中配置', configAsUser.status === 403, `status=${configAsUser.status}`);

const doc = {
  id: `${username}-work`,
  title: '测试作品',
  kind: 'workbench',
  official: false,
  devices: [],
  nets: [],
};
const own = await call('/circuits', { token: user, method: 'POST', body: doc });
check('普通用户可新增自己的电路', own.status === 200 && own.data.circuit?.ownerId === userId);
check('工作台电路返回 work 域', own.data.circuit?.kind === 'work' && own.data.circuit?.domain === 'workbench');

const courseDoc = { ...doc, id: `${username}-course`, kind: 'course', title: '测试课程电路', category: 'drive' };
const ownCourse = await call('/circuits', { token: user, method: 'POST', body: courseDoc });
check('课程电路与工作台电路独立存储', ownCourse.status === 200 && ownCourse.data.circuit?.kind === 'course' && ownCourse.data.circuit?.domain === 'course');
const domainList = await call('/circuits', { token: user });
const listedWork = domainList.data.circuits?.find((c) => c.id === doc.id);
const listedCourse = domainList.data.circuits?.find((c) => c.id === courseDoc.id);
check('用户列表按域区分工作台与课程', listedWork?.domain === 'workbench' && listedCourse?.domain === 'course');

const officialAttempt = await call('/circuits', {
  token: user,
  method: 'POST',
  body: { ...doc, id: `${username}-official`, official: true },
});
check('普通用户不能创建官方电路', officialAttempt.status === 403, `status=${officialAttempt.status}`);

const marked = await call(`/circuits/${encodeURIComponent(doc.id)}/official`, {
  token: admin,
  method: 'POST',
  body: { official: true },
});
check('管理员可标记官方电路并提升版本', marked.status === 200 && marked.data.circuit?.version === 2);

const listAfter = await call('/circuits', { token: user });
const synced = listAfter.data.circuits?.find((c) => c.id === doc.id);
check('官方更新同步给普通用户（hasUpdate）', !!synced?.hasUpdate && synced?.official === true);

const deleteOfficial = await call(`/circuits/${encodeURIComponent(doc.id)}`, { token: user, method: 'DELETE' });
check('普通用户不能删除官方电路', deleteOfficial.status === 403, `status=${deleteOfficial.status}`);

const profile = await call('/users/profile/me', {
  token: user,
  method: 'PUT',
  body: { displayName: '已改名', phone: '13800000000', college: '电气工程学院' },
});
check('普通用户可修改本人资料', profile.status === 200 && profile.data.user?.college === '电气工程学院');

const reset = await call(`/users/${encodeURIComponent(userId)}/reset-password`, {
  token: admin,
  method: 'POST',
  body: { password: 'reset8899' },
});
check('管理员可重置用户密码', reset.status === 200 && reset.data.reset === true);
const staleSession = await call('/circuits', { token: user });
check('密码重置后旧会话立即失效', staleSession.status === 401, `status=${staleSession.status}`);
const relogin = await call('/auth/login', {
  method: 'POST',
  body: { username, password: 'reset8899', system: 'simulation' },
});
check('用户可用重置后的密码登录', relogin.status === 200);
const illegalReset = await call(`/users/${encodeURIComponent(userId)}/reset-password`, {
  token: relogin.data.token,
  method: 'POST',
  body: { password: 'hack1234' },
});
check('普通用户不能重置他人密码', illegalReset.status === 403, `status=${illegalReset.status}`);

const otherUserDoc = await call('/circuits', {
  token: admin,
  method: 'POST',
  body: { ...doc, id: `${username}-other`, ownerId: 'somebody-else' },
});
check('管理员可写入任意归属电路', otherUserDoc.status === 200);

const adminDelete = await call(`/circuits/${encodeURIComponent(doc.id)}`, { token: admin, method: 'DELETE' });
check('管理员可删除官方电路', adminDelete.status === 200);
await call(`/circuits/${encodeURIComponent(`${username}-other`)}`, { token: admin, method: 'DELETE' });
await call(`/users/${encodeURIComponent(userId)}`, { token: admin, method: 'DELETE' });

const pass = results.filter((r) => r.ok).length;
console.log(`\n${pass}/${results.length} passed`);
process.exit(pass === results.length ? 0 : 1);
