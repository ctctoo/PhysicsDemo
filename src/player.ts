/**
 * 只读播放器入口标记。
 * 导出的 player.html 会把完整 .physdemo 文档挂在 window.__PHYSICSDEMO_PLAYER__ 上，
 * 主入口检测到它就不再初始化工作区，只装载场景并展示播放器。
 */
export interface EmbeddedPlayer {
  format?: string;
  schemaVersion?: number;
  document?: unknown;
}

export const embeddedPlayer = (globalThis as unknown as { __PHYSICSDEMO_PLAYER__?: EmbeddedPlayer })
  .__PHYSICSDEMO_PLAYER__;

export const isPlayerMode = !!embeddedPlayer;
