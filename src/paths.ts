import type { Entity, Scene, Vec2Model } from './types';
import { inclineEnds, num } from './scene';
import { BLUEPRINT_BY_TYPE, isSurfaceBlueprint } from './extra-components';

/** 端点坐标量化精度（米） */
const KEY_EPS = 1e-3;
/** 端点吸附到另一条表面的容差（米）：手工摆放难免差几厘米 */
const SNAP_EPS = 0.05;
/** 圆角最大切入长度（米） */
const FILLET_MAX = 0.45;
/** 圆角采样段数 */
const FILLET_SEGMENTS = 24;
/**
 * 拐角过渡是否用端点曲率连续的五次曲线（关闭＝二次贝塞尔，仅 C1 连续）。
 *
 * 实测结论：C2 曲线在刚体求解器下没有收益，反而让带摩擦的场景不稳定
 * （切向系数 1.2/1.6/2.0 分别出现 11.7% / 3.4% / 53% 的末速度偏差），
 * 原因是端点零曲率把转弯挤到圆角中段，矩形滑块的角点接触耗散变大。
 * 刚体不是沿路径参数运动的精灵，法线连续由「弧长等分 + 24 段采样」保证即可。
 * 保留开关供后续对比，默认关闭。
 */
const CORNER_C2 = false;
/** 五次曲线的端点切向长度（相对圆角切入长度 d，实验用） */
const C2_TANGENT = 1.6;

export interface ResolvedPath {
  points: Vec2Model[];
  friction: number;
  /** 每条边的摩擦系数，长度 = points.length - 1；不同组件焊接后仍各用自己的 μ */
  frictions: number[];
  /** 每条边是否属于接缝圆角，供物理层识别"过弯区" */
  arcs: boolean[];
  sourceIds: string[];
  /** 每条边归属的组件 id（焊接后仍逐边保留），用于标注接触力来源 */
  edgeIds: string[];
}

interface Piece {
  id: string;
  points: Vec2Model[];
  friction: number;
}

interface Edge {
  a: Vec2Model;
  b: Vec2Model;
  friction: number;
  id: string;
  /** 两端因圆角被截去的长度 */
  cutA: number;
  cutB: number;
  /** 是否是倒圆角生成的过渡边 */
  arc: boolean;
}

const keyOf = (p: Vec2Model): string => `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
const dist = (a: Vec2Model, b: Vec2Model): number => Math.hypot(a.x - b.x, a.y - b.y);
const copy = (p: Vec2Model): Vec2Model => ({ x: p.x, y: p.y });

/**
 * 把场景中所有「可站立表面」统一成折线：
 * 轨道、斜面、地面顶面、传送带顶面都进来，因为它们会互相接缝。
 *
 * 传送带例外：它的切向摩擦由物理层按带速手动施加，接触摩擦恒为 0。
 */
function collectPieces(scene: Scene): Piece[] {
  const out: Piece[] = [];
  for (const e of scene.entities) {
    if (e.type === 'track' && (e.points?.length ?? 0) >= 2) {
      out.push({ id: e.id, points: e.points!.map(copy), friction: num(e, 'friction', 0) });
    } else if (e.type === 'incline') {
      const { a, b } = inclineEnds(e);
      out.push({ id: e.id, points: [copy(a), copy(b)], friction: num(e, 'friction', 0) });
    } else if (e.type === 'ground') {
      const w = num(e, 'width', 18) / 2;
      out.push({
        id: e.id,
        points: [{ x: e.x - w, y: e.y }, { x: e.x + w, y: e.y }],
        friction: num(e, 'friction', 0),
      });
    } else if (e.type === 'belt') {
      const len = num(e, 'length', 4);
      out.push({ id: e.id, points: [{ x: e.x, y: e.y }, { x: e.x + len, y: e.y }], friction: 0 });
    } else if (isSurfaceBlueprint(e.type)) {
      // 蓝图型表面组件：几何点列直接并入统一路径，自动享受 T 型切分、圆角与分段摩擦
      const bp = BLUEPRINT_BY_TYPE[e.type];
      out.push({ id: e.id, points: bp.geometry(e.params, e.x, e.y), friction: num(e, 'friction', 0) });
    }
  }
  return out;
}

/**
 * T 型接缝的关键一步。
 *
 * 现有焊接只认「端点与端点重合」，但用户把斜面低端摆在水平轨道**中间**时
 * （截图里的场景），斜面的端点是落在另一条边的内部，两条 Chain 各有一个自由端点，
 * 物体滑到接缝会以 45° 撞上水平面，非弹性碰撞一次吃掉近 50% 动能。
 *
 * 这里把这类交点在水平边上切出来，使所有连接退化成「端点—端点」重合；
 * 同时把相差几厘米的端点吸附到同一坐标，容忍手工摆放误差。
 */
function snapAndSplit(pieces: Piece[]): void {
  const endpoints: Vec2Model[] = [];
  for (const piece of pieces) {
    endpoints.push(piece.points[0], piece.points[piece.points.length - 1]);
  }

  // 端点互相吸附：多个组件摆在"同一个点"上时算一个顶点
  for (let i = 0; i < endpoints.length; i += 1) {
    for (let j = i + 1; j < endpoints.length; j += 1) {
      const d = dist(endpoints[i], endpoints[j]);
      if (d > 1e-6 && d < SNAP_EPS) {
        endpoints[j].x = endpoints[i].x;
        endpoints[j].y = endpoints[i].y;
      }
    }
  }

  // 端点落到另一条边内部 → 把那条边切开，并把端点吸附到切点上
  // 迭代两轮即可覆盖"新切点又成为别人端点"的情况
  for (let round = 0; round < 2; round += 1) {
    let changed = false;
    for (const piece of pieces) {
      // 逐边重建，避免插入时索引错乱
      const next: Vec2Model[] = [copy(piece.points[0])];
      for (let k = 0; k < piece.points.length - 1; k += 1) {
        const a = piece.points[k];
        const b = piece.points[k + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const cuts: { t: number; p: Vec2Model }[] = [];

        if (len2 > 1e-8) {
          for (const q of endpoints) {
            if (keyOf(q) === keyOf(a) || keyOf(q) === keyOf(b)) continue;
            const t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2;
            if (t <= 0.02 || t >= 0.98) continue;
            const proj = { x: a.x + t * dx, y: a.y + t * dy };
            if (dist(q, proj) > SNAP_EPS) continue;
            cuts.push({ t, p: proj });
          }
        }

        cuts.sort((u, v) => u.t - v.t);
        for (const c of cuts) {
          if (dist(next[next.length - 1], c.p) > KEY_EPS) {
            next.push(c.p);
            changed = true;
          }
        }
        if (dist(next[next.length - 1], b) > KEY_EPS) next.push(copy(b));
      }
      piece.points = next;
    }
    if (!changed) break;
  }

  // 端点吸附到切点：切分之后，斜面低端与切点就是同一个坐标了
  for (const piece of pieces) {
    for (let k = 0; k < piece.points.length; k += 1) {
      const p = piece.points[k];
      if (k !== 0 && k !== piece.points.length - 1) continue;
      let best: Vec2Model | null = null;
      let bestD = SNAP_EPS;
      for (const other of pieces) {
        for (const q of other.points) {
          if (q === p) continue;
          const d = dist(p, q);
          if (d < bestD) {
            bestD = d;
            best = q;
          }
        }
      }
      if (best) {
        p.x = best.x;
        p.y = best.y;
      }
    }
  }
}

function buildEdges(pieces: Piece[]): Edge[] {
  const edges: Edge[] = [];
  for (const piece of pieces) {
    for (let i = 0; i < piece.points.length - 1; i += 1) {
      const a = piece.points[i];
      const b = piece.points[i + 1];
      if (dist(a, b) < KEY_EPS) continue;
      edges.push({ a, b, friction: piece.friction, id: piece.id, cutA: 0, cutB: 0, arc: false });
    }
  }
  return edges;
}

interface Branch {
  edge: Edge;
  /** 该顶点位于边的哪一端 */
  end: 'a' | 'b';
  /** 从顶点指向边的另一端（单位向量） */
  dir: Vec2Model;
  len: number;
}

function cross3(a: Vec2Model, b: Vec2Model, c: Vec2Model): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function insideTriangle(q: Vec2Model, a: Vec2Model, b: Vec2Model, c: Vec2Model): boolean {
  const d1 = cross3(a, b, q);
  const d2 = cross3(b, c, q);
  const d3 = cross3(c, a, q);
  const eps = 1e-6;
  return (d1 >= -eps && d2 >= -eps && d3 >= -eps) || (d1 <= eps && d2 <= eps && d3 <= eps);
}

/**
 * 生成拐角过渡曲线（密集采样）。
 *
 * 默认（CORNER_C2=false）用二次贝塞尔 A→p→B：端点切向与前后直线段一致，
 * 即 C0 + C1 连续。开启时用五次 Hermite：端点「位置 + 一阶导 + 二阶导」
 * 共 6 个约束，二阶导取 0 → 端点曲率为 0，与直线段做到 C2 连续。
 * 两条路径最后都会按弧长等分重采样，碰撞边弦长一致。
 *
 * u/v 是「顶点 → 两端」的方向，d 是圆角切入长度。
 * 若曲线跑出 A-p-B 三角形（急转弯时五次曲线会外鼓），退回二次贝塞尔，
 * 保证碰撞面始终夹在两条原始直线之间。
 */
function cornerCurve(
  A: Vec2Model,
  p: Vec2Model,
  B: Vec2Model,
  u: Vec2Model,
  v: Vec2Model,
  d: number
): Vec2Model[] {
  const N = 120;
  const m0 = { x: -C2_TANGENT * d * u.x, y: -C2_TANGENT * d * u.y };
  const m1 = { x: C2_TANGENT * d * v.x, y: C2_TANGENT * d * v.y };
  const dense: Vec2Model[] = [];

  for (let i = 0; i <= N; i += 1) {
    const t = i / N;
    const t2 = t * t;
    const t3 = t2 * t;
    const t4 = t3 * t;
    const t5 = t4 * t;
    const h00 = 1 - 10 * t3 + 15 * t4 - 6 * t5;
    const h10 = t - 6 * t3 + 8 * t4 - 3 * t5;
    const h01 = 10 * t3 - 15 * t4 + 6 * t5;
    const h11 = -4 * t3 + 7 * t4 - 3 * t5;
    dense.push({
      x: h00 * A.x + h10 * m0.x + h01 * B.x + h11 * m1.x,
      y: h00 * A.y + h10 * m0.y + h01 * B.y + h11 * m1.y,
    });
  }

  if (!CORNER_C2 || dense.some((q) => !insideTriangle(q, A, p, B))) {
    dense.length = 0;
    for (let i = 0; i <= N; i += 1) {
      const t = i / N;
      const m = 1 - t;
      dense.push({
        x: m * m * A.x + 2 * m * t * p.x + t * t * B.x,
        y: m * m * A.y + 2 * m * t * p.y + t * t * B.y,
      });
    }
  }
  return dense;
}

/**
 * 按弧长等分重采样。
 *
 * 曲线参数 t 不代表走过的距离，直接按 t 等分会出现「两端密、中间疏」的
 * 碰撞边；边长突变会让接触法线在小段之间跳变。用累积弧长插值成等弦长，
 * 碰撞面才均匀，滑块经过时法线连续变化。端点保持 A、B 不动。
 */
function resampleByArcLength(pts: Vec2Model[], n: number): Vec2Model[] {
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i += 1) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  const total = cum[cum.length - 1];
  if (total < 1e-9) return [copy(pts[0]), copy(pts[pts.length - 1])];

  const out: Vec2Model[] = [copy(pts[0])];
  let j = 1;
  for (let k = 1; k < n; k += 1) {
    const s = (total * k) / n;
    while (j < cum.length - 1 && cum[j] < s) j += 1;
    const t = (s - cum[j - 1]) / Math.max(1e-9, cum[j] - cum[j - 1]);
    out.push({
      x: pts[j - 1].x + (pts[j].x - pts[j - 1].x) * t,
      y: pts[j - 1].y + (pts[j].y - pts[j - 1].y) * t,
    });
  }
  out.push(copy(pts[pts.length - 1]));
  return out;
}

/**
 * 在每个顶点做局部倒圆角。
 *
 * 为什么按「顶点」而不是按「焊接成的一条链」：
 * T 型接缝（斜面端点落在水平线中间）会形成三岔口，一条链装不下；
 * 只连两条边的话，斜面往往被孤立即刻又变回尖角（实测能量损失仍是 48%）。
 *
 * 配对规则：在所有非共线的分支对中，取「从顶点看去夹角最大」的一对
 * ——它对应路径上转角最小、最自然的通过方式。
 * 截图场景里分支方向是 左(-1,0) / 右(1,0) / 斜面(0.707,0.707)：
 *   左·右 = -1 是直线（排除），左·斜 = -0.707 会被选中，正是滑块下滑要走的路。
 */
function withFillets(edges: Edge[]): Edge[] {
  const vertices = new Map<string, { p: Vec2Model; branches: Branch[] }>();
  for (const edge of edges) {
    const len = dist(edge.a, edge.b);
    if (len < 1e-6) continue;
    const ux = (edge.b.x - edge.a.x) / len;
    const uy = (edge.b.y - edge.a.y) / len;
    for (const end of ['a', 'b'] as const) {
      const p = end === 'a' ? edge.a : edge.b;
      const sign = end === 'a' ? 1 : -1;
      const k = keyOf(p);
      const v = vertices.get(k) ?? { p: copy(p), branches: [] };
      v.branches.push({ edge, end, dir: { x: sign * ux, y: sign * uy }, len });
      vertices.set(k, v);
    }
  }

  const arcs: Edge[] = [];
  for (const vertex of vertices.values()) {
    const bs = vertex.branches;
    if (bs.length < 2) continue;

    let bi = -1;
    let bj = -1;
    let bestDot = Infinity;
    for (let i = 0; i < bs.length; i += 1) {
      for (let j = i + 1; j < bs.length; j += 1) {
        const dot = bs[i].dir.x * bs[j].dir.x + bs[i].dir.y * bs[j].dir.y;
        // 共线（一条直线）不需要圆角；同向（重叠边）不处理
        if (dot < -0.995 || dot > 0.98) continue;
        if (dot < bestDot) {
          bestDot = dot;
          bi = i;
          bj = j;
        }
      }
    }
    if (bi < 0) continue;

    const first = bs[bi];
    const second = bs[bj];
    const d = Math.min(FILLET_MAX, first.len * 0.4, second.len * 0.4);
    if (d < 0.02) continue;

    const p = vertex.p;
    const A = { x: p.x + first.dir.x * d, y: p.y + first.dir.y * d };
    const B = { x: p.x + second.dir.x * d, y: p.y + second.dir.y * d };

    if (first.end === 'a') first.edge.cutA += d;
    else first.edge.cutB += d;
    if (second.end === 'a') second.edge.cutA += d;
    else second.edge.cutB += d;

    // C2 连续的过渡曲线 + 弧长等分采样（详见 cornerCurve / resampleByArcLength）
    const n = FILLET_SEGMENTS;
    const dense = cornerCurve(A, p, B, first.dir, second.dir, d);
    const pts = resampleByArcLength(dense, n);
    for (let i = 0; i < pts.length - 1; i += 1) {
      const mu = (i + 0.5) / n < 0.5 ? first.edge.friction : second.edge.friction;
      arcs.push({ a: pts[i], b: pts[i + 1], friction: mu, id: first.edge.id, cutA: 0, cutB: 0, arc: true });
    }
  }

  // 截短后的原边 + 圆角边
  const out: Edge[] = [];
  for (const edge of edges) {
    const len = dist(edge.a, edge.b);
    if (len < 1e-6) continue;
    const ux = (edge.b.x - edge.a.x) / len;
    const uy = (edge.b.y - edge.a.y) / len;
    const ca = Math.min(edge.cutA, len * 0.45);
    const cb = Math.min(edge.cutB, len * 0.45);
    const a = { x: edge.a.x + ux * ca, y: edge.a.y + uy * ca };
    const b = { x: edge.b.x - ux * cb, y: edge.b.y - uy * cb };
    if (dist(a, b) < 1e-5) continue;
    out.push({ a, b, friction: edge.friction, id: edge.id, cutA: 0, cutB: 0, arc: edge.arc });
  }
  out.push(...arcs);
  return out;
}

/** 把互相连接的边串成折线，供绘制与建碰撞体 */
function chainPaths(edges: Edge[]): ResolvedPath[] {
  const incident = new Map<string, number[]>();
  const keyA = edges.map((e) => keyOf(e.a));
  const keyB = edges.map((e) => keyOf(e.b));
  for (let i = 0; i < edges.length; i += 1) {
    for (const k of [keyA[i], keyB[i]]) {
      const arr = incident.get(k) ?? [];
      arr.push(i);
      incident.set(k, arr);
    }
  }

  const used = new Set<number>();
  const result: ResolvedPath[] = [];

  const walk = (startEdge: number, startFromA: boolean) => {
    let ei = startEdge;
    let fromA = startFromA;
    const points: Vec2Model[] = [copy(fromA ? edges[ei].a : edges[ei].b)];
    const frictions: number[] = [];
    const arcFlags: boolean[] = [];
    const edgeIds: string[] = [];
    const ids = new Set<string>();

    for (;;) {
      used.add(ei);
      const edge = edges[ei];
      const end = fromA ? edge.b : edge.a;
      points.push(copy(end));
      frictions.push(edge.friction);
      arcFlags.push(edge.arc);
      edgeIds.push(edge.id);
      ids.add(edge.id);

      const k = keyOf(end);
      const candidates = (incident.get(k) ?? []).filter((j) => !used.has(j));
      if (!candidates.length) break;

      const ux = (end.x - (fromA ? edge.a.x : edge.b.x)) || 0;
      const uy = (end.y - (fromA ? edge.a.y : edge.b.y)) || 0;
      const ul = Math.hypot(ux, uy) || 1;
      let bestJ = candidates[0];
      let bestDot = -Infinity;
      for (const j of candidates) {
        const other = keyOf(edges[j].a) === k ? edges[j].b : edges[j].a;
        const vx = other.x - end.x;
        const vy = other.y - end.y;
        const vl = Math.hypot(vx, vy) || 1;
        const dot = (ux * vx + uy * vy) / (ul * vl);
        if (dot > bestDot) {
          bestDot = dot;
          bestJ = j;
        }
      }
      ei = bestJ;
      fromA = keyA[ei] === k;
    }

    if (points.length >= 2) {
      result.push({ points, friction: frictions[0] ?? 0, frictions, arcs: arcFlags, sourceIds: [...ids], edgeIds });
    }
  };

  // 先从开放端开始，保证折线尽量长
  for (let i = 0; i < edges.length; i += 1) {
    if (used.has(i)) continue;
    if ((incident.get(keyA[i]) ?? []).length === 1) walk(i, true);
  }
  for (let i = 0; i < edges.length; i += 1) {
    if (used.has(i)) continue;
    if ((incident.get(keyB[i]) ?? []).length === 1) walk(i, false);
  }
  for (let i = 0; i < edges.length; i += 1) {
    if (!used.has(i)) walk(i, false);
  }
  return result;
}

/**
 * 所有可站立表面 → 焊接 / 切分 / 倒角后的折线路径。
 * 渲染与物理共用同一份结果，保证"看到的线就是物体撞到的面"。
 */
export function resolvePaths(scene: Scene, smooth: boolean): ResolvedPath[] {
  const pieces = collectPieces(scene);
  if (!pieces.length) return [];
  snapAndSplit(pieces);
  const edges = smooth ? withFillets(buildEdges(pieces)) : buildEdges(pieces);
  return chainPaths(edges);
}
