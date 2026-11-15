/**
 * 全局快捷键的输入上下文判定。
 *
 * 键盘事件被 App（快捷键）、画布（Delete / 方向键）、时间轴（左右键）三方共享，
 * 「这次按键该不该由我做主」必须只有一处实现，否则就会出现
 * 「在属性面板输入 2.5，按 Ctrl+Z 把整个场景撤销了」这类问题。
 */

const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/**
 * 文本编辑上下文：输入框 / 下拉框 / 多行文本 / contenteditable。
 * 这里返回 true 时，除 Ctrl+S 这类「文档级命令」外的一切快捷键都应让位给浏览器原生编辑行为。
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  // 选中 contenteditable 内部节点时 target 是子元素，isContentEditable 会沿祖先链给出 true
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUTS.has(type);
  }
  return false;
}

/**
 * 交互控件：按钮、链接、以及任何表单控件（含 range / checkbox）。
 * 空格与方向键在这些元素上是「原生操作」（激活按钮、拖动滑杆、勾选），全局快捷键不得抢走。
 */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return Boolean(
    el.closest(
      'button, a[href], input, select, textarea, summary, label, [role="button"], [role="slider"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"]'
    )
  );
}

/** 事件是否已经被更具体的组件处理过（例如时间轴自身的方向键） */
export function isHandled(ev: KeyboardEvent): boolean {
  return ev.defaultPrevented || ev.isComposing;
}
