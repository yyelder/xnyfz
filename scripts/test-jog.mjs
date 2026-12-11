/**
 * 点动与连续混合电路（复合按钮）诊断
 * ------------------------------------------------------------------
 * 电路结构（与教学原理图一致）：
 *   L → FR1(常闭) → SB2(停止, 常闭) → 节点 P
 *   P → SB1(连续启动, 常开) → Q
 *   P → SB3(点动, 常开)     → Q
 *   P → SB3(点动, 常闭) → KM2(自锁常开) → Q
 *   Q → KM2 线圈 A1，A2 → N
 *
 * 期望：
 *   - 按 SB1：KM2 得电并经 SB3 常闭 + KM2 自锁保持 → 连续运行
 *   - 按 SB3：KM2 得电；松开 SB3 → KM2 失电 → 点动（不能自锁）
 */
import fs from 'node:fs';
import { SimulationEngine } from '../shared/engine/index.js';

const deviceTypes = JSON.parse(
  fs.readFileSync(new URL('../resources/packs/device-types.json', import.meta.url), 'utf8')
).types;

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? ' — ' + extra : ''}`);
  if (ok) pass += 1;
  else fail += 1;
};

function buildCircuit() {
  return {
    title: '点动与连续混合',
    supply: { system: '1ph', voltage: 220 },
    devices: [
      { id: 'FR1', type: 'fr_nc', label: 'FR1', props: {} },
      { id: 'SB2', type: 'sb_nc', label: 'SB2', props: {} },
      { id: 'SB1', type: 'sb_no', label: 'SB1', props: {} },
      { id: 'SB3no', type: 'sb_no', label: 'SB3', props: {} },
      { id: 'SB3nc', type: 'sb_nc', label: 'SB3', props: {} },
      { id: 'KM2aux', type: 'km_no', label: 'KM2', props: {} },
      { id: 'KM2coil', type: 'km_coil', label: 'KM2', props: {} },
    ],
    nets: [
      { id: 'L', phase: 'L', pins: [['FR1', '1']] },
      { id: 'n1', pins: [['FR1', '2'], ['SB2', '1']] },
      { id: 'P', pins: [['SB2', '2'], ['SB1', '1'], ['SB3no', '1'], ['SB3nc', '1']] },
      { id: 'R', pins: [['SB3nc', '2'], ['KM2aux', '1']] },
      { id: 'Q', pins: [['SB1', '2'], ['SB3no', '2'], ['KM2aux', '2'], ['KM2coil', 'A1']] },
      { id: 'N', phase: 'N', pins: [['KM2coil', 'A2']] },
    ],
  };
}

const energized = (s) => !!s.loads.KM2coil?.energized;

/* ---- 1. 连续：按 SB1 → 自锁保持 ---- */
{
  const e = new SimulationEngine({ deviceTypes, circuit: buildCircuit() });
  let s = e.compute(Date.now());
  check('初始：KM2 线圈未得电', !energized(s));
  e.press('SB1', true);
  s = e.compute(Date.now());
  check('连续：按下 SB1 → KM2 得电', energized(s));
  e.press('SB1', false);
  s = e.compute(Date.now());
  check('连续：松开 SB1 → 自锁保持（KM2 仍得电）', energized(s));
  // 停止
  e.press('SB2', true);
  s = e.compute(Date.now());
  check('连续：按下 SB2 停止 → KM2 失电', !energized(s));
  e.press('SB2', false);
  s = e.compute(Date.now());
  check('连续：松开 SB2 → 仍失电（不自启动）', !energized(s));
}

/* ---- 2. 点动：按 SB3 → 得电；松开 → 必须失电 ---- */
{
  const e = new SimulationEngine({ deviceTypes, circuit: buildCircuit() });
  let s = e.compute(Date.now());
  e.press('SB3no', true);
  s = e.compute(Date.now());
  check('点动：按下 SB3 → KM2 得电', energized(s));
  check('点动：按下 SB3 → 同编号常闭断开', !s.devices.SB3nc?.closed);
  e.press('SB3no', false);
  s = e.compute(Date.now());
  check('点动：松开 SB3 → KM2 立即失电（点动，不自锁）', !energized(s), `energized=${energized(s)}`);
  check('点动：松开 SB3 → 自锁触点 KM2 断开', !s.devices.KM2aux?.closed);
}

/* ---- 3. 连续运行中切点动：按 SB3 → 保持得电；松开 → 停 ---- */
{
  const e = new SimulationEngine({ deviceTypes, circuit: buildCircuit() });
  e.press('SB1', true);
  e.compute(Date.now());
  e.press('SB1', false);
  let s = e.compute(Date.now());
  check('混合：SB1 自锁运行中', energized(s));
  e.press('SB3no', true);
  s = e.compute(Date.now());
  check('混合：按下 SB3 → 仍得电（点动接管）', energized(s));
  e.press('SB3no', false);
  s = e.compute(Date.now());
  check('混合：松开 SB3 → 失电（自锁已被 SB3 常闭切断）', !energized(s), `energized=${energized(s)}`);
}

/* ---- 4. 点击的是常闭那只，同样应点动 ---- */
{
  const e = new SimulationEngine({ deviceTypes, circuit: buildCircuit() });
  e.press('SB3nc', true);
  let s = e.compute(Date.now());
  check('点动（点常闭那只）：按下 → KM2 得电', energized(s));
  e.press('SB3nc', false);
  s = e.compute(Date.now());
  check('点动（点常闭那只）：松开 → KM2 失电', !energized(s), `energized=${energized(s)}`);
}

console.log(`\n=== 点动/连续诊断：${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
