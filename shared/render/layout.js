/**
 * 几何布局：引脚世界坐标、导线（网络）走线、接点判定。
 * 纯计算，无 DOM 依赖，可在 Node 中直接调用（用于离线渲染校验）。
 */

const DIR_VEC = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

/** 旋转方向向量 */
function rotateDir(dir, deg) {
  const v = DIR_VEC[dir] || [0, 1];
  const rad = ((deg || 0) * Math.PI) / 180;
  const cx = Math.cos(rad);
  const sx = Math.sin(rad);
  const x = v[0] * cx - v[1] * sx;
  const y = v[0] * sx + v[1] * cx;
  // 吸附回四方向
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'right' : 'left';
  return y > 0 ? 'down' : 'up';
}

/** 引脚世界坐标 */
export function pinWorld(dev, type, pinId) {
  const pin = (type?.pins || []).find((p) => p.id === pinId);
  if (!pin) return null;
  const rad = ((dev.rot || 0) * Math.PI) / 180;
  const cx = Math.cos(rad);
  const sx = Math.sin(rad);
  return {
    x: dev.x + pin.x * cx - pin.y * sx,
    y: dev.y + pin.x * sx + pin.y * cx,
    dir: rotateDir(pin.dir || 'down', dev.rot || 0),
  };
}

/**
 * 元件包围盒（局部坐标）：默认取引脚范围；
 * 符号本体比引脚更宽/更高时（如热继电器热元件的整体框），由 type.bbox 显式给出，
 * 这样选中虚线框、框选命中与标号位置都能贴住真实图形。
 */
export function typeBounds(type) {
  const bb = type?.bbox;
  if (bb && [bb.minX, bb.maxX, bb.minY, bb.maxY].every((v) => Number.isFinite(v))) {
    return { minX: bb.minX, maxX: bb.maxX, minY: bb.minY, maxY: bb.maxY };
  }
  const pins = type?.pins || [];
  if (!pins.length) return { minX: -20, maxX: 20, minY: -20, maxY: 20 };
  const xs = pins.map((p) => p.x);
  const ys = pins.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

const seg = (x1, y1, x2, y2) => ({ x1, y1, x2, y2 });
const isHoriz = (s) => Math.abs(s.y1 - s.y2) < 0.6;
const isVert = (s) => Math.abs(s.x1 - s.x2) < 0.6;
/** 接点检测容差（px）：手工走线吸附/取整后连接点常有 1~3px 偏差，放宽以正确显示实心节点 */
const JD_TOL = 3;

/** 点到线段距离（用于检测一根导线的端点是否落在另一根导线中段，形成 T 接实心节点） */
function distPointToSeg(px, py, s) {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - s.x1) * dx + (py - s.y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (s.x1 + t * dx), py - (s.y1 + t * dy));
}
/** 点是否严格落在线段内部（排除两端点，避免把普通折角误判为 T 接） */
function pointInsideSeg(px, py, s) {
  const onLine = distPointToSeg(px, py, s) < JD_TOL;
  const atEnd =
    (Math.abs(px - s.x1) < JD_TOL && Math.abs(py - s.y1) < JD_TOL) ||
    (Math.abs(px - s.x2) < JD_TOL && Math.abs(py - s.y2) < JD_TOL);
  return onLine && !atEnd;
}

function polylineToSegments(points) {
  const out = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    if (x1 === x2 && y1 === y2) continue;
    out.push(seg(x1, y1, x2, y2));
  }
  return out;
}

/**
 * 自动走线：把同一网络上的引脚用正交线段连接
 */
export function autoRoute(pins) {
  const lines = [];
  const junctions = [];
  if (!pins.length) return { lines, junctions };
  if (pins.length === 1) return { lines, junctions };

  const xs = pins.map((p) => p.x);
  const ys = pins.map((p) => p.y);
  const xSpread = Math.max(...xs) - Math.min(...xs);
  const ySpread = Math.max(...ys) - Math.min(...ys);

  // 全部共线：直接一根
  if (xSpread < 0.6) {
    lines.push(seg(xs[0], Math.min(...ys), xs[0], Math.max(...ys)));
    return { lines, junctions };
  }
  if (ySpread < 0.6) {
    lines.push(seg(Math.min(...xs), ys[0], Math.max(...xs), ys[0]));
    return { lines, junctions };
  }

  // 两点：按引脚方向走 Z 形
  if (pins.length === 2) {
    const [a, b] = pins;
    const aVert = a.dir === 'up' || a.dir === 'down';
    const bVert = b.dir === 'up' || b.dir === 'down';
    if (aVert && bVert) {
      const midY = (a.y + b.y) / 2;
      lines.push(seg(a.x, a.y, a.x, midY));
      lines.push(seg(a.x, midY, b.x, midY));
      lines.push(seg(b.x, midY, b.x, b.y));
      junctions.push({ x: a.x, y: midY }, { x: b.x, y: midY });
    } else if (!aVert && !bVert) {
      const midX = (a.x + b.x) / 2;
      lines.push(seg(a.x, a.y, midX, a.y));
      lines.push(seg(midX, a.y, midX, b.y));
      lines.push(seg(midX, b.y, b.x, b.y));
      junctions.push({ x: midX, y: a.y }, { x: midX, y: b.y });
    } else {
      const v = aVert ? a : b;
      const h = aVert ? b : a;
      lines.push(seg(v.x, v.y, v.x, h.y));
      lines.push(seg(v.x, h.y, h.x, h.y));
      junctions.push({ x: v.x, y: h.y });
    }
    return { lines, junctions };
  }

  // 多点：拉一条主干（总线），引脚垂直下引
  if (xSpread >= ySpread) {
    const trunkY = Math.round(ys.reduce((s, v) => s + v, 0) / ys.length);
    const sorted = [...xs].sort((a, b) => a - b);
    lines.push(seg(sorted[0], trunkY, sorted[sorted.length - 1], trunkY));
    for (const p of pins) {
      if (Math.abs(p.y - trunkY) < 0.6) continue;
      lines.push(seg(p.x, p.y, p.x, trunkY));
      junctions.push({ x: p.x, y: trunkY });
    }
  } else {
    const trunkX = Math.round(xs.reduce((s, v) => s + v, 0) / xs.length);
    const sorted = [...ys].sort((a, b) => a - b);
    lines.push(seg(trunkX, sorted[0], trunkX, sorted[sorted.length - 1]));
    for (const p of pins) {
      if (Math.abs(p.x - trunkX) < 0.6) continue;
      lines.push(seg(p.x, p.y, trunkX, p.y));
      junctions.push({ x: trunkX, y: p.y });
    }
  }
  return { lines, junctions };
}

/**
 * 把引脚接到已有的几何（母线）上：垂直（或水平）引 Stub
 */
function attachPin(pin, lines, junctions) {
  let best = null;
  for (const s of lines) {
    if (isHoriz(s)) {
      const x1 = Math.min(s.x1, s.x2);
      const x2 = Math.max(s.x1, s.x2);
      const cx = Math.min(Math.max(pin.x, x1), x2);
      const dist = Math.abs(pin.y - s.y1) + Math.abs(pin.x - cx) * 0.25;
      if (!best || dist < best.dist) best = { s, dist, kind: 'h', footX: cx, footY: s.y1, x1, x2 };
    } else if (isVert(s)) {
      const y1 = Math.min(s.y1, s.y2);
      const y2 = Math.max(s.y1, s.y2);
      const cy = Math.min(Math.max(pin.y, y1), y2);
      const dist = Math.abs(pin.x - s.x1) + Math.abs(pin.y - cy) * 0.25;
      if (!best || dist < best.dist) best = { s, dist, kind: 'v', footX: s.x1, footY: cy, y1, y2 };
    }
  }
  if (!best) return;

  if (best.kind === 'h') {
    // 母线延长到引脚 x
    if (pin.x < best.x1) {
      best.s.x1 = pin.x;
      if (best.s.x1 === best.s.x2) best.s.y2 = best.s.y1;
    }
    if (pin.x > best.x2) {
      best.s.x2 = pin.x;
    }
    if (Math.abs(pin.y - best.footY) > 0.6) {
      lines.push(seg(pin.x, pin.y, pin.x, best.footY));
    }
    junctions.push({ x: pin.x, y: best.footY });
  } else {
    if (pin.y < best.y1) best.s.y1 = pin.y;
    if (pin.y > best.y2) best.s.y2 = pin.y;
    if (Math.abs(pin.x - best.footX) > 0.6) {
      lines.push(seg(pin.x, pin.y, best.footX, pin.y));
    }
    junctions.push({ x: best.footX, y: pin.y });
  }
}

/**
 * 计算一个网络的走线
 * @param {object} net 网络定义
 * @param {{devices: Map, types: Map}} ctx
 */
export function buildNetGeometry(net, ctx) {
  const pins = [];
  for (const [devId, pinId] of net.pins || []) {
    const dev = ctx.devices.get(devId);
    if (!dev) continue;
    const type = ctx.types.get(dev.type);
    const w = pinWorld(dev, type, pinId);
    if (w) pins.push({ devId, pinId, ...w });
  }

  let lines = [];
  const junctions = (net.junctions || []).map((j) => (Array.isArray(j) ? { x: j[0], y: j[1] } : j));

  if (net.geometry?.length) {
    // 每条 polyline 是一个独立的走线段，记录索引以支持「Delete 只删选中的一段」
    net.geometry.forEach((pl, pidx) => {
      for (const s of polylineToSegments(pl)) lines.push({ ...s, polylineIndex: pidx });
    });
    /**
     * 实心节点（junction dot）：两根导线相接处必须画实心圆点，表示电气连接。
     * 检测规则（JD_TOL 容差，兼容手工走线取整/吸附后的小偏差）：
     *  1) 同一网络内，某条 polyline 的「折点」（含首尾与中间拐点）落在另一条
     *     polyline 的线段「内部」→ T 接；
     *  2) 两条 polyline 的任意折点互相重合（端点/折点对折点）→ 相接。
     * 旧实现只取首尾端点、容差仅 1.2px：手工走线时连接点常偏离 1~3px（吸附、
     * 取整、从导线中段起线），导致「导线接上了却没有连接端子显示」。
     * 注意 attachPin 之后还会补引脚接点，此处统一去重（见下方 uniq）。
     */
    const plPoints = net.geometry.map((pl) => (Array.isArray(pl) ? pl : []));
    for (let a = 0; a < plPoints.length; a += 1) {
      for (let b = 0; b < plPoints.length; b += 1) {
        if (a === b) continue;
        const segsB = polylineToSegments(plPoints[b]);
        const ptsB = plPoints[b];
        for (const pA of plPoints[a]) {
          if (!pA) continue;
          let connected = false;
          for (const sb of segsB) {
            if (pointInsideSeg(pA[0], pA[1], sb)) {
              junctions.push({ x: pA[0], y: pA[1] });
              connected = true;
              break;
            }
          }
          if (connected) continue;
          for (const pB of ptsB) {
            if (pB && Math.abs(pA[0] - pB[0]) < JD_TOL && Math.abs(pA[1] - pB[1]) < JD_TOL) {
              // 取两点的中点，消除取整偏差，保证两条线的节点画在同一位置
              junctions.push({ x: (pA[0] + pB[0]) / 2, y: (pA[1] + pB[1]) / 2 });
              break;
            }
          }
        }
      }
    }
    for (const p of pins) attachPin(p, lines, junctions);
  } else {
    const auto = autoRoute(pins);
    lines = auto.lines;
    junctions.push(...auto.junctions);
  }

  // 合并重复接点（容差与接点检测一致，避免同一连接处画出多个重叠圆点）
  const uniq = [];
  for (const j of junctions) {
    if (!uniq.some((u) => Math.abs(u.x - j.x) < JD_TOL && Math.abs(u.y - j.y) < JD_TOL)) uniq.push(j);
  }
  return { lines, junctions: uniq, pins };
}

/**
 * 平移一整条电源母线（插入的三相线 / 单相线 net.bus=true）。
 * ------------------------------------------------------------------
 * - 主干（geometry[0]）与从母线接出的支线全部按 dx/dy 平移，保持母线整体形状；
 * - 支线中「原本精确落在元件引脚上」的端点保持不动，避免移动母线后支线与元件脱开；
 * - 相线文字、线号（wireTagPos/tagPos）、网络标号（flagPos）一起平移；
 * - 母线接线点位（tap）由 geometry 实时生成，平移后自动跟随，无需单独存储。
 *
 * 纯函数式地原地修改 circuit.nets 中的对象，返回是否真的移动了（供调用方决定是否压历史）。
 * 与 DOM 无关，可在 Node 单测中直接调用。
 */
export function translateBusNet(circuit, deviceTypes, netId, dx, dy) {
  const net = (circuit?.nets || []).find((n) => n.id === netId);
  if (!net || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return false;

  // 收集所有元件引脚的世界坐标（走线吸附时端点就是引脚坐标，取整后可精确匹配）
  const pinPoints = new Set();
  for (const dev of circuit.devices || []) {
    const type = (deviceTypes || []).find((t) => t.id === dev.type);
    for (const p of type?.pins || []) {
      const w = pinWorld(dev, type, p.id);
      if (w) pinPoints.add(`${Math.round(w.x)},${Math.round(w.y)}`);
    }
  }

  const keyOf = (pt) => `${Math.round(pt[0])},${Math.round(pt[1])}`;
  net.geometry = (net.geometry || []).map((poly, pidx) =>
    Array.isArray(poly)
      ? poly.map((pt) =>
          // 支线（非主干）里落在元件引脚上的端点保持原位，其余点跟着母线走
          pidx > 0 && pinPoints.has(keyOf(pt))
            ? [pt[0], pt[1]]
            : [Math.round(pt[0] + dx), Math.round(pt[1] + dy)]
        )
      : poly
  );

  if (net.label && Number.isFinite(net.label.x) && Number.isFinite(net.label.y)) {
    net.label = { ...net.label, x: net.label.x + dx, y: net.label.y + dy };
  }
  for (const k of ['wireTagPos', 'tagPos', 'flagPos']) {
    const p = net[k];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) net[k] = { ...p, x: p.x + dx, y: p.y + dy };
  }
  return true;
}

/**
 * 段级删除导线（Delete 键 / 属性面板共用）。
 * ------------------------------------------------------------------
 * segs 为 [{ netId, segIndex }...]，segIndex = net.geometry 的 polyline 索引。
 * 支持一次删除多个网络的多段（框选场景）：
 *  - segIndex 为整数：删除该 polyline；同一网络删多段时先按大索引排序再删，避免索引塌陷导致删错段；
 *  - segIndex 为空（如母线整条）：删除整条网络；
 *  - 网络删除几何后若既无剩余 polyline、也无引脚：回收整条网络，避免留下空网。
 * 同时清理 net.junctions 中已无线段支撑的孤立接点，避免删除后残留「幽灵节点」。
 * 纯函数式原地修改 circuit.nets，返回实际删除的段数。
 */
export function removeWireSegments(circuit, segs) {
  if (!circuit || !Array.isArray(segs) || !segs.length) return 0;
  const byNet = new Map();
  for (const s of segs) {
    if (!s || !s.netId) continue;
    if (!byNet.has(s.netId)) byNet.set(s.netId, []);
    byNet.get(s.netId).push(s.segIndex);
  }
  let removed = 0;
  for (const [netId, idxList] of byNet) {
    const net = (circuit.nets || []).find((n) => n.id === netId);
    if (!net) continue;
    if (idxList.some((i) => i == null)) {
      // 未指定段 → 整条网络删除
      circuit.nets = circuit.nets.filter((n) => n.id !== netId);
      removed += 1;
      continue;
    }
    const kill = [...new Set(idxList.filter((i) => Number.isInteger(i)))].sort((a, b) => b - a);
    const geom = net.geometry || [];
    for (const idx of kill) {
      if (idx >= 0 && idx < geom.length) {
        geom.splice(idx, 1);
        removed += 1;
      }
    }
    net.geometry = geom;
    if (geom.length === 0 && (net.pins || []).length === 0) {
      circuit.nets = circuit.nets.filter((n) => n.id !== netId);
    } else if (Array.isArray(net.junctions) && net.junctions.length) {
      // 删除线段后，清掉落在剩余几何之外的接点（保留仍在某线段上 / 引脚处的点）
      const remaining = geom.flatMap((pl) => polylineToSegments(pl));
      const stillOn = (j) => {
        const p = Array.isArray(j) ? { x: j[0], y: j[1] } : j;
        return remaining.some((s) => distPointToSeg(p.x, p.y, s) < JD_TOL);
      };
      net.junctions = net.junctions.filter(stillOn);
    }
  }
  return removed;
}

/**
 * 把图纸坐标投影到指定网络的导线上：双击导线放置端子时，保证端子精确落在线段上，
 * 而不是停在鼠标附近导致「看着接上了、实际没接上」。
 * @returns {{x:number,y:number,netId:string}|null} 超过 maxDist 视为未命中，返回 null
 */
export function projectPointOnNet(circuit, netId, point, maxDist = 16) {
  const net = (circuit?.nets || []).find((n) => n.id === netId);
  if (!net || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  let best = null;
  for (const poly of net.geometry || []) {
    if (!Array.isArray(poly)) continue;
    for (let i = 1; i < poly.length; i += 1) {
      const a = poly[i - 1];
      const b = poly[i];
      if (!Array.isArray(a) || !Array.isArray(b)) continue;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      let t = len2 ? ((point.x - a[0]) * dx + (point.y - a[1]) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const x = a[0] + t * dx;
      const y = a[1] + t * dy;
      const d = Math.hypot(point.x - x, point.y - y);
      if (d <= maxDist && (!best || d < best.d)) {
        // 只沿导线方向吸附到网格（垂直方向保持投影值），确保吸附后仍精确落在段上
        let sx = Math.round(x);
        let sy = Math.round(y);
        if (Math.abs(dy) < 0.6 && Math.abs(dx) >= 0.6) {
          sx = Math.round(x / 10) * 10;
          sx = Math.min(Math.max(Math.min(a[0], b[0]), sx), Math.max(a[0], b[0]));
        } else if (Math.abs(dx) < 0.6 && Math.abs(dy) >= 0.6) {
          sy = Math.round(y / 10) * 10;
          sy = Math.min(Math.max(Math.min(a[1], b[1]), sy), Math.max(a[1], b[1]));
        }
        best = { x: sx, y: sy, d };
      }
    }
  }
  return best ? { x: best.x, y: best.y, netId } : null;
}

/**
 * 把空接线端子并入指定导线网络：位置吸附到线段上，引脚挂到该网络，
 * 并在接点处登记 junction，使渲染层画出实心连接点、后续可从端子继续引支线。
 */
export function attachWireTerminal(circuit, dev, netId, point) {
  const net = (circuit?.nets || []).find((n) => n.id === netId);
  if (!net || !dev) return false;
  const p = projectPointOnNet(circuit, netId, point);
  if (!p) return false;
  dev.x = p.x;
  dev.y = p.y;
  const pins = Array.isArray(net.pins) ? net.pins : (net.pins = []);
  if (!pins.some(([d, pn]) => d === dev.id && pn === '1')) pins.push([dev.id, '1']);
  const junctions = Array.isArray(net.junctions) ? net.junctions : (net.junctions = []);
  const exists = junctions.some((j) => {
    const q = Array.isArray(j) ? { x: j[0], y: j[1] } : j;
    return q && Math.abs(q.x - p.x) < 2 && Math.abs(q.y - p.y) < 2;
  });
  if (!exists) junctions.push({ x: p.x, y: p.y });
  return true;
}

/**
 * 走线模式下双击画布生成的空接线端子。
 * ------------------------------------------------------------------
 * 纯数据构造器：网页版搭建模式与原理图编辑器共用，保证两端生成的端子结构一致。
 * 端子只有一个位于圆心的引脚，无极对、无编号；接上导线即成为该网络上的接线点，
 * 不接时就是一个孤立的空心圆点，不影响仿真求解。
 */
export function makeWireTerminal(devices, point, typeId = 'terminal_node') {
  const list = Array.isArray(devices) ? devices : [];
  const n = list.filter((d) => d.type === typeId).length + 1;
  const x = Number(point?.x);
  const y = Number(point?.y);
  return {
    id: `XN${n}_${Math.random().toString(36).slice(2, 5)}`,
    type: typeId,
    label: '',
    labelPos: 'top',
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    rot: 0,
    props: {},
  };
}

export default buildNetGeometry;
