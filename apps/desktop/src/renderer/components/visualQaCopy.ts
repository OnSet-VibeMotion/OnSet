/** Bilingual Chinese / English copy for the Desktop Visual QA Inspector panel. */

export const VISUAL_QA_COPY = {
  panelTitle: '视觉质检面板 · Visual QA Inspector',
  panelSub:
    'Argus 零渲染预检、问题闭环账本、联系表/缝隙扫描/瓦片/声谱图/Blender 锁镜与 16-bit 回滚把关 / Preflight, closure ledger, visual/audio artifacts & keep-or-revert gate',
  refresh: '刷新 / Refresh',
  openProjectPrompt: '请先打开一个项目 / Open a project to inspect Visual QA.',
  loading: '正在读取质检数据… / Loading Visual QA summary…',

  preflight: {
    title: 'Argus 零渲染预检 · Argus Preflight',
    runBtn: '运行预检 / Run Preflight',
    runningBtn: '预检中… / Running…',
    notRun:
      '尚未运行预检，点击右上角按钮执行纯 CPU 白盒检查。 / Not run yet. Click Run Preflight for zero-render checks.',
    score: '评分 / Score',
    elapsed: '耗时 / Time',
    cached: '已缓存 / Cached',
    fresh: '刚刚运行 / Fresh',
    skipped: '跳过 / Skipped',
    blocking: '阻塞项 / Blocking',
    warnings: '警告 / Warnings',
    noCritics: '未匹配到可执行的零渲染检查项 / No matching zero-render critics found.',
    statusLabels: {
      pass: '通过 / PASS',
      warn: '警告 / WARN',
      fail: '失败 / FAIL',
      none: '未运行 / NOT RUN',
    },
  },

  findings: {
    title: '问题闭环账本 · Findings Closure Ledger',
    unverifiedBanner:
      '存在未验证缺口：unverified ≠ pass（未测或跳过不视为通过） / Unverified gaps present: unverified ≠ pass',
    empty: '暂无审片问题记录 / No findings recorded yet.',
    emptyFiltered: '当前筛选下没有问题条目 / No findings match this filter.',
    settleBtn: '关闭 / Settle',
    dismissBtn: '忽略 / Dismiss',
    settling: '提交中… / Updating…',
    settledToast: '已更新问题状态 / Finding updated',
    defaultSettleWhy: '已在桌面视觉质检面板核对并关闭 / Settled via Desktop Visual QA Inspector',
    defaultDismissWhy: '已在桌面视觉质检面板确认忽略 / Dismissed via Desktop Visual QA Inspector',
    unverifiedBadge: '未验证 ≠ 通过 / unverified ≠ pass',
    filters: {
      all: '全部 / All',
      open: '待处理 / Open',
      unverified: '未验证 / Unverified',
      settled: '已关闭 / Settled',
    },
  },

  media: {
    title: '视觉与音频质检产物 · Visual & Audio Artifacts',
    zoomIn: '放大 1:1 / Zoom 1:1',
    zoomOut: '适应宽度 / Fit Width',
    tabs: {
      contact: {
        label: '联系表 / Contact Sheet',
        empty: '暂无联系表（contact-sheet.png / lookdev-sheet.png） / No contact sheets generated yet.',
      },
      xt: {
        label: 'X-T 缝隙扫描 / X-T Slit-Scan',
        empty: '暂无 X-T 缝隙扫描图（xt.jpg） / No X-T slit-scan artifact generated yet.',
      },
      tiles: {
        label: '1:1 瓦片 / 1:1 Tiles',
        empty: '暂无 <=960px 无缩放瓦片切片（lookdev-tiles/） / No unscaled <=960px tiles generated yet.',
      },
      spectrogram: {
        label: '声谱图 / Spectrogram',
        empty: '暂无纯 Node 声谱图（sound-sheet.png） / No spectrogram sheet generated yet.',
      },
      blender: {
        label: 'Blender 六视图/锁镜 / Blender 6-View',
        empty: '暂无 Blender 六视图或 lock-receipt.json / No Blender 6-view sheet or shot-lock receipt found yet.',
      },
    },
    shotLockTitle: 'Shot-Lock 锁镜回执 / Shot-Lock Receipts',
    shotLockPass: '通过 / PASS',
    shotLockFail: '未通过 / FAIL',
    shotLockUnmeasured: '未测量（≠ 通过） / Unmeasured (≠ pass)',
    shotLockProof: '中间帧证据 / proof_mid',
    shotLockCrops: '1:1 局部裁剪 / <=960px Crops',
    timingPrefix: '采样标定 / Timing',
  },

  keepRevert: {
    title: 'Keep-or-Revert · 16-bit RGB 视觉回归把关',
    empty: '暂无 keep-or-revert.json 视觉回归回执 / No keep-or-revert visual diff receipt found yet.',
    sameImage: '同图短路 / Same Image',
    frames: '帧数 / Frames',
    keepBtn: '保留 / Keep',
    revertBtn: '原子回滚 / Atomic Revert',
    forceRevertBtn: '强制回滚 / Force Revert',
    reverting: '回滚中… / Reverting…',
    cancelBtn: '取消 / Cancel',
    keptToast: '已确认保留当前候选版本 / Candidate marked as kept',
    conflictTitle: '检测到外部改动冲突 / External modification conflict:',
    alreadyReverted: '该条快照已回滚 / Snapshot already reverted',
    noTargetHint: '当前回执未绑定 Activity ID 或 Blender 检查点 ID / No rollback target linked to this receipt',
    verdictLabels: {
      keep: '保留 / KEEP',
      revert: '建议回滚 / REVERT',
      noop: '无实质变化 / NOOP',
    },
    metrics: {
      largest_block: '最大块差 / largest_block',
      mean_block: '平均块差 / mean_block',
      mean_pixel: '平均像素差 / mean_pixel',
      far_pixels: '剧烈像素% / far_pixels',
      flicker: '时序闪烁 / flicker',
    },
  },
} as const;
