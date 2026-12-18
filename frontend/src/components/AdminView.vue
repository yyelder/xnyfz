<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { api, user } from '../auth.js';
import { exportCircuitFile, exportCircuitFiles } from '../api.js';
import AdminPager from './AdminPager.vue';
import { isOfficialCircuit, moveWithinTier, splitTiers } from '../../../shared/ordering.js';

const emit = defineEmits(['close', 'edit-circuit', 'reordered']);
const tab = ref('users');
const busy = ref(false);
const message = ref('');
const users = ref([]);
const admins = ref([]);
const circuits = ref([]);
const trash = ref([]);
const config = reactive({ db: {}, phpMyAdmin: {}, server: {}, security: {} });

const newUser = reactive({ username: '', password: '123456', role: 'user', displayName: '', phone: '', college: '' });
const newAdmin = reactive({ username: '', password: '00852', role: 'admin', displayName: '', phone: '', college: '' });

const TABS = [
  ['users', '用户管理'],
  ['admins', '管理员账户'],
  ['workbench', '工作台电路'],
  ['course', '课程电路'],
  ['user-workbench', '用户工作台电路'],
  ['user-course', '用户课程电路'],
  ['trash', '回收站'],
  ['config', '系统配置'],
];

/* 电路按「域 + 分类」分组：工作台/课程各自独立，每个域再拆成照明与电力拖动两组 */
const GROUPS = [
  { key: 'lighting', name: '照明电路', icon: '💡' },
  { key: 'drive', name: '电力拖动电路', icon: '⚙️' },
];

function note(text) {
  message.value = text;
  window.setTimeout(() => {
    if (message.value === text) message.value = '';
  }, 3200);
}

async function refresh() {
  busy.value = true;
  try {
    // 用户管理只列普通用户：管理员账号在「管理员账户」页签单独维护
    users.value = (await api.listUsers()).filter((u) => u.role !== 'admin');
    admins.value = await api.listAdmins();
    circuits.value = await api.listAllCircuits();
    trash.value = await api.listTrashCircuits().catch(() => []);
    Object.assign(config, await api.getConfig());
  } catch (e) {
    note(e.message);
  } finally {
    busy.value = false;
  }
}
onMounted(refresh);

/* 工作台电路与课程电路是两个独立域；分类再按照明 / 电力拖动拆分 */
const domainOf = (c) => c?.domain || (c?.kind === 'course' ? 'course' : 'workbench');
const categoryOf = (c) => {
  const k = String(c?.category || '');
  if (k === 'drive' || k === 'industrial' || c?.supply?.system === '3ph') return 'drive';
  return 'lighting';
};
const categoryName = (c) => (categoryOf(c) === 'drive' ? '电力拖动' : '照明');
const domainTitle = computed(() => (tab.value === 'workbench' ? '仿真工作台电路' : '课程仿真电路'));

/**
 * 归属范围：官方电路与管理员账号名下的电路算「管理员电路」，
 * 其余（普通用户自建）归入「用户工作台电路 / 用户课程电路」两个新页签。
 */
const isAdminOwned = (c) => !!c?.official || c?.ownerRole === 'admin';
const adminCircuits = computed(() => circuits.value.filter(isAdminOwned));
const userCircuits = computed(() => circuits.value.filter((c) => !isAdminOwned(c)));

/** 归属人展示：官方电路属于全体用户；否则显示「姓名（账号）」 */
function ownerLabel(c) {
  if (c?.official) return '系统（全体用户）';
  const account = c?.ownerName || c?.ownerId || '';
  const name = c?.ownerDisplayName || '';
  if (name && account) return `${name}（${account}）`;
  return account || name || '—';
}

/**
 * 当前域下的管理员电路按「照明 / 电力拖动」拆成两组，组内官方电路在前、我的电路在后。
 * 组内顺序取服务端 order（管理后台的排序结果对所有用户生效）。
 */
const circuitGroups = computed(() => {
  const groups = { lighting: [], drive: [] };
  for (const c of adminCircuits.value) {
    if (domainOf(c) !== tab.value) continue;
    groups[categoryOf(c)].push(c);
  }
  for (const key of Object.keys(groups)) {
    groups[key] = groups[key]
      .slice()
      .sort((a, b) => {
        const oa = isOfficialCircuit(a) ? 0 : 1;
        const ob = isOfficialCircuit(b) ? 0 : 1;
        if (oa !== ob) return oa - ob;
        const na = Number(a.order ?? 99);
        const nb = Number(b.order ?? 99);
        if (na !== nb) return na - nb;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
  }
  return groups;
});

/** 某条电路在自己的梯队（官方 / 我的）里能否上移或下移 */
function canMove(c, delta) {
  const group = circuitGroups.value[categoryOf(c)] || [];
  const tiers = splitTiers(group);
  const tier = isOfficialCircuit(c) ? tiers.official : tiers.mine;
  const i = tier.findIndex((x) => x.id === c.id);
  const j = i + delta;
  return i >= 0 && j >= 0 && j < tier.length;
}

/** 管理员排序移动：官方电路在官方队列内排，用户电路在用户队列内排 */
async function moveCircuit(c, delta) {
  const group = circuitGroups.value[categoryOf(c)] || [];
  const ids = moveWithinTier(group, c.id, delta);
  const before = group.map((x) => x.id).join('|');
  if (ids.join('|') === before) return;
  try {
    await api.reorderCircuits(ids);
    note(`「${c.title}」已${delta < 0 ? '上移' : '下移'}，顺序已同步给全体用户`);
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

async function addUser(form, role) {
  const payload = { ...form, role };
  if (!payload.username) return note('请输入账号');
  try {
    await api.createUser(payload);
    form.username = '';
    form.displayName = '';
    note('用户已创建');
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

async function saveUser(u) {
  try {
    await api.updateUser(u.id, u);
    note('已保存');
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

/* 重置密码：应用内弹窗输入（Electron 不支持 window.prompt），成功后弹窗回显新密码 */
const resetDialog = ref(null); // { user, password }
const resetResult = ref(null); // { username, password }
const resetBusy = ref(false);

function resetPassword(u) {
  if (u.id === user.value?.id) return note('修改自己的密码请使用「个人资料」');
  resetDialog.value = { user: u, password: '' };
}
function cancelReset() {
  resetDialog.value = null;
}
async function confirmReset() {
  const dlg = resetDialog.value;
  if (!dlg || resetBusy.value) return;
  const password = String(dlg.password || '').trim();
  if (password.length < 4) return note('新密码至少 4 位');
  resetBusy.value = true;
  try {
    await api.resetUserPassword(dlg.user.id, password);
    resetDialog.value = null;
    // 弹窗明确回显新密码，方便管理员转告用户
    resetResult.value = { username: dlg.user.username, password };
  } catch (e) {
    note(e.message);
  } finally {
    resetBusy.value = false;
  }
}

async function removeUser(u) {
  if (!window.confirm(`确认删除用户 ${u.username}？其电路将标记为删除。`)) return;
  try {
    await api.deleteUser(u.id);
    note('已删除');
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

async function toggleOfficial(c) {
  try {
    await api.setOfficial(c.id, !c.official);
    note(c.official ? '已取消官方标记' : '已标记为官方电路，并同步给所有用户');
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

async function removeCircuit(c) {
  if (!window.confirm(`确认删除电路「${c.title}」？删除后可在「回收站」导出文件或恢复。`)) return;
  try {
    await api.deleteCircuit(c.id);
    note('已删除，可在「回收站」导出文件或恢复');
    await refresh();
    emit('reordered');
  } catch (e) {
    note(e.message);
  }
}

/* ------------------------------------------------------------ 搜索 / 分页（回收站与用户电路页共用） */

/** 列表切片：返回当前页数据与分页元信息，页码越界时自动收敛到有效范围 */
function paginate(list, pager) {
  const total = list.length;
  const size = Math.max(1, Number(pager.size) || 10);
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Number(pager.page) || 1), pages);
  const start = (page - 1) * size;
  return { total, size, pages, page, start, items: list.slice(start, start + size) };
}

/** 关键字匹配：名称 / id / 归属人 / 所属域 / 分类，空关键字表示不过滤 */
function matchesKeyword(c, keyword, extra = '') {
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [
    c?.title,
    c?.id,
    ownerLabel(c),
    c?.ownerName,
    c?.ownerId,
    c?.ownerDisplayName,
    c?.ownerCollege,
    extra,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

/* ------------------------------------------------------------ 回收站 */
const trashDomainName = (c) => (domainOf(c) === 'course' ? '课程仿真' : '仿真工作台');

function formatTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const trashQuery = ref('');
const trashPager = reactive({ page: 1, size: 10 });
const trashRows = computed(() =>
  trash.value.filter((c) => matchesKeyword(c, trashQuery.value, `${trashDomainName(c)} ${categoryName(c)}`))
);
const trashView = computed(() => paginate(trashRows.value, trashPager));
watch([trashRows, () => trashPager.size], () => {
  trashPager.page = 1;
});

async function exportTrashOne(c) {
  try {
    const r = await exportCircuitFile(c);
    note(r?.canceled ? '已取消导出' : `已导出「${c.title}」`);
  } catch (e) {
    note(e.message);
  }
}

/** 导出全部：只弹一次目录选择，把当前筛选出的所有电路写进同一个文件夹 */
async function exportTrashAll() {
  if (!trashRows.value.length) return note('没有可导出的电路');
  try {
    const r = await exportCircuitFiles(trashRows.value);
    if (r?.canceled) return note('已取消导出');
    const failed = Array.isArray(r?.failed) ? r.failed.length : 0;
    note(
      `已导出 ${r?.count ?? trashRows.value.length} 条电路${r?.dir ? `到文件夹「${r.dir}」` : ''}${
        failed ? `，${failed} 条失败` : ''
      }`
    );
  } catch (e) {
    note(e.message);
  }
}

async function restoreTrash(c) {
  try {
    await api.restoreCircuit(c.id);
    note(`「${c.title}」已恢复`);
    await refresh();
    emit('reordered');
  } catch (e) {
    note(e.message);
  }
}

async function purgeTrash(c) {
  if (!window.confirm(`彻底删除「${c.title}」？此操作不可恢复，建议先导出文件。`)) return;
  try {
    await api.purgeCircuit(c.id);
    note('已彻底删除');
    await refresh();
  } catch (e) {
    note(e.message);
  }
}

/* ------------------------------------------------------------ 普通用户的电路（两个新页签） */
const isUserTab = computed(() => tab.value === 'user-workbench' || tab.value === 'user-course');
const userTabDomain = computed(() => (tab.value === 'user-course' ? 'course' : 'workbench'));
const userTabTitle = computed(() =>
  userTabDomain.value === 'course' ? '普通用户 · 课程电路' : '普通用户 · 工作台电路'
);
const userQuery = ref('');
const userPager = reactive({ page: 1, size: 10 });
/** 时间戳（服务端给的是 ISO 字符串或时间戳，统一换算成毫秒） */
const timeOf = (c) => {
  const t = new Date(c?.updatedAt || 0).getTime();
  return Number.isNaN(t) ? 0 : t;
};
const userRows = computed(() =>
  userCircuits.value
    .filter((c) => domainOf(c) === userTabDomain.value && matchesKeyword(c, userQuery.value, categoryName(c)))
    .slice()
    .sort((a, b) => timeOf(b) - timeOf(a))
);
const userView = computed(() => paginate(userRows.value, userPager));
watch([tab, userRows, () => userPager.size], () => {
  userPager.page = 1;
  if (!isUserTab.value) userQuery.value = '';
});

async function exportUserOne(c) {
  try {
    const r = await exportCircuitFile(c);
    note(r?.canceled ? '已取消导出' : `已导出「${c.title}」`);
  } catch (e) {
    note(e.message);
  }
}

/** 导出当前筛选结果：一次选目录，全部写入 */
async function exportUserAll() {
  if (!userRows.value.length) return note('没有可导出的电路');
  try {
    const r = await exportCircuitFiles(userRows.value);
    if (r?.canceled) return note('已取消导出');
    const failed = Array.isArray(r?.failed) ? r.failed.length : 0;
    note(
      `已导出 ${r?.count ?? userRows.value.length} 条电路${r?.dir ? `到文件夹「${r.dir}」` : ''}${
        failed ? `，${failed} 条失败` : ''
      }`
    );
  } catch (e) {
    note(e.message);
  }
}

async function removeUserCircuit(c) {
  if (!window.confirm(`确认删除电路「${c.title}」？删除后可在「回收站」导出文件或恢复。`)) return;
  try {
    await api.deleteCircuit(c.id);
    note('已删除，可在「回收站」导出文件或恢复');
    await refresh();
    emit('reordered');
  } catch (e) {
    note(e.message);
  }
}

async function saveConfig() {
  try {
    const next = await api.updateConfig({
      db: { ...config.db, port: Number(config.db.port) },
      phpMyAdmin: { ...config.phpMyAdmin },
      server: { ...config.server, port: Number(config.server.port) },
      security: { ...config.security, sessionHours: Number(config.security.sessionHours) },
    });
    Object.assign(config, next);
    note('配置已保存；数据库参数变更会自动重建连接');
  } catch (e) {
    note(e.message);
  }
}
</script>

<template>
  <div class="admin-mask">
    <div class="admin-panel">
      <header>
        <div>
          <strong>管理后台</strong>
          <span>用户与管理员 · 管理员电路 · 普通用户电路 · 回收站 · 系统配置</span>
        </div>
        <button class="btn small" @click="emit('close')">关闭</button>
      </header>
      <div class="admin-tabs">
        <button v-for="t in TABS" :key="t[0]" :class="{ active: tab === t[0] }" @click="tab = t[0]">{{ t[1] }}</button>
      </div>
      <p v-if="message" class="admin-msg">{{ message }}</p>

      <div v-show="tab === 'users'" class="admin-body">
        <div class="admin-form">
          <input v-model="newUser.username" placeholder="账号" />
          <input v-model="newUser.password" placeholder="初始密码" />
          <input v-model="newUser.displayName" placeholder="姓名" />
          <input v-model="newUser.phone" placeholder="手机号" />
          <input v-model="newUser.college" placeholder="学院名称" />
          <button class="btn primary small" :disabled="busy" @click="addUser(newUser, 'user')">新增普通用户</button>
        </div>
        <table class="admin-table">
          <thead><tr><th>账号</th><th>姓名</th><th>手机号</th><th>学院</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="u in users" :key="u.id">
              <td><input v-model="u.username" /></td>
              <td><input v-model="u.displayName" /></td>
              <td><input v-model="u.phone" /></td>
              <td><input v-model="u.college" /></td>
              <td>{{ u.status === 'active' ? '启用' : '停用' }}</td>
              <td class="ops">
                <button class="btn small" @click="saveUser(u)">保存</button>
                <button class="btn small" @click="resetPassword(u)">重置密码</button>
                <button class="btn small danger" @click="removeUser(u)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-show="tab === 'admins'" class="admin-body">
        <div class="admin-form">
          <input v-model="newAdmin.username" placeholder="管理员账号" />
          <input v-model="newAdmin.password" placeholder="初始密码" />
          <input v-model="newAdmin.displayName" placeholder="姓名" />
          <button class="btn primary small" :disabled="busy" @click="addUser(newAdmin, 'admin')">新增管理员</button>
        </div>
        <table class="admin-table">
          <thead><tr><th>账号</th><th>姓名</th><th>手机号</th><th>学院</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="u in admins" :key="u.id">
              <td><input v-model="u.username" /></td>
              <td><input v-model="u.displayName" /></td>
              <td><input v-model="u.phone" /></td>
              <td><input v-model="u.college" /></td>
              <td>{{ u.status === 'active' ? '启用' : '停用' }}</td>
              <td class="ops">
                <button class="btn small" @click="saveUser(u)">保存</button>
                <button class="btn small" @click="resetPassword(u)">重置密码</button>
                <button class="btn small danger" @click="removeUser(u)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-show="tab === 'workbench' || tab === 'course'" class="admin-body">
        <div class="admin-filter">
          <strong>{{ domainTitle }}</strong>
          <span>只显示管理员的电路（官方电路 + 管理员自建）· 与{{ tab === 'workbench' ? '课程仿真' : '仿真工作台' }}完全独立</span>
          <span class="spacer" />
          <span class="admin-hint">普通用户的电路见「用户{{ tab === 'workbench' ? '工作台' : '课程' }}电路」</span>
        </div>
        <section
          v-for="g in GROUPS"
          :key="g.key"
          class="admin-group"
          :data-admin-group="`${tab}-${g.key}`"
        >
          <header class="admin-group-head">
            <span class="admin-group-icon">{{ g.icon }}</span>
            <span class="admin-group-name">{{ g.name }}</span>
            <span class="admin-group-count">{{ circuitGroups[g.key].length }} 个</span>
          </header>
          <table class="admin-table">
            <thead>
              <tr>
                <th class="col-idx">序号</th>
                <th>电路名称</th>
                <th>归属</th>
                <th>官方</th>
                <th>版本</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(c, i) in circuitGroups[g.key]" :key="c.id" :data-circuit-id="c.id">
                <td class="col-idx">{{ i + 1 }}</td>
                <td>
                  <span class="admin-title">{{ c.title }}</span>
                  <span v-if="isOfficialCircuit(c)" class="admin-tag official">官</span>
                  <span v-else class="admin-tag mine">我的</span>
                </td>
                <td>{{ ownerLabel(c) }}</td>
                <td>{{ c.official ? '是' : '否' }}</td>
                <td>v{{ c.version }}</td>
                <td class="ops">
                  <button
                    class="btn small"
                    data-op="up"
                    :disabled="!canMove(c, -1)"
                    title="在同队列内上移一位"
                    @click="moveCircuit(c, -1)"
                  >↑ 上移</button>
                  <button
                    class="btn small"
                    data-op="down"
                    :disabled="!canMove(c, 1)"
                    title="在同队列内下移一位"
                    @click="moveCircuit(c, 1)"
                  >↓ 下移</button>
                  <button class="btn small" @click="emit('edit-circuit', c.id)">编辑</button>
                  <button class="btn small" @click="toggleOfficial(c)">{{ c.official ? '取消官方' : '标记官方' }}</button>
                  <button class="btn small danger" @click="removeCircuit(c)">删除</button>
                </td>
              </tr>
              <tr v-if="!circuitGroups[g.key].length">
                <td class="col-empty" :colspan="6">该分组暂无电路</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <div v-show="isUserTab" class="admin-body">
        <div class="admin-filter">
          <strong>{{ userTabTitle }}</strong>
          <span>普通用户自建的电路；管理员的电路在「{{ userTabDomain === 'course' ? '课程电路' : '工作台电路' }}」页签</span>
          <span class="spacer" />
          <input
            v-model="userQuery"
            class="admin-search"
            type="search"
            placeholder="搜索名称 / 归属人 / 学院"
            data-user-search
          />
          <button class="btn small" :disabled="!userRows.length" data-op="export-all" @click="exportUserAll">导出全部</button>
          <button class="btn small" @click="refresh">刷新</button>
        </div>
        <table class="admin-table" data-user-table>
          <thead>
            <tr>
              <th class="col-idx">序号</th>
              <th>电路名称</th>
              <th>分类</th>
              <th>归属人</th>
              <th>学院</th>
              <th>更新时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(c, i) in userView.items" :key="c.id" :data-user-circuit-id="c.id">
              <td class="col-idx">{{ userView.start + i + 1 }}</td>
              <td>
                <span class="admin-title">{{ c.title }}</span>
                <span class="admin-tag mine">用户</span>
              </td>
              <td>{{ categoryName(c) }}</td>
              <td>{{ ownerLabel(c) }}</td>
              <td>{{ c.ownerCollege || '—' }}</td>
              <td>{{ formatTime(c.updatedAt) }}</td>
              <td class="ops">
                <button class="btn small" data-op="edit" @click="emit('edit-circuit', c.id)">编辑</button>
                <button class="btn small" data-op="export" @click="exportUserOne(c)">导出文件</button>
                <button class="btn small" data-op="official" @click="toggleOfficial(c)">标记官方</button>
                <button class="btn small danger" data-op="delete" @click="removeUserCircuit(c)">删除</button>
              </td>
            </tr>
            <tr v-if="!userView.total">
              <td class="col-empty" :colspan="7">{{ userQuery ? '没有匹配的电路' : '暂无普通用户电路' }}</td>
            </tr>
          </tbody>
        </table>
        <AdminPager
          v-if="userView.total"
          :page="userView.page"
          :size="userPager.size"
          :total="userView.total"
          @update:page="(p) => (userPager.page = p)"
          @update:size="(s) => (userPager.size = s)"
        />
      </div>

      <div v-show="tab === 'trash'" class="admin-body">
        <div class="admin-filter">
          <strong>回收站</strong>
          <span>课程仿真 / 仿真工作台 / 管理后台里删除的电路都会先进这里</span>
          <span class="spacer" />
          <input
            v-model="trashQuery"
            class="admin-search"
            type="search"
            placeholder="搜索名称 / 归属人 / 所属"
            data-trash-search
          />
          <button class="btn small" :disabled="!trashRows.length" data-op="export-all" @click="exportTrashAll">导出全部</button>
          <button class="btn small" @click="refresh">刷新</button>
        </div>
        <table class="admin-table">
          <thead>
            <tr>
              <th>电路名称</th>
              <th>所属</th>
              <th>分类</th>
              <th>归属</th>
              <th>删除时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in trashView.items" :key="c.id" :data-trash-id="c.id">
              <td>
                <span class="admin-title">{{ c.title }}</span>
                <span v-if="isOfficialCircuit(c)" class="admin-tag official">官</span>
                <span v-else class="admin-tag mine">我的</span>
              </td>
              <td>{{ trashDomainName(c) }}</td>
              <td>{{ categoryName(c) }}</td>
              <td>{{ ownerLabel(c) }}</td>
              <td>{{ formatTime(c.deletedAt || c.updatedAt) }}</td>
              <td class="ops">
                <button class="btn small" data-op="export" @click="exportTrashOne(c)">导出文件</button>
                <button class="btn small" data-op="restore" @click="restoreTrash(c)">恢复</button>
                <button class="btn small danger" data-op="purge" @click="purgeTrash(c)">彻底删除</button>
              </td>
            </tr>
            <tr v-if="!trashView.total">
              <td class="col-empty" :colspan="6">{{ trashQuery ? '没有匹配的电路' : '回收站为空' }}</td>
            </tr>
          </tbody>
        </table>
        <AdminPager
          v-if="trashView.total"
          :page="trashView.page"
          :size="trashPager.size"
          :total="trashView.total"
          @update:page="(p) => (trashPager.page = p)"
          @update:size="(s) => (trashPager.size = s)"
        />
      </div>

      <div v-show="tab === 'config'" class="admin-body config-body">
        <h4>数据库与服务</h4>
        <div class="config-grid">
          <label>数据库地址<input v-model="config.db.host" /></label>
          <label>端口<input v-model.number="config.db.port" type="number" /></label>
          <label>用户名<input v-model="config.db.user" /></label>
          <label>密码<input v-model="config.db.password" type="password" /></label>
          <label>数据库名<input v-model="config.db.database" /></label>
          <label>字符集<input v-model="config.db.charset" /></label>
          <label>服务端口<input v-model.number="config.server.port" type="number" /></label>
          <label>API 地址<input v-model="config.server.apiBase" /></label>
          <label>{{ config.server.accountLabel || '服务器账户' }}<input v-model="config.server.account" /></label>
          <label>账户备注<input v-model="config.server.remark" /></label>
        </div>
        <h4>phpMyAdmin</h4>
        <div class="config-grid">
          <label class="wide">地址<input v-model="config.phpMyAdmin.url" /></label>
          <label class="wide">备注<input v-model="config.phpMyAdmin.remark" /></label>
        </div>
        <h4>安全</h4>
        <div class="config-grid">
          <label>Cookie 名称<input v-model="config.security.cookieName" /></label>
          <label>会话有效期（小时）<input v-model.number="config.security.sessionHours" type="number" /></label>
        </div>
        <button class="btn primary small" :disabled="busy" @click="saveConfig">保存配置</button>
      </div>

      <!-- 重置密码：输入新密码 -->
      <div v-if="resetDialog" class="admin-modal-mask" @click.self="cancelReset">
        <div class="admin-modal" data-modal="reset-input">
          <h4>重置密码</h4>
          <p>为账号 <b>{{ resetDialog.user.username }}</b> 设置新密码（至少 4 位）</p>
          <input
            v-model="resetDialog.password"
            class="text-input"
            type="text"
            placeholder="请输入新密码"
            autofocus
            @keydown.enter="confirmReset"
          />
          <div class="admin-modal-actions">
            <button class="btn small" @click="cancelReset">取消</button>
            <button class="btn primary small" :disabled="resetBusy" @click="confirmReset">确认重置</button>
          </div>
        </div>
      </div>

      <!-- 重置成功：明确回显新密码 -->
      <div v-if="resetResult" class="admin-modal-mask" @click.self="resetResult = null">
        <div class="admin-modal" data-modal="reset-result">
          <h4>重置成功</h4>
          <p>账号 <b>{{ resetResult.username }}</b> 的密码已重置，密码为 <b class="pwd">{{ resetResult.password }}</b></p>
          <p class="hint">该账号原有登录状态已失效，请把新密码转告用户。</p>
          <div class="admin-modal-actions">
            <button class="btn primary small" @click="resetResult = null">知道了</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.admin-mask { position: fixed; inset: 0; z-index: 1900; background: rgba(18,32,54,.42); display: flex; align-items: center; justify-content: center; }
.admin-panel { width: min(1080px, calc(100vw - 40px)); height: min(760px, calc(100vh - 50px)); background: #fff; border: 1px solid var(--border); border-radius: 12px; display: flex; flex-direction: column; box-shadow: 0 24px 70px rgba(15,35,70,.25); }
.admin-panel header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.admin-panel header strong { font-size: 16px; margin-right: 12px; }
.admin-panel header span { font-size: 12px; color: var(--muted); }
.admin-tabs { display: flex; gap: 4px; padding: 0 14px; border-bottom: 1px solid var(--border); overflow-x: auto; }
.admin-tabs button { padding: 10px 16px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--ink-soft); cursor: pointer; font-size: 13px; white-space: nowrap; flex: 0 0 auto; }
.admin-tabs button.active { color: var(--accent); border-bottom-color: var(--accent); background: var(--accent-soft, #eef5ff); }
.admin-msg { margin: 8px 18px 0; font-size: 12px; color: var(--accent); }
.admin-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 18px; }
.admin-form { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.admin-form input, .admin-table input, .config-grid input { height: 30px; padding: 0 8px; border: 1px solid var(--border); border-radius: 6px; font-size: 12px; min-width: 0; }
.admin-filter { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; font-size: 12px; }
.admin-filter strong { font-size: 14px; }
.admin-filter span { color: var(--muted); }
.admin-filter .spacer { flex: 1; }
.admin-hint { font-size: 11.5px; }
.admin-search {
  height: 30px; padding: 0 8px; min-width: 190px;
  border: 1px solid var(--border); border-radius: 6px; font-size: 12px;
}
.admin-group { margin-bottom: 18px; }
.admin-group-head {
  display: flex; align-items: center; gap: 8px; margin-bottom: 6px;
  padding: 7px 10px; border-radius: 8px; border-left: 3px solid var(--accent);
  background: linear-gradient(90deg, #eaf2fd 0%, #f6f9fd 100%);
}
.admin-group-icon { font-size: 14px; }
.admin-group-name { font-size: 13px; font-weight: 800; color: var(--ink); }
.admin-group-count {
  font-size: 10.5px; font-weight: 700; color: var(--muted);
  background: #eef2f7; border-radius: 9px; padding: 1px 7px;
}
.admin-table .col-idx { width: 46px; color: var(--muted); text-align: center; }
.admin-table .col-empty { text-align: center; color: var(--muted); padding: 14px 0; }
.admin-title { font-weight: 600; }
.admin-tag {
  display: inline-block; margin-left: 6px; font-size: 10.5px; font-weight: 700;
  border-radius: 4px; padding: 1px 6px; vertical-align: middle;
}
.admin-tag.official { background: #eaf1fa; color: var(--accent); box-shadow: inset 0 0 0 1px #cfe0f6; }
.admin-tag.mine { background: #e6f6ec; color: var(--ok); box-shadow: inset 0 0 0 1px #c9ecd6; }
.admin-table .ops .btn[disabled] { opacity: .4; cursor: default; }
.admin-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.admin-table th, .admin-table td { border-bottom: 1px solid var(--border); padding: 7px 6px; text-align: left; }
.admin-table th { color: var(--muted); font-weight: 600; }
.admin-table td input { width: 100%; }
.admin-table .ops { white-space: nowrap; }
.admin-table .ops .btn { margin-right: 4px; }
.config-body h4 { font-size: 13px; margin: 4px 0 10px; }
.config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; margin-bottom: 16px; }
.config-grid label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-soft); }
.config-grid label.wide { grid-column: 1 / -1; }
.admin-modal-mask {
  position: fixed; inset: 0; z-index: 2000; background: rgba(18,32,54,.45);
  display: flex; align-items: center; justify-content: center;
}
.admin-modal {
  width: min(420px, calc(100vw - 48px)); background: #fff; border-radius: 12px;
  border: 1px solid var(--border); box-shadow: 0 20px 60px rgba(15,35,70,.28);
  padding: 18px 20px 16px; font-size: 13px; color: var(--ink);
}
.admin-modal h4 { margin: 0 0 8px; font-size: 15px; }
.admin-modal p { margin: 0 0 10px; line-height: 1.6; color: var(--ink-soft); }
.admin-modal p.hint { font-size: 12px; color: var(--muted); }
.admin-modal .pwd {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  background: #eef5ff; color: var(--accent); border-radius: 4px; padding: 1px 6px;
}
.admin-modal input.text-input {
  width: 100%; height: 34px; padding: 0 10px; border: 1px solid var(--border);
  border-radius: 6px; font-size: 13px; margin-bottom: 14px;
}
.admin-modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
</style>
