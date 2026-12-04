<script setup>
import { ref, reactive, computed, onMounted } from 'vue';
import { api, user } from '../auth.js';
import { isOfficialCircuit, moveWithinTier, splitTiers } from '../../../shared/ordering.js';

const emit = defineEmits(['close', 'edit-circuit', 'reordered']);
const tab = ref('users');
const busy = ref(false);
const message = ref('');
const users = ref([]);
const admins = ref([]);
const circuits = ref([]);
const config = reactive({ db: {}, phpMyAdmin: {}, server: {}, security: {} });

const newUser = reactive({ username: '', password: '123456', role: 'user', displayName: '', phone: '', college: '' });
const newAdmin = reactive({ username: '', password: '00852', role: 'admin', displayName: '', phone: '', college: '' });

const TABS = [
  ['users', '用户管理'],
  ['admins', '管理员账户'],
  ['workbench', '工作台电路'],
  ['course', '课程电路'],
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
    users.value = await api.listUsers();
    admins.value = await api.listAdmins();
    circuits.value = await api.listAllCircuits();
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
 * 当前域下的电路按「照明 / 电力拖动」拆成两组，组内官方电路在前、我的电路在后。
 * 组内顺序取服务端 order（管理后台的排序结果对所有用户生效）。
 */
const circuitGroups = computed(() => {
  const groups = { lighting: [], drive: [] };
  for (const c of circuits.value) {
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

async function resetPassword(u) {
  if (u.id === user.value?.id) return note('修改自己的密码请使用「个人资料」');
  const next = window.prompt(`为账号 ${u.username} 设置新密码（至少 4 位）：`, '');
  if (next === null) return;
  const password = next.trim();
  if (password.length < 4) return note('新密码至少 4 位');
  try {
    await api.resetUserPassword(u.id, password);
    note(`已重置 ${u.username} 的密码，该账号原有登录状态已失效`);
  } catch (e) {
    note(e.message);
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
  if (!window.confirm(`确认删除电路「${c.title}」？`)) return;
  try {
    await api.deleteCircuit(c.id);
    note('已删除');
    await refresh();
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
          <span>用户与管理员 · 工作台电路 · 课程电路 · 系统配置</span>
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
          <span>与{{ tab === 'workbench' ? '课程仿真' : '仿真工作台' }}完全独立 · 官方电路更新自动同步</span>
          <span class="spacer" />
          <span class="admin-hint">↑ ↓ 在各自队列内排序：官方电路在前、用户电路在后</span>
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
                <td>{{ c.ownerId || '系统（全体用户）' }}</td>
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
    </div>
  </div>
</template>

<style scoped>
.admin-mask { position: fixed; inset: 0; z-index: 1900; background: rgba(18,32,54,.42); display: flex; align-items: center; justify-content: center; }
.admin-panel { width: min(1080px, calc(100vw - 40px)); height: min(760px, calc(100vh - 50px)); background: #fff; border: 1px solid var(--border); border-radius: 12px; display: flex; flex-direction: column; box-shadow: 0 24px 70px rgba(15,35,70,.25); }
.admin-panel header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--border); }
.admin-panel header strong { font-size: 16px; margin-right: 12px; }
.admin-panel header span { font-size: 12px; color: var(--muted); }
.admin-tabs { display: flex; gap: 4px; padding: 0 14px; border-bottom: 1px solid var(--border); }
.admin-tabs button { padding: 10px 16px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--ink-soft); cursor: pointer; font-size: 13px; }
.admin-tabs button.active { color: var(--accent); border-bottom-color: var(--accent); background: var(--accent-soft, #eef5ff); }
.admin-msg { margin: 8px 18px 0; font-size: 12px; color: var(--accent); }
.admin-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 18px; }
.admin-form { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.admin-form input, .admin-table input, .config-grid input { height: 30px; padding: 0 8px; border: 1px solid var(--border); border-radius: 6px; font-size: 12px; min-width: 0; }
.admin-filter { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; font-size: 12px; }
.admin-filter strong { font-size: 14px; }
.admin-filter span { color: var(--muted); }
.admin-filter .spacer { flex: 1; }
.admin-hint { font-size: 11.5px; }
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
</style>
