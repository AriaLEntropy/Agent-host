/**
 * FR-14.6.4：首次运行时默认开启开机启动
 *
 * 只在第一次运行写入一次；之后完全以用户在设置里的选择为准
 * 用单独的标记文件记录「默认值已经落过」，避免用户手动关闭后被重新打开
 */

export type StartupApplyResult =
  | "enabled"
  | "already-enabled"
  | "skipped"
  | "preserved"
  | "unsupported"
  | "failed";

export type StartupApplyOptions = {
  platform: NodeJS.Platform;
  markerExists: boolean;
  /** 升级前就已经装过（配置文件已存在）：尊重用户已有的系统设置，不改成开启 */
  installedBefore: boolean;
  getEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  writeMarker: () => Promise<void>;
};

export async function applyDefaultStartup(options: StartupApplyOptions): Promise<StartupApplyResult> {
  if (options.markerExists) return "skipped";
  if (options.platform !== "win32" && options.platform !== "darwin") return "unsupported";

  if (options.installedBefore) {
    await options.writeMarker();
    return options.getEnabled() ? "already-enabled" : "preserved";
  }
  if (options.getEnabled()) {
    await options.writeMarker();
    return "already-enabled";
  }

  try {
    options.setEnabled(true);
  } catch {
    return "failed";
  }
  await options.writeMarker();
  return "enabled";
}
