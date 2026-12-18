<script setup>
import { onMounted, ref, computed, reactive, onUnmounted, watch } from 'vue';
import { loadBundle, saveCircuit, deleteCircuit, isDesktop } from './api.js';
import { useSimulator } from './composables/useSimulator.js';
import CanvasView from './components/CanvasView.vue';
import Sidebar from './components/Sidebar.vue';
import InfoPanel from './components/InfoPanel.vue';
import StatePanel from './components/StatePanel.vue';
import EventLog from './components/EventLog.vue';
import BuildPanel from './components/BuildPanel.vue';
import WorkbenchView from './components/WorkbenchView.vue';
import SchematicEditor from './components/SchematicEditor.vue';
import { translateBusNet, removeWireSegments, makeWireTerminal, attachWireTerminal } from '../../shared/render/layout.js';
import { sortWorksByOrder, reorderWorksInCategory, makeWorkCopy } from '../../shared/workbench.js';
import {
  isOfficialCircuit, isProtectedOfficial, compareCircuitsForDisplay, compareCoursesForDisplay,
} from '../../shared/ordering.js';
import { initAuth, user, isAdmin, isLoggedIn, logout, api } from './auth.js';
import LoginView from './components/LoginView.vue';
import AdminView from './components/AdminView.vue';
import ProfileView from './components/ProfileView.vue';

const bundle = ref({ deviceTypes: [], circuits: [], meta: {} });
const sim = useSimulator();
const currentId = ref(null);
const buildMode = ref(false);
const draft = ref(null);
const armedType = ref(null);
const tool = ref('select'); // select | wire
const selected = ref(null);
const selectedNet = ref(null);
const rightTab = ref('info');
const saveName = ref('');
/* 课程目录操作：大类名称 + 顶部删除二次确认状态 */
const CATEGORY_NAMES = { lighting: '常用照明电路', drive: '电力拖动控制' };
const pendingCatalogDelete = ref(null);
const canvasRef = ref(null);
const deviceCount = computed(() => sim.circuit.value?.devices.length || 0);

/* 登录态与后台入口：默认必须登录；管理员自动进入后台，普通用户无后台入口。
   开发模式（npm run dev:web）默认免登录，便于自动化回归；?login=1 可强制显示登录页。 */
const showLogin = ref(!import.meta.env.DEV || new URLSearchParams(window.location.search).get('login') === '1');
const showAdmin = ref(false);
const showProfile = ref(false);
const authMessage = ref('');

/* ------------------------------------------------------------ 课程目录覆盖层 */
/**
 * 内置课程来自只读资源包，不能直接改写文件；「我的电路加入课程 / 删除 / 排序」
 * 统一记录在本地覆盖表里（跨网页版与桌面端一致，均为渲染进程 localStorage）：
 *   hidden   —— 从课程目录删除（隐藏）的课程 id（本地内置课程用隐藏，用户课程真删）
 *   order    —— 用户课程的显示顺序（按大类分组：先「课程电路」梯队、后「我的电路」梯队）
 *   promoted —— 从「我的电路」加入课程列表的用户课程 id
 * 官方课程不进 order：它们的顺序由服务端 order_no 决定（管理后台排序对所有用户生效）。
 */
const CATALOG_KEY = 'scj.course-catalog.v1';
const catalog = reactive({ hidden: [], order: [], promoted: [] });
(function loadCatalog() {
  try {
    const raw = JSON.parse(localStorage.getItem(CATALOG_KEY) || '{}');
    catalog.hidden = Array.isArray(raw.hidden) ? raw.hidden : [];
    catalog.order = Array.isArray(raw.order) ? raw.order : [];
    catalog.promoted = Array.isArray(raw.promoted) ? raw.promoted : [];
  } catch (_) {
    /* 数据损坏时回到默认目录 */
  }
})();
function saveCatalog() {
  try {
    localStorage.setItem(
      CATALOG_KEY,
      JSON.stringify({ hidden: catalog.hidden, order: catalog.order, promoted: catalog.promoted })
    );
  } catch (_) {
    /* 隐私模式等场景忽略 */
  }
}

/**
 * 课程梯队：
 *  - official 官方课程（数据库模式由服务端维护，顺序对所有用户生效）
 *  - course   已加入课程列表的用户课程
 *  - mine     仍留在「我的电路」的用户课程
 */
function courseTierOf(c) {
  if (isOfficialCircuit(c)) return 'official';
  return catalog.promoted.includes(c.id) ? 'course' : 'mine';
}

/** 课程排序：官方在前按服务端 order，用户在后按本地顺序表（Sidebar 同一套规则） */
function courseCompare(a, b) {
  return compareCoursesForDisplay(a, b, catalog.order);
}

/** 课程目录中当前可见的课程（官方 + 已加入的用户课程，已排除删除项） */
function visibleCourses() {
  return bundle.value.circuits
    .filter(
      (c) =>
        c.kind !== 'work' &&
        !catalog.hidden.includes(c.id) &&
        (isOfficialCircuit(c) || catalog.promoted.includes(c.id))
    )
    .sort(courseCompare);
}

/**
 * 某大类某梯队内的课程 id 列表（保持当前顺序）：
 *  - 官方梯队按服务端 order（管理后台排序即刻生效）
 *  - 用户梯队按本地顺序表，再按服务端 order
 */
function tierIds(key, tier) {
  const list = bundle.value.circuits.filter(
    (c) => c.kind !== 'work' && publishedCategoryOf(c) === key && courseTierOf(c) === tier
  );
  return list
    .slice()
    .sort((a, b) =>
      tier === 'official'
        ? compareCircuitsForDisplay(a, b)
        : compareCoursesForDisplay(a, b, catalog.order)
    )
    .map((c) => c.id);
}

/** 重建本地顺序表：按大类分组，每类先「课程电路」梯队后「我的电路」梯队 */
function rebuildOrder() {
  const out = [];
  for (const key of ['lighting', 'drive']) {
    out.push(...tierIds(key, 'course'));
    out.push(...tierIds(key, 'mine'));
  }
  catalog.order = out;
}

/** 覆盖某梯队的新顺序（其余梯队保持原有相对位置） */
function setTierIds(key, tier, ids) {
  const out = [];
  for (const k of ['lighting', 'drive']) {
    for (const t of ['course', 'mine']) {
      if (k === key && t === tier) out.push(...ids);
      else out.push(...tierIds(k, t));
    }
  }
  catalog.order = out;
}

/** 官方电路是否只读：数据库模式的官方电路仅管理员可排序 / 删除 */
function isLockedOfficial(c) {
  return isProtectedOfficial(c) && !isAdmin.value;
}

/* ------------------------------------------------------------ 视图与工作台 */
const view = ref('courses'); // courses | workbench
const courseCircuits = computed(() => bundle.value.circuits.filter((c) => c.kind !== 'work'));

/* 「我的作品」排序覆盖表：家庭 / 工业分区内拖动后的顺序，写入 localStorage 持久化 */
const WORK_ORDER_KEY = 'scj.work-order.v1';
const workOrder = ref([]);
(function loadWorkOrder() {
  try {
    const raw = JSON.parse(localStorage.getItem(WORK_ORDER_KEY) || '[]');
    workOrder.value = Array.isArray(raw) ? raw : [];
  } catch (_) {
    workOrder.value = [];
  }
})();
function saveWorkOrder() {
  try {
    localStorage.setItem(WORK_ORDER_KEY, JSON.stringify(workOrder.value));
  } catch (_) {
    /* 隐私模式等场景忽略 */
  }
}
/**
 * 工作台作品列表：官方电路恒在前（顺序由服务端 order_no 决定），
 * 我的作品在后（按本地顺序表拖动排序的结果）。
 */
const works = computed(() => {
  const list = bundle.value.circuits.filter((c) => c.kind === 'work');
  const official = list.filter((c) => isOfficialCircuit(c));
  const mine = sortWorksByOrder(
    list.filter((c) => !isOfficialCircuit(c)),
    workOrder.value
  );
  return [...official, ...mine];
});

async function onWorkCreate(doc) {
  const saved = await saveCircuit(doc);
  bundle.value.circuits.push(saved);
}
function onWorkSaved(saved) {
  const idx = bundle.value.circuits.findIndex((c) => c.id === saved.id);
  if (idx >= 0) bundle.value.circuits.splice(idx, 1, saved);
  else bundle.value.circuits.push(saved);
}
async function onWorkDelete(id) {
  await deleteCircuit(id);
  bundle.value.circuits = bundle.value.circuits.filter((c) => c.id !== id);
  workOrder.value = workOrder.value.filter((x) => x !== id);
  saveWorkOrder();
}

/** 复制作品：必须改名，深拷贝后作为新作品存入资源库 */
async function onWorkDuplicate({ sourceId, title }) {
  const source = bundle.value.circuits.find((c) => c.id === sourceId);
  if (!source) return;
  const saved = await saveCircuit(makeWorkCopy(source, title));
  bundle.value.circuits.push(saved);
}

/** 导入作品：文件已在本地区分归类，直接存入资源库 */
async function onWorkImport(circuit) {
  const saved = await saveCircuit(circuit);
  bundle.value.circuits.push(saved);
}

/**
 * 作品分区内拖动排序：
 *  - 本地顺序表（localStorage）立即生效，保证刷新后保持
 *  - 登录状态下同时写回服务端，便于多端一致（官方电路由服务端自动跳过）
 */
function onWorkReorder({ category, ids }) {
  const allWorks = bundle.value.circuits.filter((c) => c.kind === 'work');
  const mineIds = (ids || []).filter((id) => {
    const c = allWorks.find((w) => w.id === id);
    return c && !isOfficialCircuit(c);
  });
  workOrder.value = reorderWorksInCategory(allWorks, workOrder.value, category, mineIds);
  saveWorkOrder();
  if (isLoggedIn() && Array.isArray(ids) && ids.length) {
    api.reorderCircuits(ids).catch((e) => {
      authMessage.value = `顺序保存失败：${e?.message || e}`;
      window.setTimeout(() => (authMessage.value = ''), 5000);
    });
  }
}

/** 作品类型 → 课程仿真里「我的电路」所属的大类：工业=电力拖动控制，家庭=常用照明电路 */
function publishedCategoryOf(work) {
  const k = work.category;
  if (k === 'drive' || k === 'industrial') return 'drive';
  if (k === 'lighting' || k === 'home') return 'lighting';
  return work.supply?.system === '3ph' ? 'drive' : 'lighting';
}

/** 刚发布的课程 id：侧栏据此自动展开它所在大类与「我的电路」子分组 */
const revealId = ref(null);

/**
 * 工作台作品 → 加入课程仿真：
 * 以 sourceWorkId 关联，重复「加入」会更新同一门课程（不会越加越多）；
 * 课程只进入与作品类型对应的那个大类的「我的电路」；
 * 演示端显示的 原理说明/操作步骤/考核要点 来自作品里的「课程演示信息」。
 */
async function onWorkPublish(workDoc) {
  const src = JSON.parse(JSON.stringify(workDoc));
  const existing = bundle.value.circuits.find((c) => c.kind !== 'work' && c.sourceWorkId === src.id);
  // 作品还是默认名（未命名）时，用演示摘要或日期给课程起名，避免课程目录里一排「未命名」
  const defaultTitle = !src.title || /^未命名(工业|家庭)电路$/.test(String(src.title).trim());
  const category = publishedCategoryOf(src);
  const course = {
    ...src,
    id: existing ? existing.id : `course-${Date.now()}`,
    kind: 'course',
    builtin: false,
    title: defaultTitle
      ? String(src.summary || '').trim() || `${category === 'drive' ? '工业' : '家庭'}电路 ${new Date().toLocaleDateString('zh-CN')}`
      : src.title,
    // 强制写入目标大类：无论作品原本是 industrial/home 还是旧数据，发布后只归到对应的「我的电路」
    category,
    order: existing?.order ?? 90,
    difficulty: existing?.difficulty ?? 2,
    duration: existing?.duration ?? 15,
    sourceWorkId: src.id,
    updatedAt: Date.now(),
  };
  const saved = await saveCircuit(course);
  const idx = bundle.value.circuits.findIndex((c) => c.id === saved.id);
  if (idx >= 0) bundle.value.circuits.splice(idx, 1, saved);
  else bundle.value.circuits.push(saved);
  view.value = 'courses';
  openCourse(saved.id);
  // 触发侧栏展开（同一门课程重复发布时也要重新展开：先清空再置值）
  revealId.value = null;
  await Promise.resolve();
  revealId.value = saved.id;
}

/**
 * 删除课程目录中的一项：
 *  - 官方课程（服务端官方标记）：普通用户一律禁止删除；管理员删除时同步软删除服务端记录，
 *    使管理后台「课程电路」不再显示，并进入管理后台「回收站」（可导出文件 / 恢复）
 *  - 未登录（纯本地模式）：官方课程只做本地隐藏（不改只读资源包，可清缓存恢复）
 *  - 用户课程（我的电路 / 已加入课程）：从资源库真正删除
 */
async function onCourseDelete(id) {
  const c = bundle.value.circuits.find((x) => x.id === id);
  if (!c) return;
  if (isLockedOfficial(c)) {
    authMessage.value = '官方课程不可删除，如需调整请联系管理员';
    window.setTimeout(() => (authMessage.value = ''), 4000);
    return;
  }
  if (isOfficialCircuit(c)) {
    if (isLoggedIn()) {
      // 登录态（含管理员）：走服务端软删除 → 管理后台课程电路不再显示，进回收站
      try {
        await deleteCircuit(id);
      } catch (e) {
        authMessage.value = `删除失败：${e?.message || e}`;
        window.setTimeout(() => (authMessage.value = ''), 4000);
        return;
      }
      bundle.value.circuits = bundle.value.circuits.filter((x) => x.id !== id);
      catalog.hidden = catalog.hidden.filter((x) => x !== id);
    } else if (!catalog.hidden.includes(id)) {
      catalog.hidden.push(id);
    }
  } else {
    await deleteCircuit(id);
    bundle.value.circuits = bundle.value.circuits.filter((x) => x.id !== id);
    catalog.promoted = catalog.promoted.filter((x) => x !== id);
  }
  catalog.order = catalog.order.filter((x) => x !== id);
  rebuildOrder();
  saveCatalog();
  if (revealId.value === id) revealId.value = null;
  if (editingCourseId.value === id) editingCourseId.value = null;
  // 正在演示被删课程时，切到目录中第一门可见课程，避免画布停留在已删除电路
  if (currentId.value === id) {
    const first = visibleCourses()[0];
    if (first) openCourse(first.id);
    else {
      currentId.value = null;
      rightTab.value = 'info';
    }
  }
}

/** 「我的电路」→ 加入课程列表：写入 promoted，并排到该大类课程列表末尾 */
function onCoursePromote(id) {
  const c = bundle.value.circuits.find((x) => x.id === id);
  if (!c || isOfficialCircuit(c)) return;
  const key = publishedCategoryOf(c);
  if (!catalog.promoted.includes(id)) catalog.promoted.push(id);
  // 加入后位于「课程电路」梯队末尾（官方课程之后、其它用户课程之后）
  const courseTier = tierIds(key, 'course').filter((x) => x !== id);
  courseTier.push(id);
  setTierIds(key, 'course', courseTier);
  saveCatalog();
  // 展开目标大类，让刚加入的课程立刻可见
  revealId.value = null;
  Promise.resolve().then(() => {
    revealId.value = id;
  });
}

/** 课程顺序写回服务端（登录后生效，便于多端一致） */
async function persistServerOrder(ids) {
  if (!isLoggedIn() || !Array.isArray(ids) || !ids.length) return;
  try {
    await api.reorderCircuits(ids);
  } catch (e) {
    authMessage.value = `顺序保存失败：${e?.message || e}`;
    window.setTimeout(() => (authMessage.value = ''), 4000);
  }
}

/**
 * 课程列表上移 / 下移（delta = -1 / +1）：
 *  - 官方课程：普通用户禁止排序；管理员可排，顺序写入服务端对所有用户生效
 *  - 用户课程：只在自己的梯队内（课程电路 / 我的电路）移动，本地顺序表 + 服务端双写
 */
function onCourseMove(id, delta) {
  const c = bundle.value.circuits.find((x) => x.id === id);
  if (!c) return;
  if (isLockedOfficial(c)) {
    authMessage.value = '官方课程不可排序，如需调整请联系管理员';
    window.setTimeout(() => (authMessage.value = ''), 4000);
    return;
  }
  const key = publishedCategoryOf(c);
  const tier = courseTierOf(c);

  if (tier === 'official') {
    if (!isAdmin.value) return;
    const ids = tierIds(key, 'official');
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    persistServerOrder(ids);
    return;
  }

  const ids = tierIds(key, tier);
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  setTierIds(key, tier, ids);
  saveCatalog();
  persistServerOrder([...tierIds(key, 'course'), ...tierIds(key, 'mine')]);
}

/** 课程端编辑「原理说明/操作步骤/考核要点」（仅用户自建/发布的课程可编辑） */
async function onCourseInfoSave(data) {
  const c = bundle.value.circuits.find((x) => x.id === currentId.value);
  if (!c) return;
  Object.assign(c, data);
  const simc = sim.circuit.value;
  if (simc && simc.id === c.id) Object.assign(simc, data);
  // 必须 await：网页端 localStorage 同步落盘，桌面端走异步 IPC；
  // 不 await 时用户保存后立即关窗，桌面端可能丢失本次编辑。
  await saveCircuit(JSON.parse(JSON.stringify(c)));
}

async function bootstrap() {  try {
    bundle.value = await loadBundle();
    const first = bundle.value.circuits
      .filter((c) => c.kind !== 'work' && isOfficialCircuit(c) && !catalog.hidden.includes(c.id))
      .sort(courseCompare)[0];
    if (first) openCourse(first.id);
    const q = new URLSearchParams(window.location.search);
    const direct = q.get('course');
    if (direct && bundle.value.circuits.some((c) => c.id === direct)) openCourse(direct);
    if (q.get('view') === 'workbench') view.value = 'workbench';
    if (q.get('autostart')) setTimeout(() => sim.demoSequence(), 1200);
    if (q.get('build')) setTimeout(() => openBuild(), 300);
    if (bundle.value.meta?.updatedOfficial) {
      authMessage.value = `已同步 ${bundle.value.meta.updatedOfficial} 门官方电路更新`;
      window.setTimeout(() => (authMessage.value = ''), 5000);
    }
  } catch (e) {
    authMessage.value = `数据加载失败：${e.message || e}`;
  }
}

onMounted(async () => {
  await initAuth();
  if (isLoggedIn()) {
    showLogin.value = false;
    if (isAdmin.value) showAdmin.value = true;
  }
  await bootstrap();
});

/** 管理后台改动电路（删除 / 恢复 / 排序）后刷新资源库，保持前台目录与后台一致 */
async function reloadBundle() {
  try {
    const prevId = currentId.value;
    bundle.value = await loadBundle();
    if (buildMode.value) return;
    const stillThere = prevId && bundle.value.circuits.some((c) => c.id === prevId);
    if (stillThere) {
      const c = bundle.value.circuits.find((x) => x.id === prevId);
      if (c && c.kind !== 'work') openCourse(prevId);
      return;
    }
    const first = visibleCourses()[0];
    if (first) openCourse(first.id);
    else currentId.value = null;
  } catch (e) {
    authMessage.value = `数据刷新失败：${e?.message || e}`;
    window.setTimeout(() => (authMessage.value = ''), 4000);
  }
}

async function onLoggedIn() {
  showLogin.value = false;
  editingCourseId.value = null;
  // 清掉登录前（未登录态）留下的加载提示，避免登录成功后还挂着旧错误
  authMessage.value = '';
  await bootstrap();
  if (isAdmin.value) showAdmin.value = true;
}

async function onLogout() {
  await logout();
  showAdmin.value = false;
  showProfile.value = false;
  showLogin.value = true;
  await bootstrap();
}

/** 管理后台编辑电路：工作台电路回工作台编辑器，课程电路回课程编辑器，两者互不串域 */
function openAdminCircuit(id) {
  showAdmin.value = false;
  const c = bundle.value.circuits.find((x) => x.id === id);
  const isCourse = c ? (c.domain ? c.domain === 'course' : c.kind === 'course') : true;
  view.value = isCourse ? 'courses' : 'workbench';
  editingCourseId.value = id;
  if (isCourse) openCourse(id);
  else currentId.value = null;
}

async function onProfileRelogin() {
  await logout();
  showProfile.value = false;
  showLogin.value = true;
  await bootstrap();
}

function openCourse(id) {
  const c = bundle.value.circuits.find((x) => x.id === id);
  if (!c) return;
  buildMode.value = false;
  armedType.value = null;
  tool.value = 'select';
  selected.value = null;
  selectedNet.value = null;
  currentId.value = id;
  sim.clearActiveFaults();
  sim.open(JSON.parse(JSON.stringify(c)), bundle.value.deviceTypes);
  rightTab.value = 'info';
}

/* ------------------------------------------------------------ 搭建模式 */
function blankCircuit() {
  return {
    id: `user-${Date.now()}`,
    title: '未命名电路',
    category: 'user',
    builtin: false,
    canvas: { width: 2400, height: 1500 },
    supply: { system: '1ph', voltage: 220 },
    devices: [],
    nets: [
      { id: 'L', phase: 'L', bus: true, geometry: [[[120, 90], [1880, 90]]], label: { text: 'L 220V', x: 120, y: 80 }, pins: [] },
      { id: 'N', phase: 'N', bus: true, geometry: [[[120, 1220], [1880, 1220]]], label: { text: 'N', x: 120, y: 1242 }, pins: [] },
    ],
    faults: [],
    theory: ['这是一个自制电路，可在搭建模式下自由编辑。'],
    steps: [],
    checkpoints: [],
  };
}

function openBuild() {
  buildMode.value = true;
  if (!draft.value) draft.value = blankCircuit();
  selected.value = null;
  selectedNet.value = null;
  armedType.value = null;
  tool.value = 'select';
  sim.clearActiveFaults();
  sim.open(draft.value, bundle.value.deviceTypes);
  rightTab.value = 'build';
}

/** 把内置课程复制一份进入搭建模式：方便在现成电路上改（保留全部元件与接线） */
function editAsCopy() {
  const src = sim.circuit.value;
  if (!src) return;
  draft.value = {
    ...JSON.parse(JSON.stringify(src)),
    id: `user-${Date.now()}`,
    title: `${src.title}（副本）`,
    builtin: false,
    category: 'user',
  };
  buildMode.value = true;
  selected.value = null;
  selectedNet.value = null;
  armedType.value = null;
  tool.value = 'select';
  sim.open(draft.value, bundle.value.deviceTypes);
  rightTab.value = 'build';
}

function toggleBuild() {
  if (buildMode.value) {
    const back = currentId.value && bundle.value.circuits.find((c) => c.id === currentId.value);
    if (back && isOfficialCircuit(back)) openCourse(back.id);
    else buildMode.value = false;
    return;
  }
  openBuild();
}

function onPlace(p) {
  if (!armedType.value || !draft.value) return;
  const t = bundle.value.deviceTypes.find((x) => x.id === armedType.value);
  if (!t) return;
  const n = draft.value.devices.filter((d) => d.type === t.id).length + 1;
  const id = `${t.short || 'X'}${n}_${Math.random().toString(36).slice(2, 5)}`;
  draft.value.devices.push({
    id,
    type: t.id,
    label: `${t.short || 'X'}${n}`,
    x: p.x,
    y: p.y,
    rot: 0,
    props: {},
  });
  armedType.value = null;
  selected.value = id;
  selectedNet.value = null;
}

/** 走线模式下双击画布：在当前位置放置空心接线端子（可接导线，也可悬空） */
function onPlaceTerminal(p) {
  if (!draft.value) return;
  const t = bundle.value.deviceTypes.find((x) => x.id === 'terminal_node');
  if (!t) return;
  const dev = makeWireTerminal(draft.value.devices, p, t.id);
  // 双击导线：端子吸附到线段并并入该网络（渲染层会画出实心接点）
  if (p?.netId) attachWireTerminal(draft.value, dev, p.netId, p);
  draft.value.devices.push(dev);
  selected.value = dev.id;
  selectedNet.value = null;
}

/** 拖拽移动：直接改坐标，几何由渲染层按引脚位置重算，无需重建引擎 */
function onDeviceMove(id, x, y) {
  const dev = draft.value?.devices.find((d) => d.id === id);
  if (!dev) return;
  dev.x = x;
  dev.y = y;
}

/** 插入的三相母线（旧搭建模式）也可整条拖动；支线端点仍保持在元件引脚上 */
function onBusMove({ netId, dx, dy }) {
  if (!draft.value || !buildMode.value) return;
  if (translateBusNet(draft.value, bundle.value.deviceTypes, netId, Number(dx) || 0, Number(dy) || 0)) {
    sim.rebuild();
  }
}

function rotateSelected() {
  const dev = draft.value?.devices.find((d) => d.id === selected.value);
  if (!dev) return;
  dev.rot = ((dev.rot || 0) + 90) % 360;
}

const pinNetOf = (ref) => {
  const [d, p] = String(ref).split(':');
  return (draft.value?.nets || []).find((n) => (n.pins || []).some(([dn, pn]) => dn === d && pn === p));
};

/** 手工走线完成：把用户画出的折线写进网络（可新建、可追加、可合并） */
function onWireFinish({ from, to, points }) {
  if (!draft.value) return;
  const geom = points.map((p) => [Math.round(p.x), Math.round(p.y)]);
  const netA = pinNetOf(from);
  const netB = pinNetOf(to);
  const pushPin = (net, ref) => {
    const [d, p] = ref.split(':');
    if (!(net.pins || []).some(([dn, pn]) => dn === d && pn === p)) net.pins = [...(net.pins || []), [d, p]];
  };

  if (netA && netB && netA.id !== netB.id) {
    // 两根导线接在一起 → 合并成一个网络
    netB.pins.forEach((pin) => pushPin(netA, `${pin[0]}:${pin[1]}`));
    netA.geometry = [...(netA.geometry || []), ...(netB.geometry || []), geom];
    netA.label = netA.label || netB.label;
    netA.name = netA.name || netB.name;
    draft.value.nets = draft.value.nets.filter((n) => n.id !== netB.id);
    selectedNet.value = netA.id;
  } else if (netA) {
    pushPin(netA, to);
    netA.geometry = [...(netA.geometry || []), geom];
    selectedNet.value = netA.id;
  } else if (netB) {
    pushPin(netB, from);
    netB.geometry = [...(netB.geometry || []), geom];
    selectedNet.value = netB.id;
  } else {
    const net = {
      id: `n-${Math.random().toString(36).slice(2, 7)}`,
      pins: [],
      geometry: [geom],
    };
    pushPin(net, from);
    pushPin(net, to);
    draft.value.nets.push(net);
    selectedNet.value = net.id;
  }
  selected.value = null;
  sim.rebuild();
}

/* ------------------------------------------------------------ 网络编辑 */
const netOfSelected = computed(() => (draft.value?.nets || []).find((n) => n.id === selectedNet.value) || null);
const netList = computed(() =>
  (draft.value?.nets || []).map((n) => ({
    id: n.id,
    name: n.name || '',
    phase: n.phase || '',
    pinCount: (n.pins || []).length,
    bus: !!n.bus,
  }))
);

function setNetName(id, name) {
  const net = draft.value?.nets.find((n) => n.id === id);
  if (!net) return;
  const v = String(name || '').trim();
  if (v) net.name = v;
  else delete net.name;
  sim.rebuild();
}

function setNetPhase(id, phase) {
  const net = draft.value?.nets.find((n) => n.id === id);
  if (!net) return;
  if (phase) net.phase = phase;
  else delete net.phase;
  sim.rebuild();
}

function deleteNet(id) {
  if (!draft.value) return;
  draft.value.nets = draft.value.nets.filter((n) => n.id !== id);
  if (selectedNet.value === id) selectedNet.value = null;
  sim.rebuild();
}

/** 段级删除导线（Delete 键）：单段与框选多段统一走共用纯函数 */
function deleteWireSegs(segs) {
  if (!draft.value || !Array.isArray(segs) || !segs.length) return;
  removeWireSegments(draft.value, segs);
  selectedNet.value = null;
  sim.rebuild();
}
function onWireDelete({ netId, segIndex }) {
  deleteWireSegs([{ netId, segIndex }]);
}
function onWireDeleteSegs(segs) {
  deleteWireSegs(segs);
}

/** 网络清单里双击定位：选中该网络 */
function focusNet(id) {
  selectedNet.value = id;
  selected.value = null;
}

/* ------------------------------------------------------------ 检查 */
const inspector = computed(() => {
  const c = sim.circuit.value;
  if (!c) return { unconnected: [], dangling: [], netCount: 0, named: 0 };
  const pinned = new Set();
  for (const n of c.nets || []) for (const [d, p] of n.pins || []) pinned.add(`${d}:${p}`);
  const unconnected = [];
  for (const d of c.devices || []) {
    const t = bundle.value.deviceTypes.find((x) => x.id === d.type);
    for (const p of t?.pins || []) {
      if (!pinned.has(`${d.id}:${p.id}`)) unconnected.push({ dev: d.label || d.id, pin: p.id });
    }
  }
  const dangling = (c.nets || []).filter((n) => (n.pins || []).length < 2 && !n.phase);
  const named = new Set((c.nets || []).map((n) => (n.name || '').trim()).filter(Boolean));
  return { unconnected, dangling, netCount: (c.nets || []).length, named: named.size };
});

function addThreePhase() {
  if (!draft.value) return;
  const n = draft.value.nets.filter((x) => x.id.startsWith('L1')).length + 1;
  const x0 = 160 + (n - 1) * 300;
  ['L1', 'L2', 'L3'].forEach((ph, i) => {
    draft.value.nets.push({
      id: `${ph}-${n}`,
      phase: ph,
      bus: true,
      geometry: [[[x0 + i * 80, 70], [x0 + i * 80, 760]]],
      label: { text: ph, x: x0 + i * 80 - 12, y: 60, anchor: 'end' },
      pins: [],
    });
  });
  sim.rebuild();
}

function deleteSelected() {
  if (!draft.value || !selected.value) return;
  draft.value.devices = draft.value.devices.filter((d) => d.id !== selected.value);
  draft.value.nets = draft.value.nets
    .map((n) => ({ ...n, pins: (n.pins || []).filter(([d]) => d !== selected.value) }))
    .filter((n) => (n.pins || []).length > 0);
  selected.value = null;
  sim.rebuild();
}

function clearDraft() {
  if (!draft.value) return;
  draft.value.devices = [];
  draft.value.nets = draft.value.nets.filter((n) => n.phase);
  selected.value = null;
  selectedNet.value = null;
  sim.rebuild();
}

async function saveDraft() {
  if (!draft.value) return;
  const name = saveName.value.trim() || draft.value.title || `自制电路 ${new Date().toLocaleDateString('zh-CN')}`;
  draft.value.title = name;
  const saved = await saveCircuit(JSON.parse(JSON.stringify(draft.value)));
  const idx = bundle.value.circuits.findIndex((c) => c.id === saved.id);
  if (idx >= 0) bundle.value.circuits.splice(idx, 1, saved);
  else bundle.value.circuits.push(saved);
  draft.value = saved;
  currentId.value = saved.id;
  saveName.value = '';
  sim.open(draft.value, bundle.value.deviceTypes);
  alert(`已保存：${name}`);
}

function armType(t) {
  armedType.value = armedType.value === t ? null : t;
  tool.value = armedType.value ? 'place' : 'select';
  selectedNet.value = null;
}

function setTool(t) {
  tool.value = t;
  armedType.value = null;
}

function onPinClick(ref) {
  // 走线中的第一个引脚由画布处理，这里只做提示
  if (!buildMode.value) return;
  const net = pinNetOf(ref);
  if (net) selectedNet.value = net.id;
}

function onEsc(e) {
  if (e.key === 'Escape') {
    armedType.value = null;
    tool.value = 'select';
  }
  if (buildMode.value && e.key.toLowerCase() === 'r' && selected.value) rotateSelected();
}
onMounted(() => window.addEventListener('keydown', onEsc));
onUnmounted(() => window.removeEventListener('keydown', onEsc));

const currentTitle = computed(() => (buildMode.value ? draft.value?.title || '电路搭建模式' : sim.circuit.value?.title || ''));
const currentMeta = computed(() =>
  buildMode.value
    ? `自由搭建 · 元件 ${deviceCount.value} 个 · 网络 ${inspector.value.netCount} 个`
    : `${sim.circuit.value?.summary || ''}`
);
/* 用户自建/从工作台发布的课程可编辑演示信息（内置课程只读） */
const currentCourseEditable = computed(() => {
  const c = bundle.value.circuits.find((x) => x.id === currentId.value);
  return !!(c && !isOfficialCircuit(c) && !buildMode.value);
});

/* ------------------------------------------------------ 我的电路 · 直接编辑原理图 */
/**
 * 课程目录分两区，编辑策略不同：
 *  - 「✏️ 我的电路」（未加入课程列表的用户课程）→ 直接进完整编辑器编辑原图，
 *    不复制、不改 id、不改标题，保存写回同一门课程；
 *  - 「📚 课程电路」（内置课程 + 已加入课程列表的用户课程）→ 保留「编辑副本」，
 *    复制一份到「我的电路」再改，原课程电路不受影响。
 * 完整编辑器自带段级删线、说明文本、走线、框选、撤销重做等全部编辑能力。
 */
const editingCourseId = ref(null);
const editingCourse = computed(() =>
  editingCourseId.value
    ? bundle.value.circuits.find((c) => c.id === editingCourseId.value) || null
    : null
);
const editingCourseDomain = computed(() => {
  const c = editingCourse.value;
  if (!c) return 'course';
  return c.domain ? c.domain : (c.kind === 'course' ? 'course' : 'workbench');
});
/** 是否属于「我的电路」：用户课程 && 尚未加入课程电路列表 */
const currentCourseIsMine = computed(() => {
  if (buildMode.value || !currentId.value) return false;
  const c = bundle.value.circuits.find((x) => x.id === currentId.value);
  return !!(c && !isOfficialCircuit(c) && c.kind !== 'work' && !catalog.promoted.includes(c.id));
});
function switchView(v) {
  editingCourseId.value = null;
  view.value = v;
}
function enterCourseEdit() {
  const c = bundle.value.circuits.find((x) => x.id === currentId.value);
  if (!c || isOfficialCircuit(c) || c.kind === 'work' || catalog.promoted.includes(c.id)) return;
  buildMode.value = false;
  armedType.value = null;
  tool.value = 'select';
  selected.value = null;
  selectedNet.value = null;
  pendingCatalogDelete.value = null;
  editingCourseId.value = c.id;
}
/** 编辑器保存后：用最新课程文档替换资源库中的同一项（课程身份、目录位置都不变） */
function onCourseEditorSaved(saved) {
  const idx = bundle.value.circuits.findIndex((c) => c.id === saved.id);
  if (idx >= 0) bundle.value.circuits.splice(idx, 1, saved);
  else bundle.value.circuits.push(saved);
}
/** 返回课程仿真：用最新内容重新打开该课程，画布 / 说明 / 目录 / 排序立即同步 */
function backFromCourseEditor() {
  const id = editingCourseId.value;
  const c = id ? bundle.value.circuits.find((x) => x.id === id) : null;
  const isCourse = c ? (c.domain ? c.domain === 'course' : c.kind === 'course') : true;
  editingCourseId.value = null;
  view.value = isCourse ? 'courses' : 'workbench';
  if (isCourse && c) openCourse(id);
}

/* ------------------------------------------------------------ 页面上端：目录操作 */
/** 当前打开课程在其大类中的位置，驱动顶部「第 N 节 / 上移 / 下移 / 删除」 */
const currentCatalog = computed(() => {
  if (buildMode.value || !currentId.value) return null;
  const c = bundle.value.circuits.find((x) => x.id === currentId.value);
  if (!c || c.kind === 'work') return null;
  const key = publishedCategoryOf(c);
  const tier = courseTierOf(c);
  const list = visibleCourses().filter((x) => publishedCategoryOf(x) === key);
  const i = list.findIndex((x) => x.id === currentId.value);
  // 上移 / 下移只在自己的梯队内进行（官方梯队 / 课程电路 / 我的电路）
  const tierList = tierIds(key, tier);
  const ti = tierList.indexOf(currentId.value);
  const locked = isLockedOfficial(c);
  return {
    key,
    tier,
    catName: CATEGORY_NAMES[key] || '课程电路',
    index: i,
    total: list.length,
    inCatalog: tier === 'official' || tier === 'course',
    official: tier === 'official',
    locked,
    canUp: !locked && ti > 0,
    canDown: !locked && ti >= 0 && ti < tierList.length - 1,
    canDelete: !locked,
  };
});
function askDeleteCurrent() { pendingCatalogDelete.value = currentId.value; }
function cancelDeleteCurrent() { pendingCatalogDelete.value = null; }
function confirmDeleteCurrent() {
  const id = pendingCatalogDelete.value;
  pendingCatalogDelete.value = null;
  if (id) onCourseDelete(id);
}
/* 切换课程时取消未完成的删除确认，避免误删另一门课 */
watch(currentId, () => { pendingCatalogDelete.value = null; });
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="logo">⚡</div>
      <div>
        <div class="title">省常技电气仿真</div>
        <div class="subtitle">常用照明电路 · 电力拖动 · 交互式仿真教学平台</div>
      </div>
      <div class="spacer" />
      <div class="view-tabs">
        <button class="view-tab" :class="{ active: view === 'courses' }" @click="switchView('courses')">课程仿真</button>
        <button class="view-tab" :class="{ active: view === 'workbench' }" @click="switchView('workbench')">仿真工作台</button>
      </div>
      <div class="auth-area">
        <span v-if="user" class="auth-user">{{ user.displayName || user.username }}</span>
        <button v-if="user && isAdmin" class="btn small" @click="showAdmin = true">管理后台</button>
        <button v-if="user" class="btn small" @click="showProfile = true">个人资料</button>
        <button v-if="user" class="btn small ghost" @click="onLogout">退出</button>
        <button v-else class="btn small primary" @click="showLogin = true">登录</button>
      </div>
      <div class="badge" :class="{ live: isDesktop }">{{ isDesktop ? '桌面版 · 资源库已就绪' : '网页版 · 内置资源包' }}</div>
    </header>
    <p v-if="authMessage" class="auth-toast">{{ authMessage }}</p>

    <WorkbenchView
      v-if="view === 'workbench'"
      :works="works"
      :device-types="bundle.deviceTypes"
      :is-admin="isAdmin"
      @create="onWorkCreate"
      @saved="onWorkSaved"
      @delete="onWorkDelete"
      @publish="onWorkPublish"
      @duplicate="onWorkDuplicate"
      @reorder="onWorkReorder"
      @import="onWorkImport"
    />

    <SchematicEditor
      v-else-if="view === 'courses' && editingCourse"
      :key="editingCourse.id"
      :work="editingCourse"
      :device-types="bundle.deviceTypes"
      :course-mode="editingCourseDomain === 'course'"
      @back="backFromCourseEditor"
      @saved="onCourseEditorSaved"
    />

    <div v-else class="app-body">
      <Sidebar
        :circuits="courseCircuits"
        :current-id="currentId"
        :build-mode="buildMode"
        :reveal-id="revealId"
        :catalog="catalog"
        @open="openCourse"
        @open-build="openBuild"
        @delete="onCourseDelete"
        @move="onCourseMove"
        @promote="onCoursePromote"
      />

      <div class="main-area">
        <div class="toolbar">
          <div>
            <div class="course-title">{{ currentTitle }}</div>
            <div class="course-meta">{{ currentMeta }}</div>
          </div>
          <div class="spacer" />
          <template v-if="!buildMode">
            <button class="btn primary" @click="sim.demoSequence()">⚡ 一键演示</button>
            <button class="btn" @click="sim.reset(); canvasRef?.fit?.()">复位电路</button>
            <button class="btn" @click="rightTab = 'state'">元件状态</button>
            <button class="btn" @click="rightTab = 'log'">运行日志</button>
            <button
              v-if="currentCourseIsMine"
              class="btn"
              data-op="edit-course"
              title="直接编辑本课程原理图：改动保存到原课程，不创建副本"
              @click="enterCourseEdit"
            >✏️ 编辑原理图</button>
            <button
              v-else
              class="btn"
              data-op="edit-copy"
              title="把当前课程电路复制一份到「我的电路」，在副本上编辑（原课程不变）"
              @click="editAsCopy"
            >编辑副本</button>
          </template>
          <template v-else>
            <div class="tool-group">
              <button class="btn small" :class="{ primary: tool === 'select' }" @click="setTool('select')">↖ 选择</button>
              <button class="btn small" :class="{ primary: tool === 'wire' }" @click="setTool('wire')">✏️ 走线</button>
              <button class="btn small" :disabled="!selected" @click="rotateSelected">旋转</button>
              <button class="btn small danger" :disabled="!selected" @click="deleteSelected">删除</button>
            </div>
            <input v-model="saveName" class="text-input" style="width: 170px" placeholder="电路名称…" @keydown.enter="saveDraft" />
            <button class="btn primary" @click="saveDraft">保存</button>
          </template>
        </div>

        <!-- 页面上端：当前课程的目录操作（位置标号 / 上移 / 下移 / 删除集中在这里） -->
        <div v-if="!buildMode && currentCatalog" class="catalog-bar" data-catalog-bar>
          <div class="catalog-path">
            <span class="catalog-crumb">{{ currentCatalog.catName }}</span>
            <span class="catalog-sep">›</span>
            <span v-if="currentCatalog.official" class="course-badge official">官</span>
            <span v-else-if="currentCatalog.inCatalog" class="course-badge mine">我的</span>
            <template v-if="currentCatalog.inCatalog">
              <span class="catalog-index">第 <b>{{ currentCatalog.index + 1 }}</b> 节</span>
              <span class="catalog-total">共 {{ currentCatalog.total }} 节</span>
            </template>
            <span v-else class="catalog-index mine">我的电路 · 尚未加入课程目录</span>
          </div>
          <div class="spacer" />
          <div class="catalog-ops">
            <button
              v-if="!currentCatalog.inCatalog"
              class="btn small"
              data-op="promote"
              @click="onCoursePromote(currentId)"
            >＋ 加入课程电路</button>
            <button
              class="btn small"
              data-op="up"
              :disabled="!currentCatalog.canUp"
              title="在自己的队列内上移一位"
              @click="onCourseMove(currentId, -1)"
            >↑ 上移</button>
            <button
              class="btn small"
              data-op="down"
              :disabled="!currentCatalog.canDown"
              title="在自己的队列内下移一位"
              @click="onCourseMove(currentId, 1)"
            >↓ 下移</button>
            <template v-if="pendingCatalogDelete === currentId">
              <span class="delete-warn">确认从课程目录删除？</span>
              <button class="btn small danger" data-op="del-confirm" @click="confirmDeleteCurrent">确认删除</button>
              <button class="btn small" data-op="del-cancel" @click="cancelDeleteCurrent">取消</button>
            </template>
            <button
              v-else-if="currentCatalog.canDelete"
              class="btn small danger"
              data-op="delete"
              @click="askDeleteCurrent"
            >🗑 删除</button>
            <span v-else class="delete-warn">官方课程只读，不可排序或删除</span>
          </div>
        </div>

        <CanvasView
          ref="canvasRef"
          :circuit="sim.circuit.value"
          :device-types="bundle.deviceTypes"
          :snapshot="sim.snapshot.value"
          :mode="buildMode ? 'build' : 'course'"
          :tool="tool"
          :selected="selected"
          :selected-net="selectedNet"
          :show-pins="buildMode"
          :armed-type="armedType"
          :wiring="tool === 'wire'"
          @activate="sim.toggleDevice"
          @press="sim.press"
          @select="(id) => { selected = id; selectedNet = null; }"
          @select-net="(id) => { selectedNet = id; selected = null; }"
          @pin-click="onPinClick"
          @place="onPlace"
          @device-move="onDeviceMove"
          @bus-move="onBusMove"
          @device-delete="deleteSelected"
          @wire-delete="onWireDelete"
          @wire-delete-segs="onWireDeleteSegs"
          @wire-finish="onWireFinish"
          @place-terminal="onPlaceTerminal"
        />
      </div>

      <div class="right-panel" :class="{ 'with-catalog': !buildMode && currentCatalog }">
        <template v-if="buildMode">
          <BuildPanel
            :device-types="bundle.deviceTypes"
            :armed-type="armedType"
            :tool="tool"
            :selected="selected"
            :selected-net="selectedNet"
            :net-of-selected="netOfSelected"
            :net-list="netList"
            :inspector="inspector"
            :can-save="!!draft"
            @arm="armType"
            @tool="setTool"
            @select-net="focusNet"
            @rename-net="setNetName"
            @phase-net="setNetPhase"
            @delete-net="deleteNet"
            @delete="deleteSelected"
            @clear="clearDraft"
            @save="saveDraft"
            @add-three-phase="addThreePhase"
          />
        </template>
        <template v-else>
          <InfoPanel
            v-show="rightTab === 'info'"
            :circuit="sim.circuit.value"
            :editable="currentCourseEditable"
            @save="onCourseInfoSave"
          />
          <div v-show="rightTab === 'state'" style="display: flex; flex-direction: column; flex: 1; min-height: 0">
            <StatePanel
              :circuit="sim.circuit.value"
              :device-types="bundle.deviceTypes"
              :snapshot="sim.snapshot.value"
              :active-faults="sim.activeFaults"
              @toggle-fault="sim.toggleFault"
            />
          </div>
          <div v-show="rightTab === 'log'" style="display: flex; flex-direction: column; flex: 1; min-height: 0">
            <EventLog :events="sim.events.value" />
          </div>
        </template>
      </div>
    </div>

    <LoginView v-if="showLogin" @logged-in="onLoggedIn" />
    <AdminView v-if="showAdmin" @close="showAdmin = false" @edit-circuit="openAdminCircuit" @reordered="reloadBundle" />
    <ProfileView v-if="showProfile" @close="showProfile = false" @relogin="onProfileRelogin" />
  </div>
</template>
