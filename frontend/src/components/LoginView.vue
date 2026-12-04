<script setup>
import { ref } from 'vue';
import { login } from '../auth.js';

const emit = defineEmits(['logged-in']);
const username = ref('');
const password = ref('');
const busy = ref(false);
const error = ref('');

async function submit() {
  error.value = '';
  if (!username.value.trim() || !password.value) {
    error.value = '请输入账号和密码';
    return;
  }
  busy.value = true;
  try {
    const user = await login(username.value.trim(), password.value);
    emit('logged-in', user);
  } catch (e) {
    error.value = e.message || '登录失败';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login-mask">
    <div class="login-card">
      <div class="login-head">
        <div class="login-logo">⚡ 省常技电气仿真</div>
        <span class="login-scene">电工 · 电力拖动交互式仿真教学平台</span>
      </div>
      <h2 class="login-title">账号登录</h2>
      <p class="login-tip">管理员与普通用户使用同一入口，登录后按角色自动进入对应界面</p>
      <form class="login-form" @submit.prevent="submit">
        <label>账号<input v-model="username" autocomplete="username" placeholder="请输入账号" /></label>
        <label>密码<input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" /></label>
        <p v-if="error" class="login-error">{{ error }}</p>
        <button class="btn primary login-submit" :disabled="busy" type="submit">{{ busy ? '登录中…' : '登录' }}</button>
      </form>
      <p class="login-foot">初始管理员账号 00852 / 00852 · 忘记密码请联系管理员重置</p>
    </div>
  </div>
</template>

<style scoped>
.login-mask {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #14283f 0%, #1d3f63 55%, #0e1c2e 100%);
}
.login-card {
  width: 430px;
  max-width: calc(100vw - 32px);
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 24px 70px rgba(15, 35, 70, 0.24);
  padding: 26px 28px 20px;
}
.login-head { display: flex; flex-direction: column; gap: 6px; }
.login-logo { font-size: 20px; font-weight: 800; color: var(--accent); }
.login-scene { font-size: 12px; color: var(--muted); }
.login-title { font-size: 18px; margin: 22px 0 6px; color: var(--ink); }
.login-tip { margin: 0 0 16px; color: var(--ink-soft); font-size: 12px; line-height: 1.6; }
.login-form { display: flex; flex-direction: column; gap: 12px; }
.login-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--ink-soft); }
.login-form input {
  height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  font-size: 14px;
  outline: none;
}
.login-form input:focus { border-color: var(--accent); }
.login-error { margin: 0; color: var(--danger); font-size: 12px; }
.login-submit { height: 42px; margin-top: 4px; }
.login-foot { margin: 16px 0 0; font-size: 11px; color: var(--muted); text-align: center; }
</style>
