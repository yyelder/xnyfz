/**
 * 电路排序与归属的共用纯逻辑
 * ------------------------------------------------------------------
 * 1. 官方 / 我的判定：数据库模式下 official=1 为官方；本地资源包模式下 builtin=true 为官方。
 * 2. 官方电路恒定排在前面；同侧内部按服务端 order 升序。
 * 3. 分组内重排：把 ids 按给定顺序重新编号（1..N），只对有权修改的电路写 order。
 *    - 管理员：可排官方电路（写库后触发全体用户同步）。
 *    - 普通用户：只能排自己的非官方电路，官方电路的顺序完全不受影响。
 */

/** 官方电路判定：数据库 official 标记或本地资源包 builtin 标记 */
export function isOfficialCircuit(circuit) {
  if (!circuit) return false;
  if (circuit.official === true) return true;
  return circuit.builtin === true;
}

/**
 * 显示排序：官方在前，其余按 order 升序；order 相同则保持传入顺序（稳定排序）。
 * 用于课程侧栏、工作台列表与管理后台表格，保证三处顺序完全一致。
 */
export function sortCircuitsForDisplay(list) {
  const arr = Array.isArray(list) ? list.slice() : [];
  return arr.sort(compareCircuitsForDisplay);
}

/** 单条比较：官方优先 → order 升序 → 更新时间倒序 */
export function compareCircuitsForDisplay(a, b) {
  const oa = isOfficialCircuit(a) ? 0 : 1;
  const ob = isOfficialCircuit(b) ? 0 : 1;
  if (oa !== ob) return oa - ob;
  const na = Number(a?.order ?? 99);
  const nb = Number(b?.order ?? 99);
  if (na !== nb) return na - nb;
  return (Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0));
}

/** 官方 / 普通两个梯队内的顺序比较（同一梯队内按 order 升序） */
export function compareWithinTier(a, b) {
  const na = Number(a?.order ?? 99);
  const nb = Number(b?.order ?? 99);
  if (na !== nb) return na - nb;
  return (Number(b?.updatedAt || 0) - Number(a?.updatedAt || 0));
}

/**
 * 把一组电路按 ids 的顺序重新编号。
 * 返回新的 { id → order } 映射；官方电路对普通用户是只读的，调用方需先过滤。
 */
export function renumberByIds(list, ids) {
  const order = new Map();
  const wanted = Array.isArray(ids) ? ids.filter(Boolean) : [];
  wanted.forEach((id, i) => order.set(id, i + 1));
  // 未出现在 ids 中的电路保持原有相对顺序，接在后面
  for (const c of Array.isArray(list) ? list : []) {
    if (!order.has(c.id)) order.set(c.id, order.size + 1);
  }
  return order;
}

/** 在有序列表中把某项上移 / 下移，返回新的 id 顺序 */
export function moveInOrder(ids, id, delta) {
  const list = Array.isArray(ids) ? ids.slice() : [];
  const i = list.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}

/* ------------------------------------------------------------------
 * 分组规则：与 server/services/circuit.service.js 的实现保持一致。
 * Electron 主进程内嵌跑后端（Node 20）不支持 require(esm)，
 * 因此服务端保留一份等价实现，这里用 parity 测试保证两者不漂移。
 * ---------------------------------------------------------------- */

/** 电路分类归一：照明 / 电力拖动（与服务端 normalizeCategory 规则完全一致） */
export function normalizeCategory(circuit) {
  const raw = circuit || {};
  const k = String(raw.category || '').toLowerCase();
  if (k === 'drive' || k === 'industrial') return 'drive';
  if (k === 'lighting' || k === 'home') return 'lighting';
  let supply = String(raw.supply?.system || '');
  if (!supply && raw.data) {
    try {
      supply = String(JSON.parse(raw.data)?.supply?.system || '');
    } catch {
      supply = '';
    }
  }
  return supply === '3ph' ? 'drive' : 'lighting';
}

/** 电路域归一：工作台 / 课程 */
export function domainOf(circuit) {
  const d = String(circuit?.domain || '');
  if (d === 'course' || d === 'workbench') return d;
  return circuit?.kind === 'course' ? 'course' : 'workbench';
}

/** 分组键：同一「域 + 分类」共享一个排序序列 */
export function groupKeyOf(circuit) {
  return `${domainOf(circuit)}::${normalizeCategory(circuit)}`;
}

/** 按分组键把电路列表分组 */
export function groupByKey(list) {
  const map = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    const key = groupKeyOf(c);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  }
  return map;
}

/** 拆成「官方梯队」与「我的梯队」两个数组，官方始终在前 */
export function splitTiers(list) {
  const arr = Array.isArray(list) ? list : [];
  return {
    official: arr.filter(isOfficialCircuit),
    mine: arr.filter((c) => !isOfficialCircuit(c)),
  };
}

/**
 * 在同一梯队内上移 / 下移，并返回「整体顺序」的 id 列表（官方梯队恒在前）。
 * 官方电路对普通用户只读，因此普通用户只能在自己的梯队内移动。
 */
export function moveWithinTier(list, id, delta) {
  const arr = Array.isArray(list) ? list : [];
  const target = arr.find((c) => c.id === id);
  if (!target) return arr.map((c) => c.id);
  const tiers = splitTiers(arr);
  const tier = isOfficialCircuit(target) ? tiers.official : tiers.mine;
  const i = tier.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= tier.length) return arr.map((c) => c.id);
  [tier[i], tier[j]] = [tier[j], tier[i]];
  return [...tiers.official, ...tiers.mine].map((c) => c.id);
}

/**
 * 显示排序：官方梯队在前，梯队内按 order 升序 → 更新时间倒序。
 * 供工作台、课程侧栏与管理后台共用，保证三处顺序完全一致。
 */
export function sortTiered(list) {
  const arr = Array.isArray(list) ? list.slice() : [];
  arr.sort((a, b) => {
    const oa = isOfficialCircuit(a) ? 0 : 1;
    const ob = isOfficialCircuit(b) ? 0 : 1;
    if (oa !== ob) return oa - ob;
    return compareWithinTier(a, b);
  });
  return arr;
}

/**
 * 课程排序比较（App.vue 与 Sidebar.vue 共用）：
 *  - 官方课程恒在前，内部按服务端 order 升序（管理后台的排序对所有用户生效）
 *  - 用户课程在后，内部先按本地顺序表 localOrder，再按服务端 order
 */
export function compareCoursesForDisplay(a, b, localOrder = []) {
  const oa = isOfficialCircuit(a) ? 0 : 1;
  const ob = isOfficialCircuit(b) ? 0 : 1;
  if (oa !== ob) return oa - ob;
  if (oa === 0) return compareWithinTier(a, b);
  const list = Array.isArray(localOrder) ? localOrder : [];
  const i = list.indexOf(a.id);
  const j = list.indexOf(b.id);
  const va = i >= 0 ? i : Number.MAX_SAFE_INTEGER;
  const vb = j >= 0 ? j : Number.MAX_SAFE_INTEGER;
  if (va !== vb) return va - vb;
  return compareWithinTier(a, b);
}

/**
 * 受保护的官方电路：带服务端 official 标记（数据库模式）。
 * 普通用户对这些电路只读——不可排序、不可删除；管理员不受限。
 * 本地资源包模式（未登录）的内置课程没有 official 标记，仍按本地习惯处理。
 */
export function isProtectedOfficial(circuit) {
  return !!circuit && circuit.official === true;
}
