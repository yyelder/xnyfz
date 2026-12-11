/**
 * 生产版 Electron 真机：点动与连续混合电路验证（真实鼠标按住/松开）
 * ------------------------------------------------------------------
 * 电路由接口预先写入（id=verify-jog-circuit），这里只做「打开 → 运行 → 按住/松开 → 读状态面板」。
 * 判定依据是界面上的元件状态卡片（.state-card.on），与用户肉眼看到的一致。
 */
import { chromium } from 'playwright-core';

const CDP = process.env.CDP || 'http://127.0.0.1:9225';
const TITLE = process.env.TITLE || '点动与连续混合（验证）';
const browser = await chromium.connectOverCDP(CDP);
const ctx = browser.contexts()[0];
const page = ctx.pages().filter((p) => !p.url().startsWith('devtools://'))[0];
const log = (...a) => console.log(...a);
const check = (name, ok, extra = '') => log(`${ok ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);

/** 读取状态面板里 KM2 线圈是否得电，以及两只 SB3 的刀身角度 */
const state = () =>
  page.evaluate(() => {
    const cards = [...document.querySelectorAll('.state-card')].map((c) => ({
      label: c.querySelector('.label')?.textContent?.trim(),
      desc: c.querySelector('.desc')?.textContent?.trim(),
      on: c.classList.contains('on'),
    }));
    // 运行态侧栏按元件 id 列出全部元件，线圈得电时 desc 为「得电」
    const coil = cards.find((c) => c.label === 'KM2coil');
    const dev = (id) => {
      const g = document.querySelector(`.svg-host g.dev[data-dev="${id}"]`);
      const bc = g?.querySelector('.blade-contact');
      return {
        pressed: g?.querySelector('.button-actuator')?.getAttribute('data-pressed') === '1',
        angle: bc ? Number(bc.getAttribute('data-angle')) : null,
      };
    };
    return {
      coilOn: coil?.desc === '得电',
      coilDesc: coil ? `KM2coil=${coil.desc}` : '未找到线圈状态卡片',
      sb3no: dev('SB3no'),
      sb3nc: dev('SB3nc'),
      cards,
    };
  });

async function hold(devId, ms = 450) {
  const box = await page.locator(`.svg-host g.dev[data-dev="${devId}"]`).first().boundingBox();
  if (!box) throw new Error(`找不到元件 ${devId}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  const during = await state();
  await page.mouse.up();
  await page.waitForTimeout(400);
  const after = await state();
  return { during, after };
}

try {
  log('URL:', page.url().slice(0, 90));
  const closeAdmin = async () => {
    const b = page.locator('.admin-mask button:has-text("关闭")');
    if (await b.isVisible().catch(() => false)) { await b.first().click(); await page.waitForTimeout(300); }
  };
  await closeAdmin();

  const inEditor = await page.locator('.editor-shell').count();
  if (!inEditor) {
    const tab = page.locator('button:has-text("仿真工作台")').first();
    if (await tab.isVisible().catch(() => false)) { await tab.click(); await page.waitForTimeout(700); }
    await closeAdmin();
    await page.waitForSelector('.wb-card', { timeout: 15000 });
    const card = page.locator('.wb-card', { hasText: TITLE }).first();
    if (!(await card.count())) { log(`!! 工作台里没有找到「${TITLE}」`); process.exit(3); }
    await card.locator('.wb-card-title').first().click();
    await page.waitForSelector('.editor-shell', { timeout: 15000 });
  }
  const tut = page.locator('.tutorial-card');
  if (await tut.isVisible().catch(() => false)) {
    await page.locator('.tutorial-card .btn.primary').first().click();
    await page.waitForTimeout(300);
  }

  // 若上一轮已停在运行态，直接沿用；否则进入运行态
  const alreadyRunning = await page.locator('.editor-toolbar button:has-text("返回编辑"), .editor-toolbar button:has-text("停止")').count();
  if (!alreadyRunning) {
    await page.locator('.editor-toolbar button:has-text("运行仿真")').first().click();
    await page.waitForTimeout(600);
  }
  let s = await state();
  check('运行态初始：KM2 线圈失电', !s.coilOn, s.coilDesc);

  let r = await hold('SB3no');
  check('点动：按住 SB3 → KM2 得电', r.during.coilOn, r.during.coilDesc);
  check('点动：按住 SB3 → 同编号常闭断开', r.during.sb3nc.angle !== null && r.during.sb3nc.angle < 10, JSON.stringify(r.during.sb3nc));
  check('点动：松开 SB3 → KM2 立即失电（点动，不自锁）', !r.after.coilOn, `${r.after.coilDesc} ${JSON.stringify(r.after.sb3nc)}`);

  r = await hold('SB1');
  check('连续：按住 SB1 → KM2 得电', r.during.coilOn, r.during.coilDesc);
  check('连续：松开 SB1 → 自锁保持', r.after.coilOn, r.after.coilDesc);

  r = await hold('SB2');
  check('停止：按住 SB2 → KM2 失电', !r.during.coilOn, r.during.coilDesc);
  check('停止：松开 SB2 → 仍失电', !r.after.coilOn, r.after.coilDesc);

  r = await hold('SB1');
  check('混合：SB1 自锁运行中', r.after.coilOn, r.after.coilDesc);
  r = await hold('SB3nc');
  check('混合：按住 SB3（点常闭那只）→ 仍得电', r.during.coilOn, r.during.coilDesc);
  check('混合：松开 SB3 → 停车', !r.after.coilOn, r.after.coilDesc);
} finally {
  await browser.close();
}
