/**
 * 曲线线性拟合（最小二乘）。
 * 纯函数，Node 自检可直接对拍；图表组件只负责画。
 */
export interface LinearFit {
  k: number;
  b: number;
  /** 决定系数 R²；样本不足或方差为 0 时为 0 */
  r2: number;
  n: number;
}

export function linearFit(ts: readonly number[], vs: readonly number[]): LinearFit {
  const n = Math.min(ts.length, vs.length);
  if (n < 2) return { k: 0, b: 0, r2: 0, n };
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += ts[i];
    sy += vs[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = ts[i] - mx;
    const dy = vs[i] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx < 1e-12) return { k: 0, b: my, r2: 0, n };
  const k = sxy / sxx;
  const b = my - k * mx;
  const r2 = syy < 1e-12 ? 0 : (sxy * sxy) / (sxx * syy);
  return { k, b, r2, n };
}
