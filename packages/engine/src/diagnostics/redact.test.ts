import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isSensitiveKey,
  REDACTED,
  redactArgs,
  redactConfText,
  redactObject,
  redactText,
  summarizeGlobalConfig,
} from './redact';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-diag-redact-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('diagnostics redaction pipeline', () => {
  it('redacts common provider key prefixes and tokens in plain text', () => {
    const samples = [
      'openai key sk-proj-abc1234567890xyz leaked',
      'anthropic key sk-ant-api03-abcdef1234567890 leaked',
      'github classic ghp_1234567890abcdef123456 leaked',
      'github oauth gho_abcdef1234567890abcdef leaked',
      'github fine github_pat_11AAABBBCCC1234567890 leaked',
      'slack xoxb-1234567890-abcdef123456 leaked',
      'google AIzaSyD1234567890abcdef1234567890 leaked',
      'aws AKIAIOSFODNN7EXAMPLE leaked',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U leaked',
    ];
    for (const sample of samples) {
      const out = redactText(sample);
      expect(out).toContain(REDACTED);
      expect(out).not.toMatch(/sk-proj-|sk-ant-|ghp_|gho_|github_pat_|xoxb-|AIza|AKIA|eyJhbGci/);
    }
  });

  it('redacts Bearer, Basic, Authorization, Cookie headers and URL credentials/query params', () => {
    const log = [
      'Authorization: Bearer super-secret-bearer-token-999',
      'Proxy-Authorization: Basic dXNlcjpwYXNzMTIz',
      'Cookie: session=abc123; sid=xyz789',
      'Set-Cookie: token=mycookieval; HttpOnly',
      'proxy=http://alice:hunter2@proxy.internal:8080/path',
      'request https://api.example.com/v1/chat?model=gpt&api_key=MYKEY123&token=TOK456&safe=ok',
    ].join('\n');

    const out = redactText(log);
    for (const secret of [
      'super-secret-bearer-token-999',
      'dXNlcjpwYXNzMTIz',
      'abc123',
      'xyz789',
      'mycookieval',
      'alice:hunter2',
      'hunter2',
      'MYKEY123',
      'TOK456',
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('https://api.example.com/v1/chat?model=gpt&api_key=[REDACTED]&token=[REDACTED]&safe=ok');
    expect(out).toContain('http://[REDACTED]:[REDACTED]@proxy.internal:8080/path');
  });

  it('redacts PEM private keys across multiple lines', () => {
    const pem = [
      'before',
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEAnFakePrivateKeyMaterial123456',
      'MoreBase64SecretDataHere7890',
      '-----END RSA PRIVATE KEY-----',
      'after',
    ].join('\n');
    const out = redactText(pem);
    expect(out).toBe(`before\n${REDACTED}\nafter`);
    expect(out).not.toContain('FakePrivateKeyMaterial');
  });

  it('redacts nested JSON objects and multi-line JSON logs while preserving token metrics', () => {
    const obj = {
      name: 'prod',
      author: 'chouheiwa',
      apiKey: 'secret-api-key-val',
      nested: {
        access_token: 'tok-999',
        clientSecret: 'sec-888',
        db_password: 'pw-777',
        private_key: 'priv-666',
        cookie: 'sid=555',
        authHeader: 'Bearer abcdef123',
        input_tokens: 12345,
        output_tokens: 678,
        cached_input_tokens: 9000,
        note: 'failed with OPENAI_API_KEY=plain-env-secret',
      },
    };
    const redacted = redactObject(obj) as Record<string, any>;
    expect(redacted.author).toBe('chouheiwa');
    expect(redacted.apiKey).toBe(REDACTED);
    expect(redacted.nested.access_token).toBe(REDACTED);
    expect(redacted.nested.clientSecret).toBe(REDACTED);
    expect(redacted.nested.db_password).toBe(REDACTED);
    expect(redacted.nested.private_key).toBe(REDACTED);
    expect(redacted.nested.cookie).toBe(REDACTED);
    expect(redacted.nested.authHeader).toBe(REDACTED);
    expect(redacted.nested.input_tokens).toBe(12345);
    expect(redacted.nested.output_tokens).toBe(678);
    expect(redacted.nested.cached_input_tokens).toBe(9000);
    expect(redacted.nested.note).not.toContain('plain-env-secret');

    const jsonLog = JSON.stringify(obj, null, 2);
    const textRedacted = redactText(jsonLog);
    for (const secret of [
      'secret-api-key-val',
      'tok-999',
      'sec-888',
      'pw-777',
      'priv-666',
      'sid=555',
      'plain-env-secret',
    ]) {
      expect(textRedacted).not.toContain(secret);
    }
    // 脱敏后的 JSON 文本仍然合法可解析
    const reparsed = JSON.parse(textRedacted);
    expect(reparsed.nested.input_tokens).toBe(12345);
    expect(reparsed.apiKey).toBe(REDACTED);
  });

  it('redacts env assignments, conf files, and CLI flags', () => {
    const conf = [
      '# project config',
      'ORCHESTRATOR=claude',
      'OPENAI_API_KEY=my-openai-secret',
      'MY_PASSWD=super-pass',
      'AUTH_TOKEN="quoted secret token"',
      'NETWORK_PROXY=http://user:pass123@127.0.0.1:7890',
    ].join('\n');
    const out = redactConfText(conf);
    expect(out).toContain('ORCHESTRATOR=claude');
    expect(out).toContain(`OPENAI_API_KEY=${REDACTED}`);
    expect(out).toContain(`MY_PASSWD=${REDACTED}`);
    expect(out).toContain(`AUTH_TOKEN=${REDACTED}`);
    expect(out).toContain(`NETWORK_PROXY=http://${REDACTED}:${REDACTED}@127.0.0.1:7890`);
    expect(out).not.toContain('my-openai-secret');
    expect(out).not.toContain('super-pass');
    expect(out).not.toContain('quoted secret token');
    expect(out).not.toContain('pass123');

    const args = redactArgs([
      '--api-key',
      'top-secret-1',
      '--token=top-secret-2',
      '-H',
      'Authorization: Bearer xyz999',
      '--model',
      'sonnet',
    ]);
    expect(args).toEqual([
      '--api-key',
      REDACTED,
      `--token=${REDACTED}`,
      '-H',
      `Authorization: ${REDACTED}`,
      '--model',
      'sonnet',
    ]);
    expect(isSensitiveKey('MY_APIKEY')).toBe(true);
    expect(isSensitiveKey('PRIVATE_KEY')).toBe(true);
    expect(isSensitiveKey('ORCHESTRATOR')).toBe(false);
  });

  it('summarizes global settings and director services without leaking keys or ciphertext', () => {
    const dir = tempDir();
    const settingsPath = path.join(dir, 'settings.conf');
    const agentDir = path.join(dir, 'agent');
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(
      settingsPath,
      'ORCHESTRATOR=director\nNETWORK_PROXY=http://me:secretpw@127.0.0.1:7890\nCUSTOM_TOKEN=tok-should-redact\n',
    );
    fs.writeFileSync(
      path.join(agentDir, 'services.json'),
      JSON.stringify({
        active: 'svc-1',
        services: [
          {
            id: 'svc-1',
            name: 'DeepSeek',
            preset: 'deepseek',
            protocol: 'openai',
            base_url: 'https://user:pw@api.deepseek.com',
            model: 'deepseek-v4-pro',
            vision: false,
            key: 'sk-plain-super-secret-value',
          },
          {
            id: 'svc-2',
            name: 'Encrypted',
            preset: 'anthropic',
            protocol: 'anthropic',
            base_url: 'https://api.anthropic.com',
            model: 'claude-sonnet-5-5',
            vision: true,
            enc: 'v1:encrypted-ciphertext-must-not-leak',
          },
        ],
      }),
    );

    const summary = summarizeGlobalConfig({ ONSET_SETTINGS_FILE: settingsPath, ONSET_AGENT_DIR: agentDir });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('sk-plain-super-secret-value');
    expect(serialized).not.toContain('encrypted-ciphertext-must-not-leak');
    expect(serialized).not.toContain('secretpw');
    expect(serialized).not.toContain('tok-should-redact');
    expect(serialized).toContain('"has_key":true');
    expect(serialized).toContain('"encrypted":true');
    expect(serialized).toContain('"ORCHESTRATOR":"director"');
  });

  it('handles embedded @ in URL passwords, inline multi-value Cookie headers, non-string JSON secrets, nested escaped JSON, truncated JSON, and large non-URL strings linearly', () => {
    // 1. 密码内嵌多个 @，不得越过 authority 边界
    const urlOut = redactText('proxy=http://alice:p@ss@tail@proxy.internal:8080/path?x=1#frag');
    expect(urlOut).toBe(`proxy=http://${REDACTED}:${REDACTED}@proxy.internal:8080/path?x=1#frag`);
    expect(urlOut).not.toContain('tail');

    // 2. 带日志前缀的多键值行内 Cookie 头必须全部脱敏
    const cookieOut = redactText('2026-12-08 HTTP Cookie: theme=light; sid=q7Vr9pLm2nX5');
    expect(cookieOut).toContain(`HTTP Cookie: ${REDACTED}`);
    expect(cookieOut).not.toContain('q7Vr9pLm2nX5');
    expect(cookieOut).not.toContain('sid=');

    // 3. 非字符串 JSON 敏感值（如数值密码）需隐藏，数值 token 用量保留
    const numJsonOut = redactText('{"password":123456,"api_token":987654,"input_tokens":420}');
    expect(numJsonOut).not.toContain('123456');
    expect(numJsonOut).not.toContain('987654');
    expect(JSON.parse(numJsonOut)).toMatchObject({ password: REDACTED, api_token: REDACTED, input_tokens: 420 });

    // 4. JSON 字符串内再次转义的敏感字段
    const nestedJson = JSON.stringify({
      kind: 'text',
      text: JSON.stringify({ password: 'nested-secret-99', ok: true }),
    });
    const nestedOut = redactText(nestedJson);
    expect(nestedOut).not.toContain('nested-secret-99');
    expect(JSON.parse(JSON.parse(nestedOut).text)).toEqual({ password: REDACTED, ok: true });

    // 5. 未闭合的截断 JSON 敏感值
    const truncatedJsonOut = redactText('{"cookie":"session=secret-unclosed-val' + 'x'.repeat(100));
    expect(truncatedJsonOut).not.toContain('secret-unclosed-val');

    // 6. 线性时间性能验证：160 KB 连续字母/点号与含 =/: 的长串均无回溯卡顿
    const start = Date.now();
    const big = 'a.'.repeat(80_000);
    expect(redactText(big)).toBe(big);
    const bigEq = `${'a.'.repeat(80_000)} = 1`;
    expect(redactText(bigEq)).toBe(bigEq);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
