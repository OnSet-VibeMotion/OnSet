/**
 * 诊断日志敏感信息脱敏管道（Security & Privacy Redaction）。
 *
 * 所有写入磁盘的运行日志、导出的系统配置摘要、文本/JSON 诊断文件在落盘或打入 ZIP 前都必须经过这里，
 * 确保绝不泄露 API Key、Token、Cookie、Authorization、URL 凭据或原始 .env / services.json 密钥。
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

const PemPrivateKeyRe = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

// URL 凭据：scheme://user:pass@host（排除空白、斜杠、@ 与引号）
const UrlCredentialsRe = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s:@"'<>]+):([^/\s@"'<>]+)@/g;

// URL 查询参数中的敏感键：?api_key=xxx&token=yyy
const UrlQuerySecretRe =
  /([?&][a-zA-Z0-9._-]*(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|auth|signature|sig|access_key)[a-zA-Z0-9._-]*=)([^&\s"'<>#]+)/gi;

// JSON 双引号键值对："apiKey": "value" / "Authorization": "Bearer ..."
const JsonDoubleQuotedSecretRe =
  /("[^"\r\n]*(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^"\r\n]*"[ \t]*:[ \t]*)"(?:[^"\\]|\\.)*"/gi;

// 单引号键值对：'api_key': 'value'
const SingleQuotedSecretRe =
  /('[^'\r\n]*(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[^'\r\n]*'[ \t]*:[ \t]*)'(?:[^'\\]|\\.)*'/gi;

// 独立行 HTTP 头（允许包含空格，例如 Authorization: Bearer ... / Cookie: a=1; b=2）
const LineHeaderSecretRe =
  /^([ \t]*(?:Authorization|Proxy-Authorization|Cookie|Set-Cookie|X-Api-Key|X-Auth-Token)[ \t]*:[ \t]*)([^\r\n]+)$/gim;

// 行内 HTTP 头
const InlineHeaderSecretRe =
  /\b(Authorization|Proxy-Authorization|Cookie|Set-Cookie|X-Api-Key|X-Auth-Token)([ \t]*:[ \t]*)(\[REDACTED\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n,;"'}\]]+)/gi;

// Bearer / Basic 认证凭据
const AuthSchemeRe = /\b(Bearer|Basic)([ \t]+)(\[REDACTED\]|[A-Za-z0-9._~+/=-]{4,})/gi;

// CLI 敏感参数：--api-key xxx / --token=yyy
const CliFlagSecretRe =
  /(--?[A-Za-z0-9_-]*(?:api[-_]?key|apikey|token|secret|password|passwd|private[-_]?key|cookie|bearer|auth(?!or\b))[A-Za-z0-9_-]*)([ \t]+|=)(\[REDACTED\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;'"}\]]+)/gi;

// 环境变量 / 配置文件 / 日志键值对：KEY=VALUE 或 key: value（支持裸 API_KEY= / TOKEN= 与带前缀 OPENAI_API_KEY=）
const KeyValueSecretRe =
  /(\b(?:[A-Za-z_][A-Za-z0-9_.-]*)?(?:api[_-]?key|apikey|token|secret|password|passwd|private[_-]?key|privatekey|cookie|authorization|auth(?!or\b))[A-Za-z0-9_.-]*\b)([ \t]*[=:][ \t]*)(\[REDACTED\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;'"}\]]+)/gi;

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

/** 对任意纯文本（日志、错误堆栈、JSON 文本、命令行输出）执行多阶段敏感信息脱敏。 */
export function redactText(input: string): string {
  if (!input) return input;
  let out = input;
  out = out.replace(PemPrivateKeyRe, REDACTED);
  out = out.replace(UrlCredentialsRe, `$1${REDACTED}:${REDACTED}@`);
  out = out.replace(UrlQuerySecretRe, `$1${REDACTED}`);
  out = out.replace(JsonDoubleQuotedSecretRe, `$1"${REDACTED}"`);
  out = out.replace(SingleQuotedSecretRe, `$1'${REDACTED}'`);
  out = out.replace(LineHeaderSecretRe, (match, prefix: string, val: string) =>
    val.trim() === REDACTED ? match : `${prefix}${REDACTED}`,
  );
  out = out.replace(InlineHeaderSecretRe, redactUnlessAlreadyRedacted);
  out = out.replace(AuthSchemeRe, redactUnlessAlreadyRedacted);
  out = out.replace(CliFlagSecretRe, redactUnlessAlreadyRedacted);
  out = out.replace(KeyValueSecretRe, (match, key: string, sep: string, rawVal: string) => {
    const trimmed = rawVal.trim().replace(/^['"]|['"]$/g, '');
    if (trimmed === REDACTED) return match;
    if (isBenignTokenCount(key, trimmed)) return match;
    return `${key}${sep}${REDACTED}`;
  });
  for (const pattern of KnownSecretPatterns) {
    out = out.replace(pattern, REDACTED);
  }
  return out;
}

/** 递归脱敏任意 JSON 对象或数组（保留数值型 token 统计指标，替换所有敏感键与文本中的密钥）。 */
export function redactObject(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactObject(item, seen));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key) && !isBenignTokenCount(key, item)) {
      if (item === '' || item === null || item === undefined) {
        out[key] = item;
      } else {
        out[key] = REDACTED;
      }
      continue;
    }
    out[key] = redactObject(item, seen);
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
  const lines = content.split('\n');
  return lines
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

  let servicesSummary: {
    file_exists: boolean;
    active: string;
    count: number;
    services: DirectorServiceSummary[];
  } = {
    file_exists: false,
    active: '',
    count: 0,
    services: [],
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
