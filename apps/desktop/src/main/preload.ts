import { contextBridge, ipcRenderer } from 'electron';

// 界面只拿到这几样：「我在客户端里」、平台（给 macOS 红绿灯留位置、顶栏可拖动），以及原生菜单发来的动作。
// 界面拿不到 Node 与 Electron 的其余接口；请求照旧走 /api（由主进程经 onset:// 协议处理）。
contextBridge.exposeInMainWorld('onset', {
  desktop: true,
  platform: process.platform,
  /** Windows 单层顶栏的窗口按钮与应用菜单。 */
  windowCommand(command: 'close' | 'minimize' | 'maximize'): void {
    ipcRenderer.send('onset:window-command', command);
  },
  showApplicationMenu(position: { x: number; y: number }): void {
    ipcRenderer.send('onset:application-menu', position);
  },
  /** 系统文件夹选择器；取消时返回 null。 */
  selectDirectory(defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke('onset:select-directory', defaultPath);
  },
  /** 系统品牌 Logo 文件选择器（.svg/.png/.webp/.jpg）；取消时返回 null。 */
  selectBrandLogo(defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke('onset:select-brand-logo', defaultPath);
  },
  /** 独立上传中心文件选择器（发布包 / 本地视频 / 封面图）；取消时返回 null。 */
  selectPublishFile(kind: 'bundle' | 'video' | 'cover', defaultPath?: string): Promise<string | null> {
    return ipcRenderer.invoke('onset:select-publish-file', kind, defaultPath);
  },
  onMenu(callback: (action: unknown) => void): () => void {
    const listener = (_event: unknown, action: unknown) => callback(action);
    ipcRenderer.on('onset:menu', listener);
    return () => ipcRenderer.removeListener('onset:menu', listener);
  },
  /** Dock 图标上的数字：正在跑的任务数，0 清掉。 */
  setBadge(count: number): void {
    ipcRenderer.send('onset:badge', count);
  },
  /** 在 Finder 中显示项目里的文件或文件夹；path 空表示项目文件夹，project 空表示当前项目。返回错误文字，成功为空。 */
  reveal(path: string, project?: string): Promise<string> {
    return ipcRenderer.invoke('onset:reveal', { path, project });
  },
  /** 系统通知；窗口在前台时主进程不弹。 */
  notify(title: string, body: string): void {
    ipcRenderer.send('onset:notify', { title, body });
  },
  /** 场记小人此刻的状态（主窗口发，桌宠窗口收；见 main/pet.ts）。 */
  setCrew(state: unknown): void {
    ipcRenderer.send('onset:crew', state);
  },
  onCrew(callback: (state: unknown) => void): () => void {
    const listener = (_event: unknown, state: unknown) => callback(state);
    ipcRenderer.on('onset:crew', listener);
    return () => ipcRenderer.removeListener('onset:crew', listener);
  },
  /** 桌宠窗口的动作（见 renderer/components/chat/crew.ts 的 PetCommand）。 */
  pet(command: unknown): void {
    ipcRenderer.send('onset:pet', command);
  },
  /** 现在用的界面皮肤，同步取：界面在第一次画之前写上去，不先闪一下默认的黑底。 */
  skinNow(): unknown {
    return ipcRenderer.sendSync('onset:skin-now');
  },
  /** 写好皮肤、画完第一帧：主进程这时才显示窗口。 */
  painted(): void {
    ipcRenderer.send('onset:painted');
  },
  /** 界面皮肤换了：告诉主进程（带新的底色），主进程转告别的窗口。 */
  skinChanged(background: string): void {
    ipcRenderer.send('onset:skin', background);
  },
  onSkin(callback: () => void): () => void {
    const listener = () => callback();
    ipcRenderer.on('onset:skin', listener);
    return () => ipcRenderer.removeListener('onset:skin', listener);
  },
  /** 客户端更新（main/updater.ts）：现在的状态、动作（检查、下载、重启安装、打开发布页），与状态变化。 */
  updateState(): Promise<unknown> {
    return ipcRenderer.invoke('onset:update-state');
  },
  updateAction(
    action: 'check' | 'download' | 'install' | 'open-release',
    force?: boolean,
  ): Promise<{ ok: boolean; busy?: string[] }> {
    return ipcRenderer.invoke('onset:update-action', action, force);
  },
  onUpdate(callback: (state: unknown) => void): () => void {
    const listener = (_event: unknown, state: unknown) => callback(state);
    ipcRenderer.on('onset:update', listener);
    return () => ipcRenderer.removeListener('onset:update', listener);
  },
  /** 主窗口收桌宠转来的动作（切页、答批准、发话、停下）。 */
  onPetCommand(callback: (command: unknown) => void): () => void {
    const listener = (_event: unknown, command: unknown) => callback(command);
    ipcRenderer.on('onset:pet-command', listener);
    return () => ipcRenderer.removeListener('onset:pet-command', listener);
  },
  /** 向主进程滚动日志转发一条渲染进程异常/警告（主进程端自动脱敏并限流）。 */
  log(entry: { level: 'info' | 'warn' | 'error'; source: string; message: string; detail?: string }): void {
    ipcRenderer.send('onset:log', entry);
  },
  /** 诊断日志信息（日志目录、是否已打开项目）。 */
  diagnosticsInfo(): Promise<unknown> {
    return ipcRenderer.invoke('onset:diagnostics-info');
  },
  /** 弹窗选择路径并一键打包导出脱敏诊断日志 ZIP。 */
  exportDiagnostics(options?: { includeProject?: boolean }): Promise<unknown> {
    return ipcRenderer.invoke('onset:diagnostics-export', options);
  },
  /** 打开诊断日志目录，或选中刚刚导出的诊断包（仅放行受控路径）。 */
  openDiagnosticsFolder(filePath?: string): Promise<string> {
    return ipcRenderer.invoke('onset:diagnostics-open-folder', filePath);
  },
});
