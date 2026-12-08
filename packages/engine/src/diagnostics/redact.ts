/**
 * 诊断日志敏感信息脱敏管道（Security & Privacy Redaction）。
 *
 * 所有写入磁盘的运行日志、导出的系统配置摘要、文本/JSON 诊断文件在落盘或打入 ZIP 前都必须经过这里，
 * 确保绝不泄露 API Key、Token、Cookie、Authorization、URL 凭据、PEM 私钥或原始 .env / services.json 密钥。
 */
import fs from 'node:fs';
import * as config from '../config';
import * as director from '../director';

export const REDACTED = '[REDACTED]';

const SensitiveKeyPattern =
  /(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b)|credential)/i;

const NumericTokenMetricPattern =
  /(?:^|[_-])(?:input|output|total|cached|cached_input|prompt|completion|reasoning|cache_read|cache_write|cache_creation)_tokens$/i;

/** 判断配置/环境变量/JSON 键名是否属于敏感凭据字段。 */
export function isSensitiveKey(key: string): boolean {
  return SensitiveKeyPattern.test(key);
}

function isBenignTokenCount(key: string, value: unknown): boolean {
  if (typeof value === 'number') return NumericTokenMetricPattern.test(key) || key.toLowerCase() === 'tokens';
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return NumericTokenMetricPattern.test(key);
  return false;
}

const CompletePemRe = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const OrphanPemEndRe = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
const OrphanPemBeginRe = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g;
const PemBodyLineRe = /^[ \t]*(?:[A-Za-z0-9+/=]{16,}|Proc-Type:.*|DEK-Info:.*)[ \t]*$/;

/** 脱敏完整 PEM 私钥块，以及跨截断边界残留的孤立 BEGIN/END 私钥片段。 */
export function redactPemBlocks(input: string): string {
  if (!input.includes('PRIVATE KEY-----')) return input;
  let out = input.replace(CompletePemRe, REDACTED);
  if (OrphanPemEndRe.test(out)) {
    const lines = out.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!OrphanPemEndRe.test(lines[i])) continue;
      let start = i;
      while (start > 0 && (PemBodyLineRe.test(lines[start - 1]) || lines[start - 1].trim() === '')) {
        start--;
      }
      lines.splice(start, i - start + 1, REDACTED);
      i = start;
    }
    out = lines.join('\n');
  }
  out = out.replace(OrphanPemBeginRe, REDACTED);
  return out;
}

const SchemeCharRe = /^[A-Za-z0-9+.-]$/;
const AuthorityStopChars = new Set(['/', '?', '#', ' ', '\t', '\r', '\n', '"', "'", '<', '>', ')', ']', '}', ',', ';']);

/**
 * 线性时间 O(N) 脱敏 URL 凭据：基于 `://` 扫描 authority 边界内最后一个 `@`，
 * 避免正则回溯（ReDoS），同时正确处理密码中内嵌 `@` 的情况（如 `http://user:p@ss@tail@host`）。
 */
export function redactUrlCredentials(input: string): string {
  let cursor = input.indexOf('://');
  if (cursor < 0) return input;
  let result = '';
  let lastEmit = 0;

  while (cursor >= 0) {
    // 向前回溯最多 16 字符验证合法 scheme
    let schemeStart = cursor;
    while (schemeStart > lastEmit && cursor - schemeStart < 16 && SchemeCharRe.test(input[schemeStart - 1])) {
      schemeStart--;
    }
    const validScheme = schemeStart < cursor && /[A-Za-z]/.test(input[schemeStart]);
    const authStart = cursor + 3;
    let authEnd = authStart;
    while (authEnd < input.length && !AuthorityStopChars.has(input[authEnd])) {
      authEnd++;
    }
    if (validScheme && authEnd > authStart) {
      const authority = input.slice(authStart, authEnd);
      const lastAt = authority.lastIndexOf('@');
      if (lastAt > 0) {
        const userInfo = authority.slice(0, lastAt);
        const host = authority.slice(lastAt + 1);
        if (host.length > 0) {
          const replacement = userInfo.includes(':') ? `${REDACTED}:${REDACTED}` : REDACTED;
          result += input.slice(lastEmit, authStart) + replacement + '@' + host;
          lastEmit = authEnd;
        }
      }
    }
    cursor = input.indexOf('://', authEnd);
  }
  return lastEmit === 0 ? input : result + input.slice(lastEmit);
}

// URL 查询参数中的敏感键：?api_key=xxx&token=yyy（限制前后缀长度确保 O(N) 线性时间）
const UrlQuerySecretRe =
  /([?&][a-zA-Z0-9._-]{0,64}(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|auth|signature|sig|access_key)[a-zA-Z0-9._-]{0,64}=)([^&\s"'<>#]+)/gi;

// JSON 双引号键值对（含未闭合尾部截断引号）
const JsonDoubleQuotedSecretRe =
  /("[^"\r\n]{0,128}(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^"\r\n]{0,128}"[ \t]*:[ \t]*)"(?:[^"\\]|\\.)*(?:"|$)/gi;

// JSON 非字符串敏感值（例如 {"password": 123456}）
const JsonNonStringSecretRe =
  /("([^"\r\n]{0,128}(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^"\r\n]{0,128})"[ \t]*:[ \t]*)(-?\d+(?:\.\d+)?|true|false)\b/gi;

// 字符串内转义的 JSON 敏感字段（例如 \"password\":\"secret\"）
const JsonEscapedSecretRe =
  /(\\"[^"\\\r\n]{0,128}(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^"\\\r\n]{0,128}\\"[ \t]*:[ \t]*)(?:\\"(?:[^"\\]|\\(?!"))*(?:\\"|$)|-?\d+(?:\.\d+)?)/gi;

// 单引号键值对（含未闭合尾部截断引号）
const SingleQuotedSecretRe =
  /('[^'\r\n]{0,128}(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^'\r\n]{0,128}'[ \t]*:[ \t]*)'(?:[^'\\]|\\.)*(?:'|$)/gi;

// 独立行 HTTP 头（允许包含空格与分号，例如 Authorization: Bearer ... / Cookie: a=1; b=2）
const LineHeaderSecretRe =
  /^([ \t]*(?:Authorization|Proxy-Authorization|Cookie|Set-Cookie|X-Api-Key|X-Auth-Token)[ \t]*:[ \t]*)([^\r\n]+)$/gim;

// 行内 Cookie / Set-Cookie 头：覆盖分号分隔的全部 Cookie 键值
const InlineCookieHeaderRe =
  /\b(Set-Cookie|Cookie)([ \t]*:[ \t]*)(\[REDACTED\]|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\r\n"'}\]]+)/gi;

// 其余行内 HTTP 头
const InlineHeaderSecretRe =
  /\b(Authorization|Proxy-Authorization|X-Api-Key|X-Auth-Token)([ \t]*:[ \t]*)(\[REDACTED\]|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\r\n,;"'}\]]+)/gi;

// Bearer / Basic 认证凭据
const AuthSchemeRe = /\b(Bearer|Basic)([ \t]+)(\[REDACTED\]|[A-Za-z0-9._~+/=-]{4,})/gi;

// CLI 敏感参数：--api-key xxx / --token=yyy（限制键名长度确保 O(N) 线性时间）
const CliFlagSecretRe =
  /(--?[A-Za-z0-9_-]{0,64}(?:api[-_]?key|apikey|token|secret|password|passwd|private[-_]?key|cookie|bearer|auth(?!or\b))[A-Za-z0-9_-]{0,64})([ \t]+|=)(\[REDACTED\]|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;'"}\]]+)/gi;

// 环境变量 / 配置文件 / 日志键值对：KEY=VALUE 或 key: value（限制键名长度确保 O(N) 线性时间）
const KeyValueSecretRe =
  /(\b(?:[A-Za-z_][A-Za-z0-9_.-]{0,63})?(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[A-Za-z0-9_.-]{0,64}\b)([ \t]*[=:][ \t]*)(\[REDACTED\]|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;'"}\]]+)/gi;

// 常见第三方服务商密钥前缀与 JWT
const KnownSecretPatterns: readonly RegExp[] = [
  /\bsk-(?:ant-|proj-|or-|live-|test-)?[A-Za-z0-9_-]{5,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{8,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{8,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g,
  /\bAIza[0-9A-Za-z_-]{16,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

function redactUnlessAlreadyRedacted(match: string, prefix: string, sep: string, rawVal: string): string {
  const trimmed = rawVal.trim().replace(/^['"]|['"]$/g, '');
  if (trimmed === REDACTED) return match;
  return `${prefix}${sep}${REDACTED}`;
}

/** 文本级脱敏核心（处理非结构化文本、截断 JSON、行内头与常见密钥模式，全程线性复杂度）。 */
function redactTextCore(input: string): string {
  if (!input) return input;
  let out = redactPemBlocks(input);
  out = redactUrlCredentials(out);
  if (out.includes('?') || out.includes('&')) out = out.replace(UrlQuerySecretRe, `$1${REDACTED}`);
  if (out.includes('"')) {
    out = out.replace(JsonDoubleQuotedSecretRe, `$1"${REDACTED}"`);
    out = out.replace(JsonNonStringSecretRe, (match, prefix: string, key: string, rawVal: string) =>
      isBenignTokenCount(key, rawVal) ? match : `${prefix}"${REDACTED}"`,
    );
    out = out.replace(JsonEscapedSecretRe, `$1\\"${REDACTED}\\"`);
  }
  if (out.includes("'")) out = out.replace(SingleQuotedSecretRe, `$1'${REDACTED}'`);
  if (out.includes(':')) {
    out = out.replace(LineHeaderSecretRe, (match, prefix: string, val: string) =>
      val.trim() === REDACTED ? match : `${prefix}${REDACTED}`,
    );
    out = out.replace(InlineCookieHeaderRe, redactUnlessAlreadyRedacted);
    out = out.replace(InlineHeaderSecretRe, redactUnlessAlreadyRedacted);
  }
  out = out.replace(AuthSchemeRe, redactUnlessAlreadyRedacted);
  if (out.includes('-')) out = out.replace(CliFlagSecretRe, redactUnlessAlreadyRedacted);
  if (out.includes('=') || out.includes(':')) {
    out = out.replace(KeyValueSecretRe, (match, key: string, sep: string, rawVal: string) => {
      const trimmed = rawVal.trim().replace(/^['"]|['"]$/g, '');
      if (trimmed === REDACTED) return match;
      if (isBenignTokenCount(key, trimmed)) return match;
      return `${key}${sep}${REDACTED}`;
    });
  }
  for (const pattern of KnownSecretPatterns) {
    out = out.replace(pattern, REDACTED);
  }
  return out;
}

/** 尝试将合法 JSON 对象/数组文本做结构化脱敏（含字符串字段内嵌套转义 JSON 与非字符串敏感值）。 */
function tryRedactStructuredJson(text: string, depth = 0): string | null {
  if (depth >= 6) return null;
  const trimmed = text.trim();
  if (!(trimmed.startsWith('{') && trimmed.endsWith('}')) && !(trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object') return null;
    const redacted = redactObject(parsed, new WeakSet(), depth + 1);
    const indent = text.includes('\n') ? 2 : undefined;
    const trailingNewline = text.endsWith('\n') ? '\n' : '';
    return JSON.stringify(redacted, null, indent) + trailingNewline;
  } catch {
    return null;
  }
}

/** 对任意纯文本（日志、错误堆栈、JSON/JSONL、命令行输出）执行结构化优先 + 多阶段敏感信息脱敏。 */
export function redactText(input: string): string {
  if (!input) return input;
  const pemCleaned = redactPemBlocks(input);
  const wholeJson = tryRedactStructuredJson(pemCleaned, 0);
  if (wholeJson !== null) return wholeJson;

  if (pemCleaned.includes('\n')) {
    const lines = pemCleaned.split('\n');
    let hasJsonLine = false;
    for (const line of lines) {
      const t = line.trim();
      if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
        hasJsonLine = true;
        break;
      }
    }
    if (hasJsonLine) {
      return lines
        .map((line) => {
          const jsonLine = tryRedactStructuredJson(line, 0);
          return jsonLine !== null ? jsonLine : redactTextCore(line);
        })
        .join('\n');
    }
  }
  return redactTextCore(pemCleaned);
}

/** 递归脱敏任意 JSON 对象或数组（含嵌套 JSON 字符串与非字符串敏感字段，保留数值型 token 统计）。 */
export function redactObject(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === 'string') {
    const nested = tryRedactStructuredJson(value, depth);
    return nested !== null ? nested : redactTextCore(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactObject(item, seen, depth));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key) && !isBenignTokenCount(key, item)) {
      out[key] = item === '' || item === null || item === undefined ? item : REDACTED;
      continue;
    }
    out[key] = redactObject(item, seen, depth);
  }
  return out;
}

const SensitiveFlagExact =
  /^--?(?:api[-_]?key|apikey|token|secret|password|passwd|private[-_]?key|cookie|bearer|auth|authorization|x-api-key|x-auth-token)$/i;

/** 对子进程参数数组脱敏（支持 `--token VALUE` 跨参脱敏与 `-H "Authorization: ..."`）。 */
export function redactArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  let redactNext = false;
  for (const arg of args) {
    if (redactNext) {
      out.push(REDACTED);
      redactNext = false;
      continue;
    }
    if (SensitiveFlagExact.test(arg)) {
      out.push(arg);
      redactNext = true;
      continue;
    }
    out.push(redactText(arg));
  }
  return out;
}

/** 逐行脱敏 KEY=VALUE 配置文件（如 onset.conf / settings.conf），保留注释和结构。 */
export function redactConfText(content: string): string {
  return content
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) return redactText(line);
      const eq = line.indexOf('=');
      if (eq <= 0) return redactText(line);
      const rawKey = line.slice(0, eq);
      const key = rawKey.trim().replace(/^export[ \t]+/, '');
      const val = line.slice(eq + 1);
      if (isSensitiveKey(key) && val.trim() !== '') return `${rawKey}=${REDACTED}`;
      return `${rawKey}=${redactText(val)}`;
    })
    .join('\n');
}

/** 脱敏后的制作人模型服务摘要（绝不读取或暴露 key / enc 原文）。 */
export interface DirectorServiceSummary {
  id: string;
  name: string;
  preset: string;
  protocol: string;
  base_url: string;
  model: string;
  vision: boolean;
  has_key: boolean;
  encrypted: boolean;
}

/** 读取全局配置与制作人服务的安全摘要：绝不包含原始 .env、原始 services.json 密钥或凭据。 */
export function summarizeGlobalConfig(env: Record<string, string | undefined>): Record<string, unknown> {
  const file = config.settingsFile(env);
  const globalSettings: Record<string, string> = {};
  if (file !== '' && fs.existsSync(file)) {
    try {
      const parsed = config.parseConfFile(file);
      for (const key of Object.keys(parsed).sort()) {
        const val = parsed[key];
        globalSettings[key] = isSensitiveKey(key) && val !== '' ? REDACTED : redactText(val);
      }
    } catch {
      // 配置文件损坏时不影响诊断导出。
    }
  }

  let servicesSummary = {
    file_exists: false,
    active: '',
    count: 0,
    services: [] as DirectorServiceSummary[],
  };

  const agentDir = director.defaultDir(env);
  if (agentDir !== '') {
    const svcPath = director.servicesFile(agentDir);
    if (fs.existsSync(svcPath)) {
      servicesSummary.file_exists = true;
      try {
        const raw = JSON.parse(fs.readFileSync(svcPath, 'utf8')) as {
          active?: unknown;
          services?: Array<Record<string, unknown>>;
        };
        const list = Array.isArray(raw.services) ? raw.services : [];
        servicesSummary = {
          file_exists: true,
          active: typeof raw.active === 'string' ? raw.active : '',
          count: list.length,
          services: list.map((s) => ({
            id: typeof s.id === 'string' ? s.id : '',
            name: typeof s.name === 'string' ? redactText(s.name) : '',
            preset: typeof s.preset === 'string' ? s.preset : '',
            protocol: typeof s.protocol === 'string' ? s.protocol : '',
            base_url: typeof s.base_url === 'string' ? redactText(s.base_url) : '',
            model: typeof s.model === 'string' ? s.model : '',
            vision: Boolean(s.vision),
            has_key: Boolean(
              (typeof s.key === 'string' && s.key !== '') || (typeof s.enc === 'string' && s.enc !== ''),
            ),
            encrypted: typeof s.enc === 'string' && s.enc !== '',
          })),
        };
      } catch {
        // 服务文件损坏时只报存在，不暴露原文。
      }
    }
  }

  return {
    settings_file_exists: file !== '' && fs.existsSync(file),
    settings: globalSettings,
    director_services: servicesSummary,
  };
}
