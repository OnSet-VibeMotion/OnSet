/**
 * 可插拔音效提供方注册表（默认预注册 Freesound，支持扩展其他 CC0 音效源）。
 */
import { freesoundProvider } from './provider_freesound';
import type { SfxProvider, SfxProviderId } from './types';

const providers = new Map<SfxProviderId, SfxProvider>([[freesoundProvider.id, freesoundProvider]]);
const byPrefix = new Map<string, SfxProvider>([[freesoundProvider.prefix, freesoundProvider]]);

/** 注册或覆盖一个音效提供方。 */
export function registerSfxProvider(provider: SfxProvider): void {
  providers.set(provider.id, provider);
  byPrefix.set(provider.prefix.toLowerCase(), provider);
}

/** 按提供方 ID 或前缀查找已注册的音效提供方。 */
export function getSfxProvider(idOrPrefix: string = 'freesound'): SfxProvider {
  const key = idOrPrefix.trim().toLowerCase() || 'freesound';
  const hit = providers.get(key) ?? byPrefix.get(key);
  if (!hit) {
    throw new Error(`未知音效提供方「${idOrPrefix}」（可用：${[...providers.keys()].join('、')}）`);
  }
  return hit;
}

/** 列出全部已注册的音效提供方 ID。 */
export function listSfxProviders(): SfxProviderId[] {
  return [...providers.keys()];
}
