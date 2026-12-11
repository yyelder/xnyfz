/**
 * 行程开关联动诊断
 * ------------------------------------------------------------------
 * 需求：行程开关功能上和复合按钮一样 —— 名称（编号）一样，常开、常闭就形成联动。
 *
 * 1. 同编号 sq_no + sq_nc：压下任一只 → 常开闭合 / 常闭断开；再点一次 → 复原
 * 2. 快照里两只的 state / closed 同步（符号渲染联动）
 * 3. sq_comp 单只：先断后合（压下那一拍全断，下一拍常开才闭合）
 * 4. 不同编号互不联动
 * 5. 复合行程开关做点动：松开后不得被旧的自锁回路重新搭上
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
  ok ? pass++ : fail++;
};

/* ---- 1. 同编号常开 + 常闭：联动 ---- */
{
  const e = new SimulationEngine({
    deviceTypes,
    circuit: {
      supply: { system: '1ph', voltage: 220 },
      devices: [
        { id: 'no', type: 'sq_no', label: 'SQ1', props: {} },
        { id: 'nc', type: 'sq_nc', label: 'SQ1', props: {} },
      ],
      nets: [],
    },
  });
  let s = e.compute(Date.now());
  check('未压下：常开断 / 常闭通', !s.devices.no?.closed && !!s.devices.nc?.closed);
  check('未压下：两只 actuated 均为 false', !s.devices.no?.actuated && !s.devices.nc?.actuated);

  e.toggle('no'); // 点常开那只
  s = e.compute(Date.now());
  check('压下（点常开那只）：常开闭合 / 常闭断开', !!s.devices.no?.closed && !s.devices.nc?.closed,
    JSON.stringify({ no: s.devices.no?.closed, nc: s.devices.nc?.closed }));
  check('压下：两只 actuated 均为 true（渲染联动）', !!s.devices.no?.actuated && !!s.devices.nc?.actuated);
  check('压下：常闭那只 state 变为 open', s.devices.nc?.state === 'open', String(s.devices.nc?.state));

  e.toggle('nc'); // 再点常闭那只 → 整组松开
  s = e.compute(Date.now());
  check('松开（点常闭那只）：两只一起复原', !s.devices.no?.closed && !!s.devices.nc?.closed);
  check('松开：两只 actuated 均复位', !s.devices.no?.actuated && !s.devices.nc?.actuated);
}

/* ---- 2. setState 同样整组联动 ---- */
{
  const e = new SimulationEngine({
    deviceTypes,
    circuit: {
      supply: { system: '1ph', voltage: 220 },
      devices: [
        { id: 'no', type: 'sq_no', label: 'SQ2', props: {} },
        { id: 'nc', type: 'sq_nc', label: 'SQ2', props: {} },
      ],
      nets: [],
    },
  });
  e.setState('nc', 'open'); // 常闭型 open = 压下
  let s = e.compute(Date.now());
  check('setState(常闭, open)：整组压下', !!s.devices.no?.closed && !s.devices.nc?.closed);
  e.setState('no', 'open'); // 常开型 open = 松开
  s = e.compute(Date.now());
  check('setState(常开, open)：整组松开', !s.devices.no?.closed && !!s.devices.nc?.closed);
}

/* ---- 3. 复合行程开关 sq_comp：先断后合 ---- */
{
  const dev = { id: 'SQX', type: 'sq_comp', label: 'SQ3', props: {} };
  const e = new SimulationEngine({
    deviceTypes,
    circuit: { supply: { system: '1ph', voltage: 220 }, devices: [dev], nets: [] },
  });
  const type = deviceTypes.find((t) => t.id === 'sq_comp');
  const has = (pairs, pair) => pairs.some((p) => p[0] === pair[0] && p[1] === pair[1]);

  let pairs = e.conductionPairs(dev, type, e.groups, e.timerDone || {});
  check('sq_comp 未压下：常闭 11-12 通 / 常开 23-24 断', has(pairs, ['11', '12']) && !has(pairs, ['23', '24']), JSON.stringify(pairs));

  e.toggle('SQX');
  pairs = e.conductionPairs(dev, type, e.groups, e.timerDone || {});
  check('sq_comp 压下瞬间（先断后合）：两组全断', pairs.length === 0, JSON.stringify(pairs));

  e.compute(Date.now());
  pairs = e.conductionPairs(dev, type, e.groups, e.timerDone || {});
  check('sq_comp 压下后：常开 23-24 闭合 / 常闭 11-12 断开', has(pairs, ['23', '24']) && !has(pairs, ['11', '12']), JSON.stringify(pairs));
}

/* ---- 4. 不同编号互不联动 ---- */
{
  const e = new SimulationEngine({
    deviceTypes,
    circuit: {
      supply: { system: '1ph', voltage: 220 },
      devices: [
        { id: 'a', type: 'sq_no', label: 'SQ1', props: {} },
        { id: 'b', type: 'sq_nc', label: 'SQ2', props: {} },
      ],
      nets: [],
    },
  });
  e.toggle('a');
  const s = e.compute(Date.now());
  check('不同编号：压下 SQ1 不影响 SQ2', !!s.devices.a?.closed && !!s.devices.b?.closed);
}

/* ---- 5. 复合行程开关做点动：松开不得重新自锁 ---- */
{
  const circuit = {
    supply: { system: '1ph', voltage: 220 },
    devices: [
      { id: 'FR1', type: 'fr_nc', label: 'FR1', props: {} },
      { id: 'SB2', type: 'sb_nc', label: 'SB2', props: {} },
      { id: 'SB1', type: 'sb_no', label: 'SB1', props: {} },
      { id: 'SQno', type: 'sq_no', label: 'SQ1', props: {} },
      { id: 'SQnc', type: 'sq_nc', label: 'SQ1', props: {} },
      { id: 'KM2aux', type: 'km_no', label: 'KM2', props: {} },
      { id: 'KM2coil', type: 'km_coil', label: 'KM2', props: {} },
    ],
    nets: [
      { id: 'L', phase: 'L', pins: [['FR1', '1']] },
      { id: 'n1', pins: [['FR1', '2'], ['SB2', '1']] },
      { id: 'P', pins: [['SB2', '2'], ['SB1', '1'], ['SQno', '1'], ['SQnc', '1']] },
      { id: 'R', pins: [['SQnc', '2'], ['KM2aux', '1']] },
      { id: 'Q', pins: [['SB1', '2'], ['SQno', '2'], ['KM2aux', '2'], ['KM2coil', 'A1']] },
      { id: 'N', phase: 'N', pins: [['KM2coil', 'A2']] },
    ],
  };
  const e = new SimulationEngine({ deviceTypes, circuit });
  const energized = (s) => !!s.loads.KM2coil?.energized;

  e.press('SB1', true);
  e.compute(Date.now());
  e.press('SB1', false);
  let s = e.compute(Date.now());
  check('连续：SB1 自锁运行中', energized(s));

  e.toggle('SQno'); // 撞块压下
  s = e.compute(Date.now());
  check('行程开关压下：KM2 仍得电（点动接管）', energized(s));
  check('行程开关压下：同编号常闭断开', !s.devices.SQnc?.closed);

  e.toggle('SQno'); // 撞块松开
  s = e.compute(Date.now());
  check('行程开关松开：KM2 立即失电（不自锁）', !energized(s), `energized=${energized(s)}`);
}

console.log(`\n=== 行程开关联动诊断：${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
