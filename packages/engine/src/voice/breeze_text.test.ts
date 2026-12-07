import { describe, expect, it } from 'vitest';
import { intToChinese, normalizeBreezeText } from './breeze_text';

describe('intToChinese', () => {
  it('formats cardinals across tens, hundreds, thousands, wan and yi boundaries', () => {
    expect(intToChinese(0)).toBe('零');
    expect(intToChinese(10)).toBe('十');
    expect(intToChinese(15)).toBe('十五');
    expect(intToChinese(25)).toBe('二十五');
    expect(intToChinese(100)).toBe('一百');
    expect(intToChinese(105)).toBe('一百零五');
    expect(intToChinese(110)).toBe('一百一十');
    expect(intToChinese(1010)).toBe('一千零一十');
    expect(intToChinese(1034)).toBe('一千零三十四');
    expect(intToChinese(10000)).toBe('一万');
    expect(intToChinese(10005)).toBe('一万零五');
    expect(intToChinese(10200)).toBe('一万零二百');
    expect(intToChinese(12000)).toBe('一万二千');
    expect(intToChinese(100000)).toBe('十万');
    expect(intToChinese(100000001)).toBe('一亿零一');
    expect(intToChinese(100010000)).toBe('一亿零一万');
    expect(intToChinese(100100000)).toBe('一亿零一十万');
    expect(intToChinese(1e12)).toBeNull();
    expect(intToChinese(-1)).toBeNull();
  });
});

describe('normalizeBreezeText', () => {
  it('normalizes Chinese-context decimals, percentages, comma-grouped integers and multiplication from real regressions', () => {
    expect(normalizeBreezeText('最高综合得分竟然只有49.1 分，连满分的一半都没过。')).toBe(
      '最高综合得分竟然只有四十九点一分，连满分的一半都没过。',
    );
    expect(normalizeBreezeText('最高只有25.3 分。')).toBe('最高只有二十五点三分。');
    expect(normalizeBreezeText('中位数降到55.5 分；从 21.0 分一路跨到 62.5 分；垫底的医学计算只有47.0 分。')).toBe(
      '中位数降到五十五点五分；从二十一点零分一路跨到六十二点五分；垫底的医学计算只有四十七点零分。',
    );
    expect(normalizeBreezeText('单任务要花4.12 美元，而成本只要1.68 美元，相差约2.5 倍。')).toBe(
      '单任务要花四点一二美元，而成本只要一点六八美元，相差约二点五倍。',
    );
    expect(normalizeBreezeText('分别是 1.51 美元和 0.064 美元')).toBe('分别是一点五一美元和零点零六四美元');
    expect(normalizeBreezeText('失败率仅4.9%；失败率跳到17.4%，病历记录失败率也有14.6%。通过率中位数只有66.1%。')).toBe(
      '失败率仅百分之四点九；失败率跳到百分之十七点四，病历记录失败率也有百分之十四点六。通过率中位数只有百分之六十六点一。',
    );
    expect(normalizeBreezeText('现有1,034 道任务里，93.2% 是英文，99.8% 是纯文本，94.1% 来自美国。')).toBe(
      '现有一千零三十四道任务里，百分之九十三点二是英文，百分之九十九点八是纯文本，百分之九十四点一来自美国。',
    );
    expect(normalizeBreezeText('现有1,034道任务，得分3.5分。')).toBe('现有一千零三十四道任务，得分三点五分。');
    expect(normalizeBreezeText('先画出一张3×3的能力图谱，各占 20% 权重。')).toBe(
      '先画出一张三乘三的能力图谱，各占百分之二十权重。',
    );
    expect(normalizeBreezeText('变化 -4.9%，降温 -4.5 度，区间 21.0–62.5 分。')).toBe(
      '变化负百分之四点九，降温负四点五度，区间二十一点零–六十二点五分。',
    );
  });

  it('preserves English model versions, multi-dot versions, arXiv IDs, years and pure-English sentences', () => {
    const models =
      'DeepSeek V4.1 Flash、DeepSeek-V3.2、GPT-5.6 Luna、GPT-6.1 Sol、Claude Opus 5.5 和 Claude Fable 5.1、GLM-5.3、FP8、INT4、Kimi K3';
    expect(normalizeBreezeText(models)).toBe(models);

    expect(
      normalizeBreezeText(
        'Claude Opus 5.5 和 Claude Fable 5.1 同为48.9 分，GPT-6 Astra 45.1 分，GPT-6.1 Sol 44.5 分。',
      ),
    ).toBe(
      'Claude Opus 5.5 和 Claude Fable 5.1 同为四十八点九分，GPT-6 Astra 四十五点一分，GPT-6.1 Sol 四十四点五分。',
    );

    expect(normalizeBreezeText('Claude Opus 5.5 分别拿到高分，Llama 3.1 分支在 Python 3.12 环境运行。')).toBe(
      'Claude Opus 5.5 分别拿到高分，Llama 3.1 分支在 Python 3.12 环境运行。',
    );

    expect(normalizeBreezeText('mlx-audio 0.6.5，论文 2611.21218，地址 192.168.1.1，显存 3.5B，2025 年发布。')).toBe(
      'mlx-audio 0.6.5，论文 2611.21218，地址 192.168.1.1，显存 3.5B，2025 年发布。',
    );

    expect(normalizeBreezeText('模型3.5_instruct已发布。')).toBe('模型3.5_instruct已发布。');
    expect(normalizeBreezeText('取值分别为100,200,300。')).toBe('取值分别为100,200,300。');

    expect(normalizeBreezeText('Accuracy reached 49.1% and cost 4.12 USD on 1,034 tasks (3×3 grid).')).toBe(
      'Accuracy reached 49.1% and cost 4.12 USD on 1,034 tasks (3×3 grid).',
    );
  });
});
