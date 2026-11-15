/**
 * 循环驱动器：可见时用 requestAnimationFrame 跟随显示器刷新率；
 * 页面隐藏时浏览器会暂停 RAF（嵌入 IDE 的预览面板常被判定为 hidden），
 * 此时改用 setInterval 兜底，保证仿真步进与画面渲染继续推进，物体不会「冻结」。
 *
 * 回调必须自行幂等（按时间戳 / revision 去重）：可见性切换的瞬间两种驱动可能短暂并存。
 * 返回停止函数，组件卸载时调用以清理 RAF、定时器与监听器。
 */
export function startLoop(cb: (now: number) => void): () => void {
  let raf = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const rafLoop = (now: number) => {
    if (stopped) return;
    try {
      cb(now);
    } catch (err) {
      // 单帧异常绝不能掐断循环：否则后续所有「播放」都静默失效，只能刷新页面。
      // 记一次错误暴露问题，但继续调度下一帧。
      console.error('[loop] tick error', err);
    }
    raf = requestAnimationFrame(rafLoop);
  };
  const startTimer = () => {
    if (timer === null) {
      timer = setInterval(() => {
        try {
          cb(performance.now());
        } catch (err) {
          console.error('[loop] tick error', err);
        }
      }, 16);
    }
  };
  const stopTimer = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') startTimer();
    else stopTimer();
  };

  raf = requestAnimationFrame(rafLoop);
  if (document.visibilityState === 'hidden') startTimer();
  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    stopTimer();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}