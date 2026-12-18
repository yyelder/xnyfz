<script setup>
/**
 * 管理后台通用分页条：每页条数 / 首页 / 上一页 / 页码 / 下一页 / 末页 / 跳页。
 * 只负责展示与抛事件，列表切片由父组件完成（paginate）。
 */
import { computed, ref } from 'vue';

const props = defineProps({
  page: { type: Number, required: true },
  size: { type: Number, required: true },
  total: { type: Number, required: true },
  sizes: { type: Array, default: () => [10, 20, 50, 100] },
});
const emit = defineEmits(['update:page', 'update:size']);

const pages = computed(() => Math.max(1, Math.ceil(props.total / Math.max(1, Number(props.size) || 10))));
const current = computed(() => Math.min(Math.max(1, Number(props.page) || 1), pages.value));

/** 当前页前后各 2 页的页码窗口 */
const windowPages = computed(() => {
  const total = pages.value;
  const span = 2;
  let start = Math.max(1, current.value - span);
  const end = Math.min(total, start + span * 2);
  start = Math.max(1, end - span * 2);
  const out = [];
  for (let i = start; i <= end; i += 1) out.push(i);
  return out;
});

const jump = ref('');

function go(p) {
  const next = Math.min(Math.max(1, Number(p) || 1), pages.value);
  if (next !== props.page) emit('update:page', next);
}
function onSize(e) {
  emit('update:size', Number(e.target.value) || 10);
  emit('update:page', 1);
}
function onJump() {
  if (!jump.value) return;
  go(jump.value);
  jump.value = '';
}
</script>

<template>
  <div class="admin-pager" data-pager :data-page="current" :data-pages="pages" :data-total="total">
    <span class="pager-info">共 {{ total }} 条 · 第 {{ current }} / {{ pages }} 页</span>
    <span class="spacer" />
    <label class="pager-size">
      每页
      <select :value="size" data-pager-size @change="onSize">
        <option v-for="s in sizes" :key="s" :value="s">{{ s }}</option>
      </select>
      条
    </label>
    <button class="btn small" data-pager-first :disabled="current <= 1" @click="go(1)">首页</button>
    <button class="btn small" data-pager-prev :disabled="current <= 1" @click="go(current - 1)">上一页</button>
    <button
      v-for="p in windowPages"
      :key="p"
      class="btn small"
      :class="{ active: p === current }"
      :data-pager-page="p"
      @click="go(p)"
    >{{ p }}</button>
    <button class="btn small" data-pager-next :disabled="current >= pages" @click="go(current + 1)">下一页</button>
    <button class="btn small" data-pager-last :disabled="current >= pages" @click="go(pages)">末页</button>
    <input
      v-model="jump"
      class="pager-jump"
      type="number"
      min="1"
      :max="pages"
      placeholder="跳页"
      data-pager-jump
      @keydown.enter="onJump"
    />
  </div>
</template>

<style scoped>
.admin-pager {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  margin-top: 10px; font-size: 12px; color: var(--muted);
}
.admin-pager .spacer { flex: 1; }
.admin-pager .btn.active {
  background: var(--accent); color: #fff; border-color: var(--accent);
}
.admin-pager .btn[disabled] { opacity: .4; cursor: default; }
.pager-size { display: inline-flex; align-items: center; gap: 4px; }
.pager-size select {
  height: 26px; padding: 0 4px; border: 1px solid var(--border);
  border-radius: 6px; font-size: 12px; background: #fff;
}
.pager-jump {
  width: 62px; height: 26px; padding: 0 6px; border: 1px solid var(--border);
  border-radius: 6px; font-size: 12px;
}
</style>
