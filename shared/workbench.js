/**
 * 仿真工作台（「我的作品」）共用纯逻辑
 * ------------------------------------------------------------------
 * 网页版与桌面端共用，便于单元测试：
 *  - 作品大类判定（家庭 / 工业）
 *  - 作品显示顺序覆盖表（拖动排序后持久化）
 *  - 复制作品（深拷贝 + 强制改名）
 *  - 原理图缩略图取景（裁到真实电路内容，避免 2400×1500 画布留白）
 */

/** 作品大类：统一收敛为 home / industrial，兼容旧数据里的 lighting / drive */
export function categoryOfWork(work) {
  const k = work?.category;
  if (k === 'drive' || k === 'industrial') return 'industrial';
  if (k === 'lighting' || k === 'home') return 'home';
  return work?.supply?.system === '3ph' ? 'industrial' : 'home';
}

/** 按本地顺序表排序；未登记的作品保持原有相对顺序（稳定排序） */
export function sortWorksByOrder(works, order) {
  const list = Array.isArray(works) ? works.slice() : [];
  if (!Array.isArray(order) || order.length === 0) return list;
  const rank = new Map(order.map((id, i) => [id, i]));
  const tail = order.length + 1;
  return list.sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : tail;
    const rb = rank.has(b.id) ? rank.get(b.id) : tail;
    return ra - rb;
  });
}

/**
 * 组内拖动排序后重算全局顺序表：
 * 只替换该大类作品在 order 中占据的位置，其他作品的位置与相对次序保持不变。
 */
export function reorderWorksInCategory(works, order, category, ids) {
  const inGroup = (id) => (works || []).some((w) => w.id === id && categoryOfWork(w) === category);
  const wanted = Array.isArray(ids) ? ids.slice() : [];
  const next = [];
  const seen = new Set();
  let cursor = 0;
  for (const id of Array.isArray(order) ? order : []) {
    if (inGroup(id)) {
      while (cursor < wanted.length && seen.has(wanted[cursor])) cursor += 1;
      if (cursor < wanted.length) {
        next.push(wanted[cursor]);
        seen.add(wanted[cursor]);
        cursor += 1;
      }
      // 该组旧位置多于新列表时直接跳过，不重复写入
    } else if (!seen.has(id)) {
      next.push(id);
      seen.add(id);
    }
  }
  for (const id of wanted) {
    if (!seen.has(id)) {
      next.push(id);
      seen.add(id);
    }
  }
  return next;
}

/**
 * 复制作品：深拷贝电路数据、换新 id、强制使用新名称。
 * 清除 sourceWorkId，避免副本发布课程时覆盖原作品已发布的课程。
 */
export function makeWorkCopy(source, newTitle) {
  const copy = JSON.parse(JSON.stringify(source || {}));
  copy.id = `work-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  copy.title = String(newTitle || '').trim();
  copy.builtin = false;
  copy.kind = 'work';
  copy.updatedAt = Date.now();
  // 副本属于「我的电路」：清掉官方标记与原归属，否则服务端会拒绝普通用户保存
  copy.official = false;
  delete copy.ownerId;
  delete copy.sourceWorkId;
  return copy;
}

/** 复制命名校验：名称非空且必须与原名不同（用户要求「必须更改名称」） */
export function validateCopyTitle(raw, originalTitle) {
  const title = String(raw || '').trim();
  if (!title) return { ok: false, error: '请输入新作品名称' };
  if (title === String(originalTitle || '').trim()) return { ok: false, error: '新名称不能与原名称相同' };
  return { ok: true, title };
}

/**
 * 缩略图取景框：从元件、导线、说明文字算出内容包围盒，
 * 按 4:3 扩展后用于替换 renderCircuit 输出的 viewBox（画幅高一些，电路符号更清楚）。
 */
export function thumbViewBox(circuit, padding = 60, ratio = 4 / 3) {
  const pts = [];
  const add = (x, y) => {
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
  };
  (circuit?.devices || []).forEach((d) => add(d.x, d.y));
  (circuit?.nets || []).forEach((n) =>
    (n.geometry || []).forEach((pl) =>
      (pl || []).forEach((p) => Array.isArray(p) && add(p[0], p[1]))
    )
  );
  (circuit?.annotations || []).forEach((a) => add(a.x, a.y));
  (circuit?.notes || []).forEach((a) => add(a.x, a.y));
  if (!pts.length) {
    const w = circuit?.canvas?.width || 1000;
    const h = circuit?.canvas?.height || 600;
    return { x: 0, y: 0, w, h };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  minX -= padding;
  maxX += padding;
  minY -= padding;
  maxY += padding;
  let w = maxX - minX;
  let h = maxY - minY;
  if (w / h < ratio) {
    const nw = h * ratio;
    const cx = (minX + maxX) / 2;
    minX = cx - nw / 2;
    w = nw;
  } else {
    const nh = w / ratio;
    const cy = (minY + maxY) / 2;
    minY = cy - nh / 2;
    h = nh;
  }
  return { x: Math.round(minX), y: Math.round(minY), w: Math.round(w), h: Math.round(h) };
}

/**
 * 把 renderCircuit 的完整 SVG 改造成缩略图：
 *  - viewBox 裁到电路内容（放大显示）
 *  - defs 里的固定 id 加唯一后缀，避免同页多个缩略图相互覆盖
 */
export function prepareThumbSvg(svg, circuit, uid) {
  const vb = thumbViewBox(circuit);
  const safe = String(uid || 'thumb').replace(/[^A-Za-z0-9_-]/g, '');
  return String(svg)
    .replace(/viewBox="[^"]*"/, `viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}"`)
    .replace(/id="(gridMinor|gridMajor|soft)"/g, (_m, p) => `id="${p}_${safe}"`)
    .replace(/url\(#(gridMinor|gridMajor|soft)\)/g, (_m, p) => `url(#${p}_${safe})`);
}

/* ------------------------------------------------------------ 导出 / 导入 */

/** 文件名清理：去掉 Windows / Linux 非法字符，限制长度 */
export function safeFileName(title, fallback = '未命名电路') {
  const base = String(title || '').trim() || fallback;
  return base
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
}

/** 每个电路生成一个独立 JSON 文件 [{name, content}]，供网页端/桌面端共同使用 */
export function buildExportFiles(works) {
  return (works || []).map((work) => ({
    name: `${safeFileName(work.title)}.json`,
    content: JSON.stringify(work, null, 2),
  }));
}

/**
 * 导入文件 → 新作品：
 *  - 必须含 devices / nets 数组才视为有效电路
 *  - 一律换新 id（不覆盖已有作品），清掉课程关联与排序字段
 *  - 强制归入导入所在分区，并补齐作品标准字段
 */
export function parseImportedCircuit(raw, category) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.devices) || !Array.isArray(raw.nets)) return null;
  const c = JSON.parse(JSON.stringify(raw));
  c.id = `work-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  c.kind = 'work';
  c.builtin = false;
  c.category = category === 'industrial' ? 'industrial' : 'home';
  c.viewType = 'schematic';
  c.title = String(c.title || '').trim() || `导入的${c.category === 'industrial' ? '工业' : '家庭'}电路`;
  c.updatedAt = Date.now();
  delete c.sourceWorkId;
  delete c.order;
  if (!c.canvas || typeof c.canvas !== 'object') c.canvas = { width: 2400, height: 1500 };
  if (!c.supply || typeof c.supply !== 'object') {
    c.supply = c.category === 'industrial' ? { system: '3ph', voltage: 380 } : { system: '1ph', voltage: 220 };
  }
  for (const key of ['annotations', 'faults', 'theory', 'steps', 'checkpoints', 'notes']) {
    if (!Array.isArray(c[key])) c[key] = [];
  }
  return c;
}
