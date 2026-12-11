/**
 * 省常技电气仿真 — Electron 主进程
 * 启动：npm start（生产，加载 frontend/dist）
 * 开发：npm run dev（渲染层走 Vite 热更新）
 */
const { app, BrowserWindow, shell, Menu, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
// 桌面端把可修改配置写到用户数据目录，避免 Program Files 只读导致配置页保存失败
process.env.SCJ_CONFIG_DIR = path.join(app.getPath('userData'), 'server-config');
const { ResourceDb } = require('./service/resource-db');
const { registerResourceController } = require('./controller/resource.controller');
const { startServer } = require('../server/app');
const { getConfig } = require('../server/config/store');

const isDev = !!process.env.VITE_DEV_SERVER_URL;
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

/** 加载内置资源包（元件库 + 课程） */
function loadSeeds() {
  const packDir = path.join(__dirname, '..', 'resources', 'packs');
  const devicePack = JSON.parse(fs.readFileSync(path.join(packDir, 'device-types.json'), 'utf8'));
  const circuitDir = path.join(packDir, 'circuits');
  const circuits = fs
    .readdirSync(circuitDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(circuitDir, f), 'utf8')));
  return {
    // 把元件类型数量纳入种子版本：以后新增元件类型（如 terminal_node）即使
    // 忘记手动提升 version，种子键也会变化并触发 importBuiltin 重建内置资源。
    seedVersion: `${devicePack.version}#${circuits.length}#${devicePack.types.length}`,
    deviceTypes: devicePack.types,
    circuits,
  };
}

/**
 * 应用菜单：对齐网页端浏览器原生提供的常用操作（刷新 / 开发者工具 / 缩放 / 全屏）。
 * 避免与编辑器自身的 Ctrl+Z / Ctrl+Shift+Z 撤销快捷键冲突，这里不注册编辑类快捷键。
 */
function buildAppMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: (_i, win) => win?.reload() },
        { type: 'separator' },
        { label: '关闭窗口', accelerator: 'CmdOrCtrl+W', role: 'close' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', accelerator: 'F5', click: (_i, win) => win?.reload() },
        { label: '强制重新加载', accelerator: 'CmdOrCtrl+Shift+R', click: (_i, win) => win?.webContents.reloadIgnoringCache() },
        { type: 'separator' },
        { label: '放大', accelerator: 'CmdOrCtrl+Plus', role: 'zoomIn' },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', role: 'zoomOut' },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全屏', accelerator: 'F11', role: 'togglefullscreen' },
        { label: '开发者工具', accelerator: 'F12', click: (_i, win) => win?.webContents.toggleDevTools() },
      ],
    },
  ];
  if (process.platform === 'darwin') {
    template.unshift({ label: app.getName(), submenu: [{ label: '关于', role: 'about' }, { type: 'separator' }, { label: '退出', role: 'quit' }] });
  }
  return Menu.buildFromTemplate(template);
}

/** 应用图标（打包后位于 app.asar/build，已列入 electron-builder files 白名单） */
const APP_ICON = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1200,
    minHeight: 760,
    show: false,
    icon: APP_ICON,
    backgroundColor: '#e9eef5',
    title: '省常技电气仿真',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  // 外部链接交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    win.loadURL(DEV_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '..', 'frontend', 'dist', 'index.html'));
  }
  return win;
}

/* ------------------------------------------------------------ 数据库服务与命令行登录 */
let sessionToken = '';
let sessionUser = null;
let apiBase = `http://127.0.0.1:${Number(getConfig().server.port) || 3001}`;

/** 解析 -u/--user 与 -p/--password；支持 `.\省常技电气仿真.exe -u 00852 -p 00852` */
function readCliCredentials(argv) {
  const out = { username: '', password: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] || '');
    const next = () => (i + 1 < argv.length ? String(argv[i + 1] || '') : '');
    if (a === '-u' || a === '--user') { out.username = next(); i += 1; }
    else if (a === '-p' || a === '--password') { out.password = next(); i += 1; }
  }
  return out;
}

async function ensureApi() {
  apiBase = `http://127.0.0.1:${Number(getConfig().server.port) || 3001}`;
  try {
    const resp = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (resp.ok) return;
  } catch { /* 未启动则在本进程内拉起 */ }
  await startServer();
}

async function loginByCli({ username, password }) {
  if (!username || !password) return;
  // 单一登录入口：角色由服务端判定，管理员凭同一组账号即可进入管理后台
  try {
    const resp = await fetch(`${apiBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, system: 'simulation' }),
    });
    const data = await resp.json();
    if (resp.ok && data?.ok) {
      sessionToken = data.token;
      sessionUser = data.user;
      return;
    }
  } catch { /* 后端不可用时给出下方提示 */ }
  dialog.showMessageBoxSync({
    type: 'warning',
    title: '命令行登录失败',
    message: `账号 ${username} 的命令行登录未成功，请在登录界面手动输入账号密码。`,
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(buildAppMenu());

  await ensureApi();
  await loginByCli(readCliCredentials(process.argv));

  // 暴露给渲染进程的基址带 /api，与前端 request() 的拼接约定保持一致
  ipcMain.handle('auth:getSession', () => ({ token: sessionToken, user: sessionUser, apiBase: `${apiBase}/api` }));
  ipcMain.handle('auth:saveSession', (_e, payload) => {
    sessionToken = payload?.token || '';
    sessionUser = payload?.user || null;
    return true;
  });

  // 初始化独立资源库（位于用户数据目录，不随代码覆盖丢失）
  const db = new ResourceDb({
    file: path.join(app.getPath('userData'), 'scj-resource-db.json'),
    seeds: loadSeeds(),
  });
  db.init();
  registerResourceController(db);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
