<script setup>
import { reactive, ref } from 'vue';
import { user, updateProfile, changePassword } from '../auth.js';

const emit = defineEmits(['close', 'relogin']);
const form = reactive({
  displayName: user.value?.displayName || '',
  avatar: user.value?.avatar || '',
  phone: user.value?.phone || '',
  college: user.value?.college || '',
});
const oldPassword = ref('');
const newPassword = ref('');
const message = ref('');
const busy = ref(false);

function note(t) {
  message.value = t;
}

async function saveProfile() {
  busy.value = true;
  try {
    await updateProfile({ ...form });
    note('个人资料已保存');
  } catch (e) {
    note(e.message);
  } finally {
    busy.value = false;
  }
}

async function savePassword() {
  if (!oldPassword.value || !newPassword.value) return note('请填写原密码和新密码');
  busy.value = true;
  try {
    await changePassword(oldPassword.value, newPassword.value);
    emit('relogin');
  } catch (e) {
    note(e.message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="profile-mask">
    <div class="profile-card">
      <header><strong>个人资料</strong><button class="btn ghost small" @click="emit('close')">关闭</button></header>
      <p class="hint">账号 {{ user?.username }} · {{ user?.role === 'admin' ? '管理员' : '普通用户' }}</p>
      <div class="profile-grid">
        <label>姓名<input v-model="form.displayName" /></label>
        <label>手机号<input v-model="form.phone" /></label>
        <label>学院名称<input v-model="form.college" /></label>
        <label class="wide">头像地址或图片数据<input v-model="form.avatar" placeholder="https://... 或 data:image/..." /></label>
      </div>
      <div v-if="form.avatar" class="avatar-preview"><img :src="form.avatar" alt="头像预览" /></div>
      <button class="btn primary small" :disabled="busy" @click="saveProfile">保存资料</button>
      <hr />
      <h4>修改密码</h4>
      <div class="profile-grid">
        <label>原密码<input v-model="oldPassword" type="password" /></label>
        <label>新密码<input v-model="newPassword" type="password" /></label>
      </div>
      <button class="btn small" :disabled="busy" @click="savePassword">修改密码（需重新登录）</button>
      <p v-if="message" class="msg">{{ message }}</p>
    </div>
  </div>
</template>

<style scoped>
.profile-mask { position: fixed; inset: 0; z-index: 1850; background: rgba(18,32,54,.42); display: flex; align-items: center; justify-content: center; }
.profile-card { width: min(520px, calc(100vw - 32px)); max-height: calc(100vh - 60px); overflow: auto; background: #fff; border: 1px solid var(--border); border-radius: 12px; padding: 18px 20px; box-shadow: 0 24px 70px rgba(15,35,70,.25); }
.profile-card header { display: flex; justify-content: space-between; align-items: center; }
.hint { font-size: 12px; color: var(--muted); }
.profile-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; margin: 12px 0; }
.profile-grid label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-soft); }
.profile-grid label.wide { grid-column: 1 / -1; }
.profile-grid input { height: 32px; padding: 0 9px; border: 1px solid var(--border); border-radius: 6px; font-size: 13px; }
.avatar-preview img { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; border: 1px solid var(--border); }
hr { border: 0; border-top: 1px solid var(--border); margin: 16px 0 12px; }
h4 { font-size: 13px; margin: 0 0 8px; }
.msg { font-size: 12px; color: var(--accent); }
</style>
