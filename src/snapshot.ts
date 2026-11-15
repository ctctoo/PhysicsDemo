/**
 * 状态快照时间轴。
 *
 * 物理引擎每完成一个固定步长就 append 一份 PhysicsSnapshot；暂停时「活动帧」被冻结，
 * 画布、时间轴读数、受力分析面板、运动面板全部只读这一份。
 *
 * 时间定位不做碰撞力插值：接触状态与约束力可能在单步内突变，线性插值会制造出
 * 「半个支持力」这种不存在的物理状态。因此：
 *   - 向后跳转：从 t=0 的初始场景确定性重放到目标步（引擎内部状态一并复原）；
 *   - 向前跳转：从引擎当前状态继续步进剩余的步长；
 *   - 拖动时间轴：只切换活动帧做实时预览，不触碰引擎；松手时才真正复原引擎。
 */
import type { PhysicsSnapshot } from './physics-state';

const MAX_FRAMES = 12000; // 50 s @240Hz，超出后丢弃最旧帧，仍可从 t=0 重放

export class SnapshotTimeline {
  private frames: PhysicsSnapshot[] = [];
  private base = 0;

  clear(): void {
    this.frames = [];
    this.base = 0;
  }

  resetAt(index: number, frame: PhysicsSnapshot): void {
    this.frames = [frame];
    this.base = index;
  }

  append(frame: PhysicsSnapshot): void {
    this.frames.push(frame);
    if (this.frames.length > MAX_FRAMES) {
      this.frames.shift();
      this.base += 1;
    }
  }

  get firstIndex(): number {
    return this.frames.length ? this.base : 0;
  }

  get lastIndex(): number {
    return this.base + this.frames.length - 1;
  }

  get length(): number {
    return this.frames.length;
  }

  /** 只读访问已录制帧序列（曲线图等分析层用）；外部不得修改 */
  get all(): readonly PhysicsSnapshot[] {
    return this.frames;
  }

  at(index: number): PhysicsSnapshot | null {
    const i = index - this.base;
    return i >= 0 && i < this.frames.length ? this.frames[i] : null;
  }

  last(): PhysicsSnapshot | null {
    return this.frames.length ? this.frames[this.frames.length - 1] : null;
  }

  /** 从某一步继续播放时，丢弃它之后的旧未来（重放会生成一份新的未来） */
  truncateAfter(index: number): void {
    if (index < this.base) {
      this.clear();
      return;
    }
    this.frames.length = Math.max(0, index - this.base + 1);
  }
}
