import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { mainWindow } from './pet';

/** 插件目录，以及 Windows 的保存位置与项目目录共用系统文件夹选择器。 */
export function installDirectoryPicker(): void {
  ipcMain.handle('onset:select-directory', async (event, requested: unknown): Promise<string | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner !== mainWindow() || event.senderFrame !== event.sender.mainFrame) return null;
    let defaultPath: string | undefined;
    if (typeof requested === 'string' && path.isAbsolute(requested)) {
      try {
        if (fs.statSync(requested).isDirectory()) defaultPath = requested;
      } catch {
        // 上次使用的目录可能已被移动，让系统选择器使用自己的默认位置。
      }
    }
    const result = await dialog.showOpenDialog(owner, {
      title: '选择文件夹',
      buttonLabel: '选择文件夹',
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('onset:select-brand-logo', async (event, requested: unknown): Promise<string | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner !== mainWindow() || event.senderFrame !== event.sender.mainFrame) return null;
    let defaultPath: string | undefined;
    if (typeof requested === 'string' && path.isAbsolute(requested)) {
      try {
        const st = fs.statSync(requested);
        defaultPath = st.isDirectory() ? requested : path.dirname(requested);
      } catch {
        // 路径已移动或不存在时回落系统默认目录。
      }
    }
    const result = await dialog.showOpenDialog(owner, {
      title: '选择自定义品牌 Logo · Select Brand Logo',
      buttonLabel: '选择 Logo',
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: 'Brand Logo (SVG / PNG / WebP / JPG)', extensions: ['svg', 'png', 'webp', 'jpg', 'jpeg'] }],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle(
    'onset:select-publish-file',
    async (event, kind: unknown, requested: unknown): Promise<string | null> => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || owner !== mainWindow() || event.senderFrame !== event.sender.mainFrame) return null;
      let defaultPath: string | undefined;
      if (typeof requested === 'string' && path.isAbsolute(requested)) {
        try {
          const st = fs.statSync(requested);
          defaultPath = st.isDirectory() ? requested : path.dirname(requested);
        } catch {
          // 路径不存在时交由系统使用默认目录。
        }
      }
      const config =
        kind === 'bundle'
          ? {
              title: '导入便携发布包 · Import Publish Bundle',
              buttonLabel: '导入发布包',
              filters: [{ name: 'OnSet 发布包 (.onset-publish.zip)', extensions: ['zip'] }],
            }
          : kind === 'cover'
            ? {
                title: '选择封面图片 · Select Cover Image',
                buttonLabel: '选择封面',
                filters: [{ name: '封面图片 (PNG / JPG / WebP)', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
              }
            : {
                title: '选择本地视频 · Select Local Video',
                buttonLabel: '选择视频',
                filters: [
                  { name: '视频文件 (MP4 / MOV / MKV / WebM)', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] },
                ],
              };
      const result = await dialog.showOpenDialog(owner, {
        ...config,
        defaultPath,
        properties: ['openFile'],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  );
}
