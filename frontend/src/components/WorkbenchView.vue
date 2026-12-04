<script setup>
/**
 * 仿真工作台（对齐 simgrap「仿真工作台」页）
 * ------------------------------------------------------------------
 * 按用户要求只保留两个创建入口：工业电路仿真 / 家庭电路仿真。
 * 「我的作品」按家庭 / 工业分成两区，展示真实原理图缩略图；
 * 支持复制为新作品（必须改名）与分区开关控制下的拖动排序。
 */
import { ref, computed, reactive } from 'vue';
import SchematicEditor from './SchematicEditor.vue';
import { renderCircuit } from '../../../shared/render/index.js';
import {
  categoryOfWork, prepareThumbSvg, validateCopyTitle,
  buildExportFiles, parseImportedCircuit,
} from '../../../shared/workbench.js';
import { isOfficialCircuit, splitTiers } from '../../../shared/ordering.js';
import { exportWorkFolder, importWorkFolder } from '../api.js';

const props = defineProps({
  works: { type: Array, default: () => [] },
  deviceTypes: { type: Array, default: () => [] },
  /** 管理员：官方电路也允许排序与删除（普通用户一律只读） */
  isAdmin: { type: Boolean, default: false },
});
const emit = defineEmits(['create', 'open', 'delete', 'saved', 'publish', 'duplicate', 'reorder', 'import']);

const currentId = ref(null);
const currentWork = computed(() => props.works.find((w) => w.id === currentId.value) || null);

const ENTRIES = [
  { id: 'industrial-sim', title: '工业电路仿真', sub: '电力拖动 · 三相', mode: 'industrial', icon: '⚙️' },
  { id: 'home-sim', title: '家庭电路仿真', sub: '常用照明 · 单相', mode: 'home', icon: '💡' },
];

/* 工作台独立分区：照明电路 / 电力拖动电路（与课程仿真的照明 / 拖动课程互不混用） */
const SECTIONS = [
  { key: 'home', title: '照明电路作品', short: '照明', icon: '💡', sub: '家庭配电 · 单相 220V · 常用照明电路' },
  { key: 'industrial', title: '电力拖动作品', short: '拖动', icon: '⚙️', sub: '工业控制 · 三相 380V · 电机拖动控制' },
];

/* 新作品默认骨架（对齐竞品：新建即有可接线的示例元件组）
 * 元件默认靠画布左侧排布，右侧留出大片空间用于扩展接线/说明文本。
 * 画布默认 2400×1500（用户要求「大一点」）。 */
function skeletonDevices(threePhase) {
  const T = (id, ph, x) => ({
    id, type: 'pwr_terminal', label: ph, labelPos: 'top', x, y: 160, rot: 0, props: { phase: ph },
  });
  if (threePhase) {
    return [
      T('XT_U', 'U', 120), T('XT_V', 'V', 200), T('XT_W', 'W', 280),
      T('XT_N', 'N', 360), T('XT_PE', 'PE', 440),
      // 联动 = 名称：KM1 主触点 / 辅助常开 / 线圈编号同为 KM1 → 自动联动吸合、自锁成立
      { id: 'KM1', type: 'km_no_3p', label: 'KM1', labelPos: 'left', x: 220, y: 470, rot: 0, props: {} },
      { id: 'SB1', type: 'sb_nc', label: 'SB1', labelPos: 'left', x: 550, y: 320, rot: 0, props: {} },
      { id: 'SB2', type: 'sb_no', label: 'SB2', labelPos: 'left', x: 670, y: 470, rot: 0, props: {} },
      { id: 'KM1NO', type: 'km_no', label: 'KM1', labelPos: 'left', x: 790, y: 470, rot: 0, props: {} },
      { id: 'M1', type: 'm_3ph', label: 'M1', labelPos: 'left', x: 280, y: 700, rot: 0, props: {} },
      { id: 'KM1C', type: 'km_coil', label: 'KM1', labelPos: 'left', x: 690, y: 720, rot: 0, props: {} },
    ];
  }
  return [
    T('XT_L', 'L', 160), T('XT_N', 'N', 300), T('XT_PE', 'PE', 440),
    { id: 'SA2', type: 'sa_2way', label: 'SA2', labelPos: 'left', x: 270, y: 400, rot: 0, props: {} },
    { id: 'EL1', type: 'el_lamp', label: 'EL1', labelPos: 'left', x: 545, y: 500, rot: 0, props: {} },
    { id: 'SA1', type: 'sa_2way', label: 'SA1', labelPos: 'left', x: 270, y: 660, rot: 0, props: {} },
  ];
}

function blankWork(entry) {
  const threePhase = entry.mode === 'industrial';
  return {
    id: `work-${Date.now()}`,
    kind: 'work',
    viewType: 'schematic',
    category: entry.mode,
    entry: entry.id,
    title: entry.mode === 'industrial' ? '未命名工业电路' : '未命名家庭电路',
    builtin: false,
    canvas: { width: 2400, height: 1500 },
    supply: threePhase ? { system: '3ph', voltage: 380 } : { system: '1ph', voltage: 220 },
    devices: skeletonDevices(threePhase),
    nets: [],
    annotations: [],
    faults: [],
    theory: [],
    steps: [],
    checkpoints: [],
  };
}

function create(entry) {
  const w = blankWork(entry);
  emit('create', w);
  currentId.value = w.id;
}

function open(id) {
  if (suppressOpen.value) return;
  currentId.value = id;
}
function back() {
  currentId.value = null;
}
function onSaved(doc) {
  emit('saved', doc);
}
function remove(id) {
  const w = (props.works || []).find((x) => x.id === id);
  if (w && !canDelete(w)) {
    showToast('官方电路不可删除，如需修改请联系管理员');
    return;
  }
  if (!window.confirm('删除该作品？')) return;
  if (currentId.value === id) currentId.value = null;
  emit('delete', id);
}
const fmt = (ts) => {
  const d = ts ? new Date(ts) : null;
  return d ? d.toLocaleString('zh-CN', { hour12: false }) : '—';
};

/* ------------------------------------------------ 分组 / 真实缩略图 */
/**
 * 分区内的作品列表：官方电路在前、我的作品在后。
 * props.works 已由 App.vue 按「官方梯队 + 本地顺序」排好，这里只按类别归组，不再二次排序。
 */
const groups = computed(() => {
  const g = { home: [], industrial: [] };
  for (const w of props.works || []) g[categoryOfWork(w)].push(w);
  return g;
});

/** 官方电路：普通用户只读（不可排序、不可删除），管理员不受限 */
function isOfficial(w) {
  return isOfficialCircuit(w);
}
function canSort(w) {
  return props.isAdmin || !isOfficial(w);
}
function canDelete(w) {
  return props.isAdmin || !isOfficial(w);
}

/** 每个作品用真实电路数据渲染缩略图，取景裁到内容区域（不是写死示意图） */
const thumbs = computed(() => {
  const map = new Map();
  for (const w of props.works || []) {
    try {
      const svg = renderCircuit({
        circuit: w,
        deviceTypes: props.deviceTypes,
        options: { showGrid: false, showPins: false },
      });
      map.set(w.id, prepareThumbSvg(svg, w, w.id));
    } catch (err) {
      console.warn('[workbench] 缩略图渲染失败', w.id, err);
    }
  }
  return map;
});

/* ------------------------------------------------ 分区排序开关 + 拖放 */
const sortOn = reactive({ home: false, industrial: false });
const dragId = ref(null);
const dragOverId = ref(null);
const suppressOpen = ref(false);

function toggleSort(key) {
  sortOn[key] = !sortOn[key];
  if (!sortOn[key]) clearDrag();
}

function clearDrag() {
  dragId.value = null;
  dragOverId.value = null;
}

function onDragStart(e, work, key) {
  if (!sortOn[key] || !canSort(work)) {
    e.preventDefault();
    return;
  }
  dragId.value = work.id;
  suppressOpen.value = true;
  e.dataTransfer.effectAllowed = 'move';
  try {
    e.dataTransfer.setData('text/plain', work.id);
  } catch (_) {
    /* 部分环境禁止自定义 dataTransfer */
  }
}

function onDragOver(e, work, key) {
  if (!dragId.value || !sortOn[key]) return;
  const src = props.works.find((w) => w.id === dragId.value);
  if (!src || categoryOfWork(src) !== key) return;
  if (!canSort(src) || !canSort(work)) return;
  // 只允许在同一梯队内拖动（官方梯队 / 我的梯队），保证「官方电路在前」始终成立
  if (isOfficial(src) !== isOfficial(work)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  dragOverId.value = work.id;
}

function onDrop(e, work, key) {
  e.preventDefault();
  const srcId = dragId.value || e.dataTransfer.getData('text/plain');
  const list = groups.value[key];
  const src = list.find((w) => w.id === srcId);
  if (!src || !canSort(src) || !canSort(work)) {
    clearDrag();
    return;
  }
  // 官方梯队与我的梯队分开排，跨梯队拖动无效
  if (isOfficial(src) !== isOfficial(work)) {
    clearDrag();
    return;
  }
  const tiers = splitTiers(list);
  const tier = isOfficial(src) ? tiers.official : tiers.mine;
  const from = tier.findIndex((w) => w.id === srcId);
  const to = tier.findIndex((w) => w.id === work.id);
  if (from >= 0 && to >= 0 && from !== to) {
    tier.splice(to, 0, tier.splice(from, 1)[0]);
    const ids = [...tiers.official, ...tiers.mine].map((w) => w.id);
    emit('reorder', { category: key, ids });
  }
  clearDrag();
}

function onDragEnd() {
  clearDrag();
  // 拖放结束后抑制一次 click，避免松手时误打开作品
  window.setTimeout(() => {
    suppressOpen.value = false;
  }, 0);
}

/* ------------------------------------------------ 分区导出 / 导入 */
const toast = ref('');
let toastTimer = null;
function showToast(message) {
  toast.value = message;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.value = '';
  }, 3600);
}

async function exportSection(key) {
  const list = groups.value[key];
  if (!list.length) {
    showToast('该分区暂无作品可导出');
    return;
  }
  try {
    const res = await exportWorkFolder(buildExportFiles(list));
    if (res.canceled) return;
    const failed = Array.isArray(res.failed) ? res.failed.length : 0;
    showToast(
      res.fallback
        ? `已生成 ${res.count} 个 JSON 文件，请到浏览器下载目录查看（若被拦截请允许多个文件下载）`
        : failed
          ? `已导出 ${res.count} 个电路，${failed} 个写入失败（检查文件夹权限或磁盘空间）`
          : `已将 ${res.count} 个电路分别导出为 JSON 文件，保存在所选文件夹`
    );
  } catch (err) {
    showToast(`导出失败：${err?.message || err}`);
  }
}

async function importSection(key) {
  try {
    const res = await importWorkFolder();
    if (res.canceled) return;
    const incoming = res.circuits || [];
    let count = 0;
    for (const raw of incoming) {
      const circuit = parseImportedCircuit(raw, key);
      if (!circuit) continue;
      emit('import', circuit);
      count += 1;
    }
    const name = SECTIONS.find((s) => s.key === key)?.title || '分区';
    showToast(
      count
        ? `已导入 ${count} 个作品到${name}`
        : incoming.length
          ? '所选文件中没有有效的电路 JSON'
          : '所选文件夹中没有 JSON 文件'
    );
  } catch (err) {
    showToast(`导入失败：${err?.message || err}`);
  }
}

/* ------------------------------------------------ 复制（必须改名） */
const copyTarget = ref(null);
const copyTitle = ref('');
const copyErr = ref('');

function openCopy(work) {
  copyTarget.value = work;
  copyTitle.value = '';
  copyErr.value = '';
}
function cancelCopy() {
  copyTarget.value = null;
  copyTitle.value = '';
  copyErr.value = '';
}
function confirmCopy() {
  if (!copyTarget.value) return;
  const result = validateCopyTitle(copyTitle.value, copyTarget.value.title);
  if (!result.ok) {
    copyErr.value = result.error;
    return;
  }
  emit('duplicate', { sourceId: copyTarget.value.id, title: result.title });
  cancelCopy();
}
</script>

<template>
  <!-- 编辑态 -->
  <SchematicEditor
    v-if="currentWork"
    :key="currentWork.id"
    :work="currentWork"
    :device-types="deviceTypes"
    @back="back"
    @saved="onSaved"
    @publish="(doc) => emit('publish', doc)"
  />

  <!-- 工作台 -->
  <div v-else class="workbench">
    <div class="wb-entries">
      <button v-for="e in ENTRIES" :key="e.id" class="wb-entry" @click="create(e)">
        <span class="wb-icon">{{ e.icon }}</span>
        <span class="wb-entry-text">
          <span class="wb-entry-title">{{ e.title }}</span>
          <span class="wb-entry-sub">{{ e.sub }} · 原理图仿真</span>
          <span class="wb-entry-tag">{{ e.mode === 'industrial' ? '三相 380V' : '单相 220V' }}</span>
        </span>
        <span class="wb-plus">＋</span>
      </button>
    </div>

    <div class="wb-list-head">
      <span class="wb-title">工作台电路</span>
      <span class="wb-count">{{ works.length }} 个 · 官方电路在前</span>
    </div>

    <div v-if="!works.length" class="wb-empty">
      还没有作品 —— 点击上方入口，从空白原理图或元件库开始搭建你的第一个电路。
    </div>

    <section v-for="sec in SECTIONS" :key="sec.key" class="wb-section" :data-section="sec.key">
      <header class="wb-section-head">
        <span class="wb-section-icon">{{ sec.icon }}</span>
        <span class="wb-section-title">{{ sec.title }}</span>
        <span class="wb-section-count">{{ groups[sec.key].length }} 个</span>
        <span class="wb-section-sub">{{ sec.sub }}</span>
        <span class="wb-section-spacer" />
        <button class="wb-file-btn" :data-export="sec.key" title="把该分区每个电路导出为单独 JSON 文件到所选文件夹" @click="exportSection(sec.key)">⬇ 导出</button>
        <button class="wb-file-btn" :data-import="sec.key" title="从所选文件夹导入电路 JSON（归入该分区）" @click="importSection(sec.key)">⬆ 导入</button>
        <button
          class="wb-sort-toggle"
          :class="{ on: sortOn[sec.key] }"
          :data-sort-toggle="sec.key"
          :title="sortOn[sec.key] ? '关闭排序' : '开启后可按住卡片拖动排序'"
          @click="toggleSort(sec.key)"
        >
          <span class="wb-switch" />
          <span>{{ sortOn[sec.key] ? '排序中' : '拖动排序' }}</span>
        </button>
      </header>
      <div v-if="sortOn[sec.key]" class="wb-sort-hint">
        排序已开启 —— 按住卡片拖动即可调整「{{ sec.title }}」顺序
        <template v-if="!isAdmin">（官方电路为只读，只能在自己的作品之间排序）</template>
      </div>
      <div v-if="!groups[sec.key].length" class="wb-section-empty">暂无{{ sec.title }}，点击上方入口创建。</div>
      <div class="wb-grid">
        <div
          v-for="w in groups[sec.key]"
          :key="w.id"
          class="wb-card"
          :class="{
            sortable: sortOn[sec.key] && canSort(w),
            dragging: dragId === w.id,
            'drag-over': dragOverId === w.id,
            official: isOfficial(w),
            locked: !canSort(w),
          }"
          :data-work-id="w.id"
          :draggable="sortOn[sec.key] && canSort(w)"
          @click="open(w.id)"
          @dragstart="onDragStart($event, w, sec.key)"
          @dragover="onDragOver($event, w, sec.key)"
          @drop="onDrop($event, w, sec.key)"
          @dragend="onDragEnd"
        >
          <div class="wb-thumb" :class="sec.key">
            <div class="wb-thumb-art" v-html="thumbs.get(w.id) || ''" />
            <span class="wb-thumb-badge" :class="isOfficial(w) ? 'official' : 'mine'">
              {{ isOfficial(w) ? '官' : '我的' }}
            </span>
          </div>
          <div class="wb-card-body">
            <div class="wb-card-title" :title="w.title">{{ w.title }}</div>
            <div class="wb-card-meta">
              <span class="wb-time">{{ fmt(w.updatedAt) }}</span>
              <span class="wb-tag">{{ sec.short }}</span>
              <span class="wb-tag">{{ w.viewType === 'schematic' ? '原理图' : '实物' }}</span>
            </div>
          </div>
          <div class="wb-card-ops">
            <button class="wb-copy" title="复制为新作品" :data-copy="w.id" @click.stop="openCopy(w)">⧉ 复制</button>
            <button v-if="canDelete(w)" class="wb-del" title="删除作品" :data-del="w.id" @click.stop="remove(w.id)">🗑</button>
          </div>
        </div>
      </div>
    </section>

    <div v-if="toast" class="wb-toast" data-toast>{{ toast }}</div>

    <!-- 复制命名弹窗 -->
    <div v-if="copyTarget" class="wb-modal-mask" @click.self="cancelCopy">
      <div class="wb-modal">
        <h3>复制作品</h3>
        <p class="wb-modal-desc">原作品「{{ copyTarget.title }}」。新作品必须使用不同名称。</p>
        <input
          v-model="copyTitle"
          class="wb-copy-input"
          placeholder="请输入新作品名称"
          data-copy-input
          @keydown.enter="confirmCopy"
        />
        <div v-if="copyErr" class="wb-copy-error" data-copy-error>{{ copyErr }}</div>
        <div class="wb-modal-ops">
          <button class="btn" @click="cancelCopy">取消</button>
          <button class="btn primary" data-copy-confirm @click="confirmCopy">确定复制</button>
        </div>
      </div>
    </div>
  </div>
</template>
