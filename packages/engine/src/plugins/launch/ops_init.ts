/**
 * 产品发布赛道初始化、状态与品牌简报操作（launch_init / status / brief_*）。
 * 不加入 CompactCoreOps，保证紧凑 MCP 顶层声明字节增量严格为 +0 B，按需经 tool_search / tool_call 发现。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '../../flow';
import * as launch from '../../launch';
import { bool, isParamProvided, num, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';

export function parseLaunchJsonParam(raw: string, paramName: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (trimmed === '') throw new ParamError(`${paramName} 不能为空`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new ParamError(`${paramName} 不是合法 JSON：${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParamError(`${paramName} 必须是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

export function registerLaunchInitAndBriefOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['launch'],
    summary: '产品发布与品牌宣传片（Launch Film / Product Hypercut）赛道工具',
    description:
      '管理 15–30 秒产品发布宣传片的项目配置（launch.yaml）、品牌事实与真实素材简报（launch-brief.json）、五幕快切分镜（storyboard.json）与帧精确时长表（cues.json）。',
  });

  ctx.opGroup({
    path: ['launch', 'brief'],
    summary: '品牌事实核查与真实素材简报（launch-brief.json）管理与校验',
    description:
      '读写与严格校验 production/launch/launch-brief.json，核验真实官方 Logo、产品截图、品牌色板、离线字体与可追溯卖点，杜绝伪造指标与占位图。',
  });

  ctx.op({
    name: 'launch_init',
    cli: ['launch', 'init'],
    verb: '配置产品发布项目',
    summary: '配置产品发布模式（声音形态、语言、15–30s 目标时长与 BrandKit 关联）',
    description: `在已有项目中写入或更新 launch.yaml（audio_mode 支持 music_sfx 纯音乐+音效无旁白与 voiceover 短口播，language 支持 zh 或 en，duration_seconds 需在 15–30 秒之间）。
若项目当前流程为 speech，自动将流程记录切换为 launch；若项目已应用 BrandKit，返回可直接用于 launch_brief_set() 的预填品牌配色、字体与 Logo 建议。`,
    examples: [
      'launch_init({"audio_mode": "music_sfx", "language": "zh", "duration_seconds": 24})',
      'launch_init({"audio_mode": "voiceover", "language": "en", "duration_seconds": 20, "source_url": "https://example.com"})',
    ],
    params: {
      project_root: projectRoot,
      production_mode: {
        type: 'string',
        description: '制作形态：hypercut（五幕多镜快切，默认）或 one_take（连续单舞台一镜到底 + HTML UI 复刻）',
        enum: ['hypercut', 'one_take'],
      },
      audio_mode: {
        type: 'string',
        description: '声音形态：music_sfx（纯音乐+节奏音效无旁白）或 voiceover（精炼短口播）',
        enum: ['music_sfx', 'voiceover'],
      },
      language: { type: 'string', description: '成片语言：zh（中文）或 en（英文）', enum: ['zh', 'en'] },
      duration_seconds: { type: 'integer', description: '目标总时长（15–30 秒，默认 24）' },
      brand_kit_id: { type: 'string', description: '可选：关联的品牌包 ID' },
      source_url: { type: 'string', description: '可选：产品官网 URL（仅作事实来源记录）' },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      if (!fs.existsSync(path.join(root, 'onset.conf'))) {
        throw new Error(`${root} 不是已初始化的片场项目（缺少 onset.conf）`);
      }
      const rec = flow.flowRecord(root);
      const allFlows = flow.allFlows();
      const launchFlowDef = allFlows.find((f) => f.id === launch.LaunchFlow);
      const excludedFlows = launchFlowDef?.excludes?.flows ?? [];
      const hasExcluded =
        (rec !== null && excludedFlows.includes(rec.id)) ||
        excludedFlows.some((id) => {
          const m = allFlows.find((f) => f.id === id)?.marker;
          return Boolean(m && fs.existsSync(path.join(root, m.file)));
        }) ||
        fs.existsSync(path.join(root, 'cast.yaml'));
      if (hasExcluded) {
        throw new Error(
          launchFlowDef?.excludes?.message ?? '产品发布模式不能与卡点、歌曲讲解、讲故事或多角色对话同时启用',
        );
      }

      const existing = launch.readLaunchConfig(root);
      const rawProdMode = str(p.production_mode).trim();
      const productionMode: launch.LaunchProductionMode | undefined =
        rawProdMode === 'hypercut' || rawProdMode === 'one_take' ? rawProdMode : existing?.production_mode;
      const rawAudio = str(p.audio_mode).trim();
      const audioMode: launch.LaunchAudioMode =
        rawAudio === 'music_sfx' || rawAudio === 'voiceover' ? rawAudio : (existing?.audio_mode ?? 'music_sfx');
      const rawLang = str(p.language).trim();
      const language: launch.LaunchLanguage =
        rawLang === 'zh' || rawLang === 'en' ? rawLang : (existing?.language ?? 'zh');
      let duration = existing?.duration_seconds ?? 24;
      if (isParamProvided(p, 'duration_seconds')) {
        const d = num(p.duration_seconds);
        if (!Number.isFinite(d) || d < launch.LaunchMinDurationSeconds || d > launch.LaunchMaxDurationSeconds) {
          throw new ParamError(
            `duration_seconds 必须在 ${launch.LaunchMinDurationSeconds}–${launch.LaunchMaxDurationSeconds} 秒之间`,
          );
        }
        duration = Math.round(d);
      }
      const brandKitId = isParamProvided(p, 'brand_kit_id')
        ? str(p.brand_kit_id).trim()
        : (existing?.brand_kit_id ?? '');
      const sourceUrl = isParamProvided(p, 'source_url') ? str(p.source_url).trim() : (existing?.source_url ?? '');

      const savedCfg = launch.writeLaunchConfig(root, {
        schema: 1,
        ...(productionMode ? { production_mode: productionMode } : {}),
        audio_mode: audioMode,
        language,
        duration_seconds: duration,
        ...(brandKitId ? { brand_kit_id: brandKitId } : {}),
        ...(sourceUrl ? { source_url: sourceUrl } : {}),
      });
      if (rec && rec.id === 'speech') {
        flow.recordFlow(root, { ...rec, id: launch.LaunchFlow });
      }
      const aspectRatio: launch.LaunchAspectRatio = rec?.canvas === 'vertical-9x16' ? '9:16' : '16:9';
      const brandPrefill = launch.prefillBriefFromBrandKit(root, aspectRatio);
      out.write(
        `已配置产品发布项目：${savedCfg.duration_seconds}s · ${savedCfg.language.toUpperCase()} · ${savedCfg.audio_mode}` +
          (brandPrefill ? `（已读取 BrandKit「${brandPrefill.product_name}」预填建议）` : '') +
          '\n',
      );
      return { data: { config: savedCfg, brand_kit_prefill: brandPrefill } };
    },
  });

  ctx.op({
    name: 'launch_status',
    cli: ['launch', 'status'],
    verb: '查看产品发布项目状态',
    summary: '汇总查看 launch.yaml、品牌简报核验状态、五幕分镜表与帧表进度',
    description:
      '只读返回当前产品发布项目的 launch.yaml、launch-brief.json 校验概况、storyboard.json 幕次与镜头节奏、cues.json 总帧数及 BrandKit 关联。',
    examples: ['launch_status({})', 'launch_status({"project_root": "."})'],
    params: { project_root: projectRoot },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const cfg = launch.readLaunchConfig(root);
      const briefRes = launch.readLaunchBrief(root, { checkFiles: true });
      const sbRes = launch.readLaunchStoryboard(root, briefRes.brief);
      const otRes = launch.readOneTakeBeatSheet(root, briefRes.brief);
      const cuesFile = launch.launchCuesPath(root);
      let cues: launch.LaunchCuesSummary | null = null;
      if (fs.existsSync(cuesFile)) {
        try {
          cues = JSON.parse(fs.readFileSync(cuesFile, 'utf8')) as launch.LaunchCuesSummary;
        } catch {
          cues = null;
        }
      }
      const data = {
        project_root: root,
        config: cfg,
        brief: {
          exists: fs.existsSync(briefRes.path),
          ok: briefRes.result.ok,
          path: briefRes.path,
          product_name: briefRes.brief?.product_name ?? '',
          assets: briefRes.brief?.assets.length ?? 0,
          value_props: briefRes.brief?.value_props.length ?? 0,
          errors: briefRes.result.errors,
          warnings: briefRes.result.warnings,
        },
        storyboard: {
          exists: fs.existsSync(sbRes.path),
          ok: sbRes.result.ok,
          path: sbRes.path,
          title: sbRes.storyboard?.title ?? '',
          shots: sbRes.storyboard?.shots.length ?? 0,
          total_duration_seconds: sbRes.storyboard?.total_duration_seconds ?? 0,
          errors: sbRes.result.errors,
          warnings: sbRes.result.warnings,
        },
        onetake: {
          exists: fs.existsSync(otRes.path),
          ok: otRes.result.ok,
          path: otRes.path,
          title: otRes.beatSheet?.title ?? '',
          beats: otRes.beatSheet?.beats.length ?? 0,
          duration_cv: otRes.metrics.duration_cv,
          rest_beat_count: otRes.metrics.rest_beat_count,
          errors: otRes.result.errors,
          warnings: otRes.result.warnings,
        },
        cues: cues
          ? {
              exists: true,
              fps: cues.fps,
              total_frames: cues.total_frames,
              total_duration_seconds: cues.total_duration_seconds,
              scenes: cues.scenes.length,
            }
          : { exists: false },
      };
      out.write(
        `产品发布状态：${cfg ? `${cfg.duration_seconds}s / ${cfg.language} / ${cfg.audio_mode}` : '未写 launch.yaml'}\n` +
          `品牌简报：${briefRes.brief ? `《${briefRes.brief.product_name}》（${data.brief.assets} 素材 / ${data.brief.value_props} 卖点，${briefRes.result.ok ? '校验通过' : '未通过'}）` : '尚未建立'}\n` +
          `五幕分镜：${sbRes.storyboard ? `${sbRes.storyboard.shots.length} 镜 / ${sbRes.storyboard.total_duration_seconds}s` : '尚未建立'}` +
          (cues ? ` | 帧表：${cues.total_frames} 帧 @ ${cues.fps}fps` : '') +
          '\n',
      );
      return { data };
    },
  });

  ctx.op({
    name: 'launch_brief_show',
    cli: ['launch', 'brief', 'show'],
    verb: '查看产品发布简报',
    summary: '读取当前项目的 launch-brief.json（尚未建立时返回 BrandKit 预填建议）',
    description:
      '查看 production/launch/launch-brief.json 的结构化品牌事实与核验状态；若项目尚未建立简报但已应用 BrandKit，返回预填建议。',
    examples: ['launch_brief_show({})', 'launch_brief_show({"check_files": true})'],
    params: {
      project_root: projectRoot,
      check_files: { type: 'boolean', description: '同时核验 assets 指向的本地文件是否存在', default: false },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const res = launch.readLaunchBrief(root, { checkFiles: bool(p.check_files) });
      if (!fs.existsSync(res.path)) {
        const rec = flow.flowRecord(root);
        const aspect: launch.LaunchAspectRatio = rec?.canvas === 'vertical-9x16' ? '9:16' : '16:9';
        const prefill = launch.prefillBriefFromBrandKit(root, aspect);
        out.write('尚未建立 launch-brief.json。请核实品牌与产品素材后调用 launch_brief_set({"brief_json": "..."})。\n');
        return { data: { exists: false, path: res.path, brief: null, brand_kit_prefill: prefill } };
      }
      if (!res.brief) {
        out.write(`launch-brief.json 存在但未通过校验：${res.result.errors.join('；')}\n`);
        return {
          data: {
            exists: true,
            ok: false,
            path: res.path,
            brief: null,
            errors: res.result.errors,
            warnings: res.result.warnings,
          },
        };
      }
      out.write(
        `产品发布简报《${res.brief.product_name}》：${res.brief.duration_seconds}s · ${res.brief.aspect_ratio} · ${res.brief.language.toUpperCase()} · ${res.brief.audio_mode}（${res.brief.assets.length} 素材 / ${res.brief.value_props.length} 核实卖点）\n`,
      );
      return { data: { exists: true, ok: true, path: res.path, brief: res.brief, warnings: res.result.warnings } };
    },
  });

  ctx.op({
    name: 'launch_brief_set',
    cli: ['launch', 'brief', 'set'],
    verb: '保存产品发布简报',
    summary: '严格校验并原子写入 production/launch/launch-brief.json',
    description:
      '写入或合并产品发布品牌事实简报（launch-brief.json）：校验 15–30s 时长、16:9/9:16 画幅、zh/en 语言、十六进制品牌色板、离线字体、已核实真实素材路径与可追溯卖点，禁止占位符与未核实指标。',
    examples: [
      'launch_brief_set({"brief_json": "{\\"schema\\":1,\\"product_name\\":\\"Acme\\",\\"tagline\\":\\"Ship faster\\",\\"target_audience\\":\\"Developers\\",\\"duration_seconds\\":20,\\"aspect_ratio\\":\\"16:9\\",\\"language\\":\\"en\\",\\"audio_mode\\":\\"music_sfx\\",\\"palette\\":{\\"bg\\":\\"#0b0d12\\",\\"text\\":\\"#f8fafc\\",\\"accent\\":\\"#38bdf8\\"},\\"typography\\":{\\"display_font\\":\\"Inter, sans-serif\\",\\"body_font\\":\\"Inter, sans-serif\\"},\\"assets\\":[{\\"id\\":\\"logo\\",\\"kind\\":\\"logo\\",\\"path\\":\\"assets/logo.png\\",\\"source\\":\\"user_upload\\",\\"label\\":\\"Acme Logo\\",\\"verified\\":true}],\\"value_props\\":[{\\"id\\":\\"fast\\",\\"text\\":\\"Instant local previews\\",\\"source\\":\\"Official homepage\\",\\"verified\\":true}],\\"cta\\":{\\"headline\\":\\"Try Acme today\\"}}"})',
    ],
    params: {
      project_root: projectRoot,
      brief_json: {
        type: 'string',
        description: '完整的 launch-brief.json 对象（或配合 merge: true 传局部补丁）',
        required: true,
        fileRef: true,
      },
      merge: { type: 'boolean', description: '是否与现有 launch-brief.json 按字段/ID 合并', default: false },
      check_files: { type: 'boolean', description: '写入前同时检查 assets 指向的本地文件已落盘存在', default: false },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const incoming = parseLaunchJsonParam(str(p.brief_json), 'brief_json');
      let payload: Record<string, unknown> = incoming;
      if (bool(p.merge)) {
        const existing = launch.readLaunchBrief(root).brief;
        if (!existing) throw new ParamError('merge 为 true，但当前尚未存在可合并的 launch-brief.json');
        payload = launch.mergeLaunchBrief(existing, incoming);
      }
      const saved = launch.saveLaunchBrief(root, payload, { checkFiles: bool(p.check_files) });
      out.write(
        `已保存产品发布简报《${saved.brief.product_name}》（${saved.brief.duration_seconds}s · ${saved.brief.aspect_ratio} · ${saved.brief.assets.length} 素材 / ${saved.brief.value_props.length} 卖点）\n`,
      );
      for (const w of saved.validation.warnings) out.write(`警告：${w}\n`);
      return { data: saved };
    },
  });

  ctx.op({
    name: 'launch_brief_validate',
    cli: ['launch', 'brief', 'validate'],
    verb: '校验产品发布简报',
    summary: '严格校验 launch-brief.json 结构、真实素材文件存在性与无伪造指标',
    description:
      '校验当前项目（或指定路径）的 launch-brief.json，核对品牌色板、离线字体、真实本地素材存在性（无占位图/无远程 URL）与全部卖点已核验；不通过时报错。',
    examples: ['launch_brief_validate({})', 'launch_brief_validate({"check_files": true})'],
    params: {
      project_root: projectRoot,
      file: { type: 'string', description: '可选：显式指定待校验的 launch-brief.json 路径' },
      check_files: { type: 'boolean', description: '核对 assets 指向的本地文件是否存在', default: true },
    },
    run: (p, { out }) => {
      const root = path.resolve(str(p.project_root) || '.');
      const explicit = str(p.file).trim();
      const target = explicit ? path.resolve(root, explicit) : launch.launchBriefPath(root);
      if (!fs.existsSync(target)) throw new Error(`找不到 launch-brief.json：${target}`);
      const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
      const { brief, result } = launch.validateLaunchBrief(raw, {
        projectRoot: root,
        checkFiles: isParamProvided(p, 'check_files') ? bool(p.check_files) : true,
      });
      if (!result.ok || !brief) {
        throw new Error(`launch-brief 校验未通过：\n  - ${result.errors.join('\n  - ')}`);
      }
      out.write(
        `launch-brief 校验通过：《${brief.product_name}》（${brief.assets.length} 项核实素材 / ${brief.value_props.length} 条核实卖点，${result.warnings.length} 条提示）\n`,
      );
      for (const w of result.warnings) out.write(`提示：${w}\n`);
      return { data: { ok: true, file: target, product_name: brief.product_name, warnings: result.warnings } };
    },
  });
}
