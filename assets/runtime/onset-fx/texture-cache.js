/**
 * onset-fx/texture-cache.js — 确定性程序化纹理 LRU 缓存（纯 ESM，零外部时钟/网络）。
 *
 * 按确定性配方键（recipeKey + version）缓存运行时生成的 CanvasTexture / DataTexture：
 * - 字节预算上限（默认 64 MiB）+ 条目数上限，超出时按真 LRU 顺序淘汰；
 * - 淘汰/覆盖/清理时自动调用 texture.dispose() 防止 WebGL 显存泄漏；
 * - 完整命中率与显存遥测（hits / misses / evictions / bytes / hitRate）。
 */
import * as THREE from 'three';

export const DEFAULT_TEXTURE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const DEFAULT_TEXTURE_CACHE_MAX_ENTRIES = 256;

function round4(n) {
  return Number.isFinite(n) ? Math.round(n * 10_000) / 10_000 : 0;
}

function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
}

/**
 * 将配方键（字符串或任意普通参数对象）与版本号规范化为无歧义的确定性二元组缓存键。
 */
export function canonicalizeRecipeKey(recipeKey, version = '1') {
  const base = typeof recipeKey === 'string' ? recipeKey : canonicalStringify(recipeKey);
  if (!base) throw new Error('ProceduralTextureCache: recipeKey must be non-empty');
  return JSON.stringify([base, String(version ?? '1')]);
}

function channelsForFormat(format) {
  if (format === THREE.AlphaFormat || format === THREE.RedFormat || format === THREE.RedIntegerFormat) return 1;
  if (format === THREE.RGFormat || format === THREE.RGIntegerFormat) return 2;
  if (format === THREE.RGBFormat || format === THREE.RGBIntegerFormat) return 3;
  return 4;
}

function bytesPerChannelForType(type) {
  if (type === THREE.FloatType || type === THREE.UnsignedIntType || type === THREE.IntType) return 4;
  if (
    type === THREE.HalfFloatType ||
    type === THREE.UnsignedShortType ||
    type === THREE.ShortType ||
    type === THREE.UnsignedShort4444Type ||
    type === THREE.UnsignedShort5551Type
  ) {
    return 2;
  }
  return 1;
}

function estimateImageBytes(image, bpp) {
  if (!image) return 0;
  if (image.data && ArrayBuffer.isView(image.data)) {
    return image.data.byteLength;
  }
  const w = Number(image.width ?? image.naturalWidth ?? image.videoWidth ?? 0);
  const h = Number(image.height ?? image.naturalHeight ?? image.videoHeight ?? 0);
  const d = Math.max(1, Number(image.depth ?? 1));
  if (w <= 0 || h <= 0) return 0;
  return Math.round(w * h * d * bpp);
}

/**
 * 确定性估算单个 Three.js 纹理占用的 GPU 显存字节数（含 mipmap 4/3 系数）。
 */
export function estimateTextureBytes(texture) {
  if (!texture || typeof texture !== 'object') return 0;

  if (Array.isArray(texture.mipmaps) && texture.mipmaps.length > 0) {
    let mipTotal = 0;
    for (const mip of texture.mipmaps) {
      if (mip?.data && ArrayBuffer.isView(mip.data)) mipTotal += mip.data.byteLength;
    }
    if (mipTotal > 0) return mipTotal;
  }

  const bpp = channelsForFormat(texture.format) * bytesPerChannelForType(texture.type);
  let baseBytes = 0;

  if (texture.isCubeTexture && Array.isArray(texture.images)) {
    for (const face of texture.images) baseBytes += estimateImageBytes(face, bpp);
  } else if (texture.image) {
    baseBytes = estimateImageBytes(texture.image, bpp);
  } else if (Array.isArray(texture.images)) {
    for (const img of texture.images) baseBytes += estimateImageBytes(img, bpp);
  }

  if (baseBytes <= 0) return 0;
  return texture.generateMipmaps === false ? baseBytes : Math.ceil((baseBytes * 4) / 3);
}

function safeDisposeTexture(texture) {
  if (texture && typeof texture.dispose === 'function') {
    texture.dispose();
    return true;
  }
  return false;
}

/**
 * 基于字节上限的确定性程序化纹理 LRU 缓存（O(1) 访问与淘汰，淘汰时自动 texture.dispose()）。
 */
export class ProceduralTextureCache {
  constructor({
    maxBytes = DEFAULT_TEXTURE_CACHE_MAX_BYTES,
    maxEntries = DEFAULT_TEXTURE_CACHE_MAX_ENTRIES,
    onEvict = null,
  } = {}) {
    this.maxBytes = Math.max(1, Math.floor(Number(maxBytes) || DEFAULT_TEXTURE_CACHE_MAX_BYTES));
    this.maxEntries = Math.max(1, Math.floor(Number(maxEntries) || DEFAULT_TEXTURE_CACHE_MAX_ENTRIES));
    this.onEvict = typeof onEvict === 'function' ? onEvict : null;

    this._entries = new Map();
    this._bytes = 0;
    this._hits = 0;
    this._misses = 0;
    this._evictions = 0;
    this._disposedCount = 0;
    this._oversizedSkips = 0;
  }

  makeKey(recipeKey, version = '1') {
    return canonicalizeRecipeKey(recipeKey, version);
  }

  has(recipeKey, version = '1') {
    return this._entries.has(this.makeKey(recipeKey, version));
  }

  get(recipeKey, version = '1') {
    const key = this.makeKey(recipeKey, version);
    const entry = this._entries.get(key);
    if (!entry) {
      this._misses += 1;
      return undefined;
    }
    this._hits += 1;
    // 刷新 LRU 顺位：移到 Map 尾部（最近使用）
    this._entries.delete(key);
    this._entries.set(key, entry);
    return entry.texture;
  }

  set(recipeKey, version, texture, { bytes = null } = {}) {
    const key = this.makeKey(recipeKey, version);
    const entryBytes = Math.max(0, Math.round(bytes != null ? Number(bytes) : estimateTextureBytes(texture)));

    const existing = this._entries.get(key);
    if (existing) {
      this._bytes -= existing.bytes;
      this._entries.delete(key);
      if (existing.texture !== texture && safeDisposeTexture(existing.texture)) {
        this._disposedCount += 1;
      }
    }

    if (entryBytes > this.maxBytes) {
      this._oversizedSkips += 1;
      return { cached: false, key, bytes: entryBytes, texture };
    }

    this._entries.set(key, { key, texture, bytes: entryBytes });
    this._bytes += entryBytes;
    this._evictIfNeeded();
    return { cached: true, key, bytes: entryBytes, texture };
  }

  getOrCreate(recipeKey, version, factory, opts = {}) {
    const key = this.makeKey(recipeKey, version);
    const existing = this._entries.get(key);
    if (existing) {
      this._hits += 1;
      this._entries.delete(key);
      this._entries.set(key, existing);
      return existing.texture;
    }
    this._misses += 1;
    if (typeof factory !== 'function') {
      throw new Error('ProceduralTextureCache.getOrCreate: factory must be a function');
    }
    const texture = factory(key);
    this.set(recipeKey, version, texture, opts);
    return texture;
  }

  delete(recipeKey, version = '1', { dispose = true } = {}) {
    const key = this.makeKey(recipeKey, version);
    const entry = this._entries.get(key);
    if (!entry) return false;
    this._entries.delete(key);
    this._bytes -= entry.bytes;
    if (dispose && safeDisposeTexture(entry.texture)) {
      this._disposedCount += 1;
    }
    return true;
  }

  clear() {
    for (const entry of this._entries.values()) {
      if (safeDisposeTexture(entry.texture)) {
        this._disposedCount += 1;
      }
    }
    this._entries.clear();
    this._bytes = 0;
  }

  dispose() {
    this.clear();
  }

  keys() {
    return [...this._entries.keys()];
  }

  get bytes() {
    return this._bytes;
  }

  get size() {
    return this._entries.size;
  }

  getStats() {
    const totalLookups = this._hits + this._misses;
    return {
      hits: this._hits,
      misses: this._misses,
      evictions: this._evictions,
      disposedCount: this._disposedCount,
      oversizedSkips: this._oversizedSkips,
      entries: this._entries.size,
      bytes: this._bytes,
      maxBytes: this.maxBytes,
      maxEntries: this.maxEntries,
      hitRate: totalLookups > 0 ? round4(this._hits / totalLookups) : 0,
    };
  }

  _evictIfNeeded() {
    while (this._entries.size > 0 && (this._bytes > this.maxBytes || this._entries.size > this.maxEntries)) {
      const oldestKey = this._entries.keys().next().value;
      const oldest = this._entries.get(oldestKey);
      this._entries.delete(oldestKey);
      this._bytes -= oldest.bytes;
      this._evictions += 1;
      if (safeDisposeTexture(oldest.texture)) {
        this._disposedCount += 1;
      }
      if (this.onEvict) {
        this.onEvict({ key: oldest.key, bytes: oldest.bytes, texture: oldest.texture });
      }
    }
  }
}

/** 创建程序化纹理 LRU 缓存实例（默认上限 64 MiB）。 */
export function createProceduralTextureCache(options = {}) {
  return new ProceduralTextureCache(options);
}
