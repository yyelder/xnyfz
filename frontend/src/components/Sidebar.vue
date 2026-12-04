<script>
/**
 * 侧栏折叠状态放在模块级单例里（而非组件实例），
 * 这样在「课程仿真 ⇄ 仿真工作台」切换、Sidebar 被 v-if 销毁重建后仍能保留用户的折叠偏好。
 */
import { reactive } from 'vue';
export const foldState = reactive({
  cat: { lighting: false, drive: false },  // true = 已折叠
  mine: { lighting: false, drive: false }, // 每个大类下「我的电路」子分组
});
</script>

<script setup>
import { ref, computed, watch } from 'vue';
import { isOfficialCircuit, compareCoursesForDisplay } from '../../../shared/ordering.js';

const props = defineProps({
  circuits: { type: Array, default: () => [] },
  currentId: { type: String, default: null },
  buildMode: { type: Boolean, default: false },
  /** 刚从工作台发布的课程 id：自动展开它所属的分类与「我的电路」子分组 */
  revealId: { type: String, default: null },
  /** 课程目录覆盖表：hidden 删除 / order 排序 / promoted 从「我的电路」加入课程 */
  catalog: { type: Object, default: () => ({ hidden: [], order: [], promoted: [] }) },
});
/** 上移/下移/删除已统一移到「打开页面上端」的目录操作条，侧栏只负责打开与加入 */
const emit = defineEmits(['open', 'open-build', 'delete', 'promote']);

/* 课程仿真只有两个大类，每个大类内部各自包含一节「我的电路」 */
const categories = [
  { key: 'lighting', name: '常用照明电路', icon: '💡' },
  { key: 'drive', name: '电力拖动控制', icon: '⚙️' },
];

/**
 * 判断一条课程归属哪个大类。
 * - 内置课程：category = lighting / drive
 * - 工作台作品发布出来的课程：category = lighting / drive（发布时按作品类型写入）
 * - 历史数据兼容：home→照明、industrial→拖动、user/缺失→按供电制式兜底（三相归拖动）
 */
function groupOf(c) {
  const k = c.category;
  if (k === 'drive' || k === 'industrial') return 'drive';
  if (k === 'lighting' || k === 'home') return 'lighting';
  return c.supply?.system === '3ph' ? 'drive' : 'lighting';
}

const hiddenSet = computed(() => new Set(props.catalog?.hidden || []));
const promotedSet = computed(() => new Set(props.catalog?.promoted || []));
const orderList = computed(() => props.catalog?.order || []);

/**
 * 课程排序（与 App.vue 的 courseCompare 保持一致）：
 *  - 官方电路恒在前，内部按服务端 order 升序（管理后台的排序即刻对所有用户生效）
 *  - 用户电路在后，内部先按本地覆盖表 order，再按服务端 order
 */
function compareCourse(a, b) {
  return compareCoursesForDisplay(a, b, orderList.value);
}

/** 某大类下的课程列表：官方课程 + 从「我的电路」加入的课程（排除已删除项） */
function courseList(key) {
  return props.circuits
    .filter((c) => groupOf(c) === key && !hiddenSet.value.has(c.id) && (isOfficialCircuit(c) || promotedSet.value.has(c.id)))
    .sort(compareCourse);
}
/** 某大类下「我的电路」的内容：未加入课程列表的用户课程，按本地顺序 + 更新时间倒序 */
function mineList(key) {
  return props.circuits
    .filter((c) => !isOfficialCircuit(c) && groupOf(c) === key && !promotedSet.value.has(c.id))
    .sort((a, b) => {
      const i = orderList.value.indexOf(a.id);
      const j = orderList.value.indexOf(b.id);
      const va = i >= 0 ? i : Number.MAX_SAFE_INTEGER;
      const vb = j >= 0 ? j : Number.MAX_SAFE_INTEGER;
      if (va !== vb) return va - vb;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
}

const collapsed = foldState;
function toggleCat(key) { collapsed.cat[key] = !collapsed.cat[key]; }
function toggleMine(key) { collapsed.mine[key] = !collapsed.mine[key]; }

/** 工作台发布后自动展开目标分组，让「添加进对应的我的电路」立刻可见 */
function applyReveal() {
  const c = props.circuits.find((x) => x.id === props.revealId);
  if (!c) return;
  const key = groupOf(c);
  collapsed.cat[key] = false;
  if (!c.builtin) collapsed.mine[key] = false;
}
// 重复「加入课程仿真」时 revealId 不变，用课程列表变化兜底重新展开
watch([() => props.revealId, () => props.circuits], applyReveal, { immediate: true });

/* 删除采用内联二次确认，避免误删，也不弹原生对话框 */
const pendingDelete = ref(null);
function askDelete(id) { pendingDelete.value = id; }
function cancelDelete() { pendingDelete.value = null; }
function confirmDelete(id) {
  pendingDelete.value = null;
  emit('delete', id);
}

const difficultyLabel = ['入门', '基础', '进阶', '综合'];
const totalCount = computed(() => props.circuits.length);
</script>

<template>
  <aside class="sidebar">
    <div class="cat">课程目录</div>
    <div class="course-list">
      <section v-for="cat in categories" :key="cat.key" class="cat-group">
        <!-- 一级：大类标题，可折叠 -->
        <div
          class="cat-head"
          :class="{ collapsed: collapsed.cat[cat.key] }"
          :data-cat="cat.key"
          @click="toggleCat(cat.key)"
        >
          <span class="caret">▾</span>
          <span class="cat-head-name">{{ cat.icon }} {{ cat.name }}</span>
          <span class="cat-count">{{ courseList(cat.key).length + mineList(cat.key).length }}</span>
        </div>

        <div v-show="!collapsed.cat[cat.key]" class="cat-body" :data-cat-body="cat.key">
          <!-- 二级 ①：课程电路小节（按目录顺序连续标号 1..N，操作在页面上端） -->
          <div class="section-label">
            <span class="section-line" />
            <span class="section-name">📚 课程电路</span>
            <span class="section-count">{{ courseList(cat.key).length }} 节</span>
          </div>
          <div
            v-for="(c, ci) in courseList(cat.key)"
            :key="c.id"
            class="course-item"
            :class="{ active: !buildMode && c.id === currentId, user: !isOfficialCircuit(c), official: isOfficialCircuit(c), reveal: c.id === revealId }"
            :data-course-id="c.id"
            @click="emit('open', c.id)"
          >
            <div class="no" :data-index="ci + 1">{{ ci + 1 }}</div>
            <div class="course-text">
              <div class="name">
                <span class="course-badge" :class="isOfficialCircuit(c) ? 'official' : 'mine'">
                  {{ isOfficialCircuit(c) ? '官' : '我的' }}
                </span>
                <span class="title-text">{{ c.title }}</span>
              </div>
              <div class="meta">{{ difficultyLabel[(c.difficulty || 1) - 1] }} · 约 {{ c.duration || 15 }} 分钟</div>
            </div>
            <span class="item-hint" title="打开该课程">›</span>
          </div>

          <!-- 二级：该大类下的「我的电路」，同样可折叠 -->
          <div
            class="mine-head"
            :class="{ collapsed: collapsed.mine[cat.key] }"
            :data-mine="cat.key"
            @click="toggleMine(cat.key)"
          >
            <span class="caret">▾</span>
            <span class="mine-name">✏️ 我的电路</span>
            <span class="cat-count">{{ mineList(cat.key).length }}</span>
          </div>

          <div v-show="!collapsed.mine[cat.key]" class="mine-body" :data-mine-body="cat.key">
            <template v-if="mineList(cat.key).length">
              <div
                v-for="c in mineList(cat.key)"
                :key="c.id"
                class="course-item user"
                :class="{ active: !buildMode && c.id === currentId, reveal: c.id === revealId }"
                :data-course-id="c.id"
                @click="emit('open', c.id)"
              >
                <div class="no">我</div>
                <div class="course-text">
                  <div class="name">
                    <span class="course-badge mine">我的</span>
                    <span class="title-text">{{ c.title }}</span>
                  </div>
                  <div class="meta">{{ difficultyLabel[(c.difficulty || 1) - 1] }} · 约 {{ c.duration || 15 }} 分钟</div>
                </div>
                <div class="item-actions" @click.stop>
                  <button class="add-btn" title="加入到课程电路" @click="emit('promote', c.id)">＋</button>
                  <template v-if="pendingDelete === c.id">
                    <button class="del-confirm" title="确认删除该电路" @click="confirmDelete(c.id)">删除?</button>
                    <button class="del-cancel" title="取消" @click="cancelDelete">取消</button>
                  </template>
                  <button v-else class="del-btn" title="从我的电路中删除" @click="askDelete(c.id)">🗑</button>
                </div>
              </div>
            </template>
            <div v-else class="mine-empty">暂无自制电路 · 在「仿真工作台」发布后会出现在这里</div>
          </div>
        </div>
      </section>
    </div>
    <div class="sidebar-footer">
      <button class="btn primary" style="width: 100%" @click="emit('open-build')">
        {{ buildMode ? '返回课程模式' : '进入电路搭建模式' }}
      </button>
      <div style="margin-top: 8px">资源库：{{ totalCount }} 个电路 · 独立数据包</div>
    </div>
  </aside>
</template>
