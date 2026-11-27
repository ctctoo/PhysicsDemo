/**
 * 画布渲染出口注册表。
 *
 * 导出（透明 PNG、复制到剪贴板、带批注合成）需要在组件之外同步重绘一次主画布。
 * StageCanvas 挂载时注册，导出模块只依赖这个极薄的接口，避免把 2691 行的画布
 * 组件拆成全局单例。
 */
export interface StageRenderOptions {
  /** 不画背景，输出透明底 */
  transparent?: boolean;
  /** 不画选中框、框选、吸附提示、工具提示等编辑装饰 */
  clean?: boolean;
}

let renderer: ((opts: StageRenderOptions) => void) | null = null;

export function registerStageRenderer(fn: ((opts: StageRenderOptions) => void) | null): void {
  renderer = fn;
}

export function renderStage(opts: StageRenderOptions = {}): boolean {
  if (!renderer) return false;
  renderer(opts);
  return true;
}
