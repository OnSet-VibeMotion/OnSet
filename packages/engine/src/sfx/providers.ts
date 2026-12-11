/**
 * 可插拔音效提供方注册表（默认预注册 Freesound，支持扩展其他 CC0 音效源）。
 * - 搜索入口通过 getSfxProvider 按提供方 ID 查找；
 * - 规范音效 ID（<prefix>:<id>）拉取入口通过 getSfxProviderByPrefix 严格按前缀查找；
 * - 禁止不同提供方注册冲突前缀，彻底消除 ID 与前缀同名导致的路由歧义。
 */
import { freesoundProvider } from './provider_freesound';
import type { SfxProvider, SfxProviderId } from './types';

const providers = new Map<SfxProviderId, SfxProvider>([[freesoundProvider.id, freesoundProvider]]);
const byPrefix = new Map<string, SfxProvider>([[freesoundProvider.prefix, freesoundProvider]]);

/** 注册或覆盖一个音效提供方；若前缀已被另一提供方占用则拒绝。 */
export function registerSfxProvider(provider: SfxProvider): void {
  const id = provider.id.trim().toLowerCase();
  const prefix = provider.prefix.trim().toLowerCase();
  if (!id || !prefix) throw new Error('音效提供方的 id 与 prefix 不能为空');

  const owner = byPrefix.get(prefix);
  if (owner && owner.id.toLowerCase() !== id) {
    throw new Error(`音效前缀「${prefix}」已被提供方「${owner.id}」占用，不能重复注册给「${provider.id}」`);
  }

  const prev = providers.get(id);
  if (prev && prev.prefix.toLowerCase() !== prefix) {
    byPrefix.delete(prev.prefix.toLowerCase());
  }
  providers.set(id, provider);
  byPrefix.set(prefix, provider);
}

/** 按提供方 ID 查找已注册的音效提供方（供检索入口使用）。 */
export function getSfxProvider(id: string = 'freesound'): SfxProvider {
  const key = id.trim().toLowerCase() || 'freesound';
  const hit = providers.get(key);
  if (!hit) {
    throw new Error(`未知音效提供方「${id}」（可用：${[...providers.keys()].join('、')}）`);
  }
  return hit;
}

/** 严格按规范音效 ID 的前缀（如 fs）查找提供方（供 getSfx 拉取入口使用）。 */
export function getSfxProviderByPrefix(prefix: string): SfxProvider {
  const key = prefix.trim().toLowerCase();
  const hit = byPrefix.get(key);
  if (!hit) {
    throw new Error(`未知音效 ID 前缀「${prefix}」（可用：${[...byPrefix.keys()].join('、')}）`);
  }
  return hit;
}

/** 列出全部已注册的音效提供方 ID。 */
export function listSfxProviders(): SfxProviderId[] {
  return [...providers.keys()];
}
