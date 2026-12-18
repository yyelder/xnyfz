/**
 * 鉴权客户端：令牌只保存在内存（桌面端由主进程临时托管），不写 localStorage。
 * 网页端同域通过 Vite 代理访问 /api；桌面端通过主进程提供的绝对地址访问。
 */
import { ref, computed } from 'vue';

const bridge = typeof window !== 'undefined' ? window.scjApi : null;
const runningElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent || '');

/**
 * 统一规范 API 基址，保证一定以 /api 结尾。
 * 网页端用 '/api'；Electron 主进程传来的可能是裸地址（http://127.0.0.1:3001），
 * 也可能是带 /api 或带尾斜杠的地址。若不规范，桌面端会请求到 /auth/login 并返回 404“接口不存在”。
 */
function normalizeApiBase(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '/api';
  return /(^|\/)api$/i.test(raw) ? raw : `${raw}/api`;
}

/**
 * Electron 的 contextBridge/IPC 只能传结构化可克隆的普通对象。
 * Vue 的 ref/reactive 值是 Proxy，直接传给桥会抛 "An object could not be cloned."。
 */
function toPlain(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

let token = '';
let apiBase = normalizeApiBase(runningElectron ? 'http://127.0.0.1:3001' : '/api');
export const user = ref(null);
export const authReady = ref(false);

export function currentToken() {
  return token;
}
export function apiUrl() {
  return apiBase;
}
export function isLoggedIn() {
  return !!user.value;
}
/** 响应式角色判定：模板里 v-if="isAdmin" 与脚本里 isAdmin.value 都可用 */
export const isAdmin = computed(() => user.value?.role === 'admin');

function setSession(payload) {
  token = payload?.token || '';
  user.value = payload?.user || null;
  // 桌面端把会话临时托管在主进程，渲染进程刷新后仍可恢复
  if (bridge?.saveSession) {
    // contextBridge 参数校验是同步抛错，try/catch 之外还需 Promise 兜底；
    // 托管失败只影响刷新后恢复会话，不能阻断本次登录。
    try {
      Promise.resolve(bridge.saveSession({ token, user: toPlain(user.value) })).catch(() => {});
    } catch {
      /* 忽略桥不可用 */
    }
  }
}

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${apiBase}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });
  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error('服务返回格式异常，请检查后端服务是否已启动');
  }
  if (!resp.ok || data?.ok === false) {
    throw new Error(data?.error?.message || `请求失败（${resp.status}）`);
  }
  return data;
}

/** 应用启动时恢复会话：桌面端读主进程托管的 CLI/登录态，网页端读 httpOnly Cookie */
export async function initAuth() {
  try {
    if (bridge?.getSession) {
      const session = await bridge.getSession();
      if (session?.apiBase) apiBase = normalizeApiBase(session.apiBase);
      if (session?.token) {
        token = session.token;
        const me = await request('/auth/session');
        setSession({ token, user: me.user });
      }
    } else {
      const me = await request('/auth/session');
      setSession({ token: '', user: me.user });
    }
  } catch {
    token = '';
    user.value = null;
  } finally {
    authReady.value = true;
  }
}

/** 单一登录入口：角色由服务端判定，管理员登录后自动获得管理后台入口 */
export async function login(username, password) {
  const data = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, system: 'simulation' }),
  });
  setSession(data);
  return data.user;
}

export async function logout() {
  try {
    await request('/auth/logout', { method: 'POST' });
  } catch {
    /* 忽略登出网络错误 */
  }
  setSession(null);
}

export async function fetchMe() {
  const data = await request('/auth/me');
  setSession({ token, user: data.user });
  return data;
}

export async function updateProfile(payload) {
  const data = await request('/users/profile/me', { method: 'PUT', body: JSON.stringify(payload) });
  // 同步主进程托管的会话资料，避免刷新后头像/手机号/学院回退到旧值
  setSession({ token, user: data.user });
  return data.user;
}

export async function changePassword(oldPassword, newPassword) {
  const data = await request('/auth/password', {
    method: 'POST',
    body: JSON.stringify({ oldPassword, newPassword }),
  });
  setSession(null);
  return data;
}

export const api = {
  request,
  listUsers: () => request('/users').then((d) => d.users),
  createUser: (payload) => request('/users', { method: 'POST', body: JSON.stringify(payload) }).then((d) => d.user),
  updateUser: (id, payload) => request(`/users/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }).then((d) => d.user),
  resetUserPassword: (id, password) => request(`/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) }),
  deleteUser: (id) => request(`/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listAdmins: () => request('/users/admins').then((d) => d.users),
  listCircuits: () => request('/circuits').then((d) => d.circuits),
  listOfficial: () => request('/circuits/official').then((d) => d.circuits),
  listAllCircuits: () => request('/circuits/all').then((d) => d.circuits),
  /** 回收站：已删除的电路（仅管理员） */
  listTrashCircuits: () => request('/circuits/trash').then((d) => d.circuits),
  restoreCircuit: (id) => request(`/circuits/${encodeURIComponent(id)}/restore`, { method: 'POST' }).then((d) => d.circuit),
  purgeCircuit: (id) => request(`/circuits/${encodeURIComponent(id)}/purge`, { method: 'DELETE' }),
  saveCircuit: (doc) => request('/circuits', { method: 'POST', body: JSON.stringify(doc) }).then((d) => d.circuit),
  deleteCircuit: (id) => request(`/circuits/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setOfficial: (id, official) => request(`/circuits/${encodeURIComponent(id)}/official`, { method: 'POST', body: JSON.stringify({ official }) }).then((d) => d.circuit),
  ackSync: (ids) => request('/circuits/sync/ack', { method: 'POST', body: JSON.stringify({ ids }) }),
  /** 分组内重排：普通用户只能排自己的非官方电路，官方电路由服务端跳过 */
  reorderCircuits: (ids) => request('/circuits/reorder', { method: 'POST', body: JSON.stringify({ ids }) }).then((d) => d.circuits),
  getConfig: () => request('/config').then((d) => d.config),
  updateConfig: (patch) => request('/config', { method: 'PUT', body: JSON.stringify(patch) }).then((d) => d.config),
};
