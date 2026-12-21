/**
 * `tool_search` 领域分类目录与工具名→分类映射。
 * 从 `toolsmcp_policy.ts` 拆出以保持单文件简洁（≤ 400 行）。
 */

export interface ToolCategorySpec {
  id: string;
  label: string;
  keywords: readonly string[];
}

/** tool_search 领域分类目录（同时用于 category 筛选、中文关键词召回与 "*" 分组索引）。 */
export const ToolCategories: readonly ToolCategorySpec[] = [
  { id: 'voice', label: '配音与音色', keywords: ['配音', '音色', '声音', '朗读', '语音', 'tts', 'voice'] },
  { id: 'align', label: '对齐与时间轴', keywords: ['对齐', '字幕', '时间轴', '短语', '时长', 'srt', 'align'] },
  { id: 'audio', label: '音频与混音', keywords: ['音频', '混音', 'bgm', '响度', 'audio'] },
  {
    id: 'beat',
    label: '卡点与节拍',
    keywords: ['卡点', '节拍', '小节', 'bpm', 'beat', '编曲', '配乐', 'score', 'musicscore'],
  },
  { id: 'song', label: '歌曲讲解', keywords: ['歌曲', '唱词', '歌词', '翻唱', 'song'] },
  {
    id: 'story',
    label: '讲故事与连载',
    keywords: [
      '故事',
      '连载',
      '设定集',
      '大纲',
      '伏笔',
      '前情',
      '剧场',
      'story',
      'bible',
      'ledger',
      'outline',
      'episode',
    ],
  },
  {
    id: 'launch',
    label: '产品发布与宣传片',
    keywords: [
      '产品发布',
      '发布',
      '宣传片',
      '品牌片',
      '快切',
      '官网',
      '产品演示',
      'launch',
      'promo',
      'hypercut',
      'brief',
      'storyboard',
    ],
  },
  {
    id: 'scene',
    label: '分镜与渲染',
    keywords: ['镜头', '分镜', '渲染', '抽帧', '接缝', '舞台', '机位', 'scene', 'stage'],
  },
  {
    id: 'validate',
    label: '校验与复查',
    keywords: ['校验', '复查', '验收', '阅读时长', '发布', '规格', 'validate', 'review'],
  },
  {
    id: 'delivery',
    label: '拼接与导出',
    keywords: ['拼接', '导出', '导入', '归档', '成片', '拆分', '分集', '多集', 'concat', 'export', 'split'],
  },
  { id: 'film_style', label: '整片风格', keywords: ['风格', '整片风格', '画风', '参考图', 'style'] },
  {
    id: 'motion_effect',
    label: '动效与镜头模式库',
    keywords: ['动效', '动画', '转场', '特效', '镜头模式', '模式', 'motion', 'pattern', 'shot'],
  },
  { id: 'asset', label: '素材采集与图库', keywords: ['素材', '采集', '网页', '截图', 'logo', '图库', 'asset'] },
  {
    id: 'media',
    label: 'AI 生成与媒体质检',
    keywords: ['生图', '生视频', '多模态', '质检', '帧检', '分层', '视差', '2.5d', 'layer', 'media'],
  },
  { id: 'sfx', label: '音效', keywords: ['音效', 'freesound', '声音素材', 'sfx'] },
  { id: 'font', label: '字体', keywords: ['字体', '免费商用字体', 'font'] },
  { id: 'brand_kit', label: '品牌包', keywords: ['品牌包', '品牌', '配色', '视觉规范', 'brand'] },
  { id: 'series', label: '专栏与系列', keywords: ['系列', '专栏', '合集', '同步素材', '模版', 'series'] },
  { id: 'cast', label: '多角色对话', keywords: ['多角色', '对白', '对话', '角色', 'cast', 'dialogue'] },
  { id: 'review_comments', label: '审片批注', keywords: ['批注', '审片', '评论', '反馈', 'comment'] },
  { id: 'presenter', label: '数字人与出镜', keywords: ['数字人', '出镜', '字幕修补', 'presenter'] },
  { id: 'recreate', label: '复刻分析', keywords: ['复刻', '扒片', '拆解', '对比', 'recreate'] },
  { id: 'memory', label: '渲染记忆', keywords: ['记忆', '经验', '偏好', '沉淀', '复盘', 'memory'] },
  { id: 'studio', label: '客户端交互', keywords: ['界面', '页面', '确认', '提问', '关卡', '步骤', '弹窗', 'studio'] },
  { id: 'config', label: '配置与用量', keywords: ['配置', '阶段', '清单', '用量', 'token', '费用', 'config', 'usage'] },
  { id: 'plugin', label: '第三方站插件', keywords: ['插件', '第三方', '扩展站', 'plugin', 'station'] },
];

const categoryById = new Map(ToolCategories.map((c) => [c.id, c]));

/** 把工具名映射到所属领域分类（用于 tool_search 分组与检索）。 */
export function toolCategory(name: string, external?: boolean): ToolCategorySpec {
  if (external) return categoryById.get('plugin')!;
  if (name.startsWith('voice_')) return categoryById.get('voice')!;
  if (name.startsWith('align_') || name === 'timing_report' || name === 'phrase_frames')
    return categoryById.get('align')!;
  if (name.startsWith('audio_')) return categoryById.get('audio')!;
  if (name.startsWith('beat_') || name === 'validate_beat') return categoryById.get('beat')!;
  if (name.startsWith('song_') || name === 'validate_song') return categoryById.get('song')!;
  if (name.startsWith('story_')) return categoryById.get('story')!;
  if (name.startsWith('launch_')) return categoryById.get('launch')!;
  if (
    name.startsWith('scene_') ||
    name.startsWith('stage_') ||
    name === 'shared_component_promote' ||
    name === 'hyperframes'
  )
    return categoryById.get('scene')!;
  if (name.startsWith('review_comments_')) return categoryById.get('review_comments')!;
  if (name.startsWith('cast_') || name.startsWith('dialogue_') || name === 'validate_cast')
    return categoryById.get('cast')!;
  if (name.startsWith('validate_') || name === 'review' || name.startsWith('review_'))
    return categoryById.get('validate')!;
  if (
    name === 'concat' ||
    name === 'archive' ||
    name.startsWith('split_') ||
    name.startsWith('project_export_') ||
    name.startsWith('project_import_')
  ) {
    return categoryById.get('delivery')!;
  }
  if (name.startsWith('film_style_')) return categoryById.get('film_style')!;
  if (name.startsWith('motion_effect_') || name.startsWith('patterns_') || name.startsWith('shot_'))
    return categoryById.get('motion_effect')!;
  if (name.startsWith('asset_') || name.startsWith('assets_')) return categoryById.get('asset')!;
  if (name.startsWith('media_') || name.startsWith('layer_')) return categoryById.get('media')!;
  if (name.startsWith('sfx_')) return categoryById.get('sfx')!;
  if (name.startsWith('font_')) return categoryById.get('font')!;
  if (name.startsWith('brand_kit_')) return categoryById.get('brand_kit')!;
  if (name.startsWith('series_')) return categoryById.get('series')!;
  if (name.startsWith('presenter_')) return categoryById.get('presenter')!;
  if (name.startsWith('recreate_')) return categoryById.get('recreate')!;
  if (name.startsWith('memory_')) return categoryById.get('memory')!;
  if (name.startsWith('studio_')) return categoryById.get('studio')!;
  return categoryById.get('config')!;
}
