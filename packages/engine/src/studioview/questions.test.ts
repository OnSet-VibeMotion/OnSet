import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  formatQuestionAnswers,
  isQuestionAnswersSummary,
  listQuestionRequests,
  normalizeQuestionInput,
  normalizeQuestionResponse,
  questionsDir,
  submitQuestionResponse,
  waitQuestionResponse,
  writeQuestionRequest,
  writeQuestionResponse,
} from './questions';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-studioview-q-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('studioview questions schema & inbox', () => {
  it('validates and normalizes multi-question inputs with deduplicated ids and camelCase tolerance', () => {
    const got = normalizeQuestionInput({
      title: ' 开工前确认 ',
      questions: [
        {
          id: 'tone',
          header: '节奏',
          question: '整体节奏偏哪种？',
          options: [
            { label: '冷静克制', description: '高信息密度', recommended: true },
            { label: '轻松聊天' },
            { label: '冷静克制' }, // 去重
          ],
        },
        {
          id: 'tone', // 重名自动消重
          question: '重点保留哪些模块？',
          multiSelect: true,
          allowOther: true,
          options: ['原理拆解', '实测对比'],
        },
      ],
    });
    expect(got.title).toBe('开工前确认');
    expect(got.questions.map((q) => q.id)).toEqual(['tone', 'tone_2']);
    expect(got.questions[0].options).toEqual([
      { label: '冷静克制', description: '高信息密度', recommended: true },
      { label: '轻松聊天' },
    ]);
    expect(got.questions[1].multi_select).toBe(true);
    expect(got.questions[1].options.map((o) => o.label)).toEqual(['原理拆解', '实测对比']);

    expect(() => normalizeQuestionInput({ questions: [] })).toThrow(/至少提供 1 个问题/);
    expect(() =>
      normalizeQuestionInput({ questions: Array.from({ length: 7 }, () => ({ question: 'q', options: ['a', 'b'] })) }),
    ).toThrow(/最多提 6 个问题/);
    expect(() => normalizeQuestionInput({ questions: [{ question: 'q', options: ['only-one'] }] })).toThrow(
      /至少需要 2 个不同选项/,
    );
  });

  it('validates required answers, combines multi-select with other text, and formats readable summaries', () => {
    const req = writeQuestionRequest(tmp, {
      title: '制作规格',
      questions: [
        {
          id: 'opening',
          header: '开场',
          question: '选哪种开场？',
          options: [{ label: '数据反差' }, { label: '故事悬念' }],
        },
        {
          id: 'focus',
          header: '重点',
          question: '保留哪些章节？',
          multi_select: true,
          options: [{ label: '原理' }, { label: '案例' }],
        },
        {
          id: 'extra',
          header: '可选',
          question: '附加需求？',
          required: false,
          options: [{ label: '加字幕' }, { label: '不加' }],
        },
      ],
    });
    expect(() =>
      normalizeQuestionResponse(req, {
        status: 'answered',
        answers: [{ question_id: 'opening', selected: ['数据反差'] }],
      }),
    ).toThrow(/重点/);

    const resp = normalizeQuestionResponse(req, {
      status: 'answered',
      answers: [
        { question_id: 'opening', selected: ['数据反差'] },
        { question_id: 'focus', selected: ['原理', '案例'], other: '加一页结论对比' },
      ],
      note: '封面控制在 10 字以内',
    });
    expect(resp.answer_map).toEqual({
      opening: '数据反差',
      focus: ['原理', '案例', '加一页结论对比'],
    });
    const text = formatQuestionAnswers(req, resp);
    expect(text).toContain('已完成「制作规格」（2/3 题）');
    expect(text).toContain('1. [开场]：数据反差');
    expect(text).toContain('2. [重点]：原理、案例；补充：加一页结论对比');
    expect(text).toContain('补充说明：封面控制在 10 字以内');
    // 卡片答案摘要要被认出来：审核关卡确认（confirmGateFromChat）据此拒绝把卡片选项当用户亲口确认。
    expect(isQuestionAnswersSummary(text)).toBe(true);
    expect(isQuestionAnswersSummary(formatQuestionAnswers(req, { status: 'skipped' }))).toBe(true);
    expect(isQuestionAnswersSummary(formatQuestionAnswers(req, { status: 'expired' }))).toBe(true);
    expect(isQuestionAnswersSummary('分镜看过了，确认，开始渲染')).toBe(false);
    expect(isQuestionAnswersSummary('我觉得第 3 镜要改')).toBe(false);
  });

  it('wakes up immediately when a response file arrives and ignores duplicate writes', async () => {
    const req1 = writeQuestionRequest(tmp, { questions: [{ question: 'Q1', options: ['A', 'B'] }] });
    const req2 = writeQuestionRequest(tmp, { questions: [{ question: 'Q2', options: ['C', 'D'] }] });
    expect(listQuestionRequests(tmp).map((x) => x.request.id)).toEqual([req1.id, req2.id]);

    const waiting = waitQuestionResponse(tmp, req1.id, 10);
    setTimeout(() => {
      expect(writeQuestionResponse(tmp, req1.id, { status: 'answered', answer_map: { q1: 'A' } })).toBe(true);
      expect(writeQuestionResponse(tmp, req1.id, { status: 'skipped' })).toBe(false);
    }, 20);
    const outcome = await waiting;
    expect(outcome).toEqual({ kind: 'response', response: { status: 'answered', answer_map: { q1: 'A' } } });
  });

  it('writes deferred marker when timeoutMs elapses and exits promptly on abort', async () => {
    const req = writeQuestionRequest(tmp, { questions: [{ question: 'Q1', options: ['A', 'B'] }] });
    const deferred = await waitQuestionResponse(tmp, req.id, 10, undefined, 25);
    expect(deferred).toEqual({ kind: 'deferred' });
    expect(listQuestionRequests(tmp)[0]).toMatchObject({ answered: false, deferred: true });

    const req2 = writeQuestionRequest(tmp, { questions: [{ question: 'Q2', options: ['A', 'B'] }] });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);
    expect(await waitQuestionResponse(tmp, req2.id, 10, controller.signal, 5000)).toEqual({ kind: 'aborted' });
  });

  it('rejects selected values outside declared options and handles prototype-key question ids safely', () => {
    const req = writeQuestionRequest(tmp, {
      questions: [
        { id: 'constructor', header: '构造', question: '选一个', allow_other: false, options: ['A', 'B'] },
        { id: '__proto__', header: '原型', question: '再选一个', options: ['X', 'Y'] },
      ],
    });
    expect(() =>
      normalizeQuestionResponse(req, {
        status: 'answered',
        answers: [
          { question_id: 'constructor', selected: ['C'] },
          { question_id: '__proto__', selected: ['X'] },
        ],
      }),
    ).toThrow(/无效选项：C/);

    const ok = normalizeQuestionResponse(req, {
      status: 'answered',
      answers: [
        { question_id: 'constructor', selected: ['A'] },
        { question_id: '__proto__', selected: ['Y'] },
      ],
    });
    expect(Object.hasOwn(ok.answer_map!, 'constructor')).toBe(true);
    expect(ok.answer_map!.constructor).toBe('A');
    expect(Object.hasOwn(ok.answer_map!, '__proto__')).toBe(true);
    expect(ok.answer_map!['__proto__']).toBe('Y');
  });

  it('rolls back live claim when response commit fails so retry succeeds, and never rejects unknown settled marker as already_answered', () => {
    const req = writeQuestionRequest(tmp, { questions: [{ question: '重试测试', options: ['A', 'B'] }] });
    const respPath = path.join(questionsDir(tmp), `${req.id}.response.json`);
    const settledPath = path.join(questionsDir(tmp), `${req.id}.settled.json`);

    // 用同名目录阻塞 response 文件写入，模拟磁盘写入失败。
    fs.mkdirSync(respPath);
    expect(() => submitQuestionResponse(tmp, req.id, { status: 'answered', answer_map: { q1: 'A' } })).toThrow();
    expect(fs.existsSync(settledPath)).toBe(false);

    // 移除阻塞后列表仍未标记为已回答，且重试可正常走 live 提交，二次重复提交返回 already_answered。
    fs.rmdirSync(respPath);
    expect(listQuestionRequests(tmp).find((x) => x.request.id === req.id)?.answered).toBe(false);
    expect(submitQuestionResponse(tmp, req.id, { status: 'answered', answer_map: { q1: 'A' } })).toBe('live');
    expect(listQuestionRequests(tmp).find((x) => x.request.id === req.id)?.answered).toBe(true);
    expect(submitQuestionResponse(tmp, req.id, { status: 'answered', answer_map: { q1: 'B' } })).toBe(
      'already_answered',
    );

    // 归属未知的空 settled 标记不得被误判为 live / already_answered，应安全走 deferred 续接。
    const req2 = writeQuestionRequest(tmp, { questions: [{ question: '未知标记', options: ['X', 'Y'] }] });
    fs.writeFileSync(path.join(questionsDir(tmp), `${req2.id}.settled.json`), '');
    expect(submitQuestionResponse(tmp, req2.id, { status: 'answered', answer_map: { q1: 'X' } })).toBe('deferred');

    // 已有完整 live 归属标记（模拟另一进程正在 rename 落盘中）：并发提交必须返回 already_answered，不得误报 deferred 双重投递。
    const req3 = writeQuestionRequest(tmp, { questions: [{ question: '并发 live', options: ['M', 'N'] }] });
    fs.writeFileSync(path.join(questionsDir(tmp), `${req3.id}.settled.json`), '{"by":"live"}\n');
    expect(submitQuestionResponse(tmp, req3.id, { status: 'answered', answer_map: { q1: 'M' } })).toBe(
      'already_answered',
    );
  });
});
