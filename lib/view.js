// 纯投影：把工具返回值变成模型读的文字和 dsh-go 原生工具卡。
// 不做 I/O，可以在单测和 presentationMeta 里直接调用。

/** 工具卡要写进对话记录，必须小。 */
const CARD_MAX_BYTES = 8 * 1024

/**
 * 把视图函数包成 presentationMeta。
 * 视图抛错、不是无损 JSON 或超过 8 KiB 时返回空对象，让工具结果照常返回。
 */
export function toolCard(build) {
  return (args, value) => {
    try {
      const text = JSON.stringify(build(args, value))
      if (text === undefined || Buffer.byteLength(text, 'utf8') > CARD_MAX_BYTES) return {}
      return { 'dsh-go/view': JSON.parse(text) }
    } catch {
      return {}
    }
  }
}

const PHASES = {
  idle: { zh: '空闲', en: 'Idle', tone: 'muted' },
  preparing: { zh: '准备固件', en: 'Preparing firmware', tone: 'info' },
  connecting: { zh: '连接 B-Link', en: 'Connecting to B-Link', tone: 'info' },
  detect: { zh: '读取设备信息', en: 'Reading device info', tone: 'info' },
  transfer: { zh: '传输固件', en: 'Transferring firmware', tone: 'info' },
  program: { zh: '设备烧录中', en: 'Programming device', tone: 'info' },
  running: { zh: '处理中', en: 'Running', tone: 'info' },
  done: { zh: '烧录完成', en: 'Flash complete', tone: 'good' },
  failed: { zh: '烧录失败', en: 'Flash failed', tone: 'bad' },
  disconnected: { zh: '链路断开', en: 'Link lost', tone: 'warn' },
}

function phaseInfo(phase) {
  return PHASES[phase] || PHASES.idle
}

function sizeText(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  return `${(n / 1024).toFixed(1)} KB`
}

/** 状态卡：一行标题 + 仅在有事发生时追加进度/固件/错误 */
export function statusView(value) {
  const zh = value.language !== 'en'
  const info = phaseInfo(value.phase)
  const phaseLabel = zh ? info.zh : info.en
  const segments = ['B-Link']
  if (!value.connected) {
    segments.push(zh ? '未连接' : 'Not connected')
  } else {
    if (value.device) segments.push(value.device)
    if (value.target) segments.push(value.target)
  }

  const children = []
  const active = !!value.busy && value.phase !== 'done'
  if (active) {
    const pct = Math.min(100, Math.max(0, Math.round(Number(value.percent) || 0)))
    const progress = { type: 'progress', value: pct, label: `${phaseLabel} ${pct}%` }
    if (info.tone !== 'muted') progress.tone = info.tone
    children.push(progress)
  }

  if (value.imageName) {
    const bits = [value.imageName]
    if (value.imageSize > 0) bits.push(sizeText(value.imageSize))
    if (value.imageCrc && value.imageCrc !== '00000000') bits.push(value.imageCrc)
    children.push({ type: 'text', text: bits.join(' · '), tone: 'muted' })
  }

  if (!active && value.lastAvailable) {
    children.push({
      type: 'text',
      text: `${zh ? '上次烧录' : 'Last burn'}：${value.lastOk ? (zh ? '成功' : 'OK') : (zh ? '失败' : 'Failed')}`,
      tone: 'muted',
    })
  }

  if (value.error) {
    children.push({ type: 'callout', text: value.error, tone: 'bad' })
  } else if (value.message) {
    children.push({ type: 'text', text: value.message, tone: 'muted' })
  }
  if (value.hint) {
    children.push({ type: 'text', text: value.hint, tone: 'muted' })
  }

  return { type: 'stack', title: segments.join(' · '), children }
}

/** 烧录结果卡：完成 / 失败 / 仍在进行三种形态。 */
export function burnView(value) {
  const zh = value.language !== 'en'
  if (!value.ok) {
    const children = [{ type: 'callout', text: value.error || (zh ? '未能开始' : 'Not started'), tone: 'bad' }]
    if (value.hint) children.push({ type: 'text', text: value.hint, tone: 'muted' })
    return { type: 'stack', title: zh ? '烧录未开始' : 'Burn not started', children }
  }

  const name = value.path || value.url || ''
  const percent = Math.min(100, Math.max(0, Math.round(Number(value.percent) || 0)))

  if (value.failed) {
    const phaseLabel = zh ? phaseInfo(value.phase).zh : phaseInfo(value.phase).en
    const children = [
      { type: 'callout', text: `${phaseLabel}：${value.message || (zh ? '烧录失败' : 'Flash failed')}`, tone: 'bad' },
    ]
    if (value.hint) children.push({ type: 'text', text: value.hint, tone: 'muted' })
    return {
      type: 'stack',
      title: zh ? `烧录失败 · ${value.target || name}` : `Flash failed · ${value.target || name}`,
      children,
    }
  }

  if (value.completed) {
    return {
      type: 'stack',
      title: zh ? `烧录完成 · ${value.target || name}` : `Flash complete · ${value.target || name}`,
      children: [
        { type: 'progress', value: 100, label: zh ? '100%' : '100%', tone: 'good' },
        {
          type: 'text',
          text: [value.imageName || name, value.target].filter(Boolean).join(' · ') || '—',
          tone: 'muted',
        },
        {
          type: 'text',
          text: value.message || (zh ? '目标板已复位' : 'Target reset'),
          tone: 'muted',
        },
      ],
    }
  }

  return {
    type: 'stack',
    title: zh ? `烧录中 · ${percent}%` : `Flashing · ${percent}%`,
    children: [{ type: 'progress', value: percent, label: `${percent}%`, tone: 'info' }],
  }
}

/** 模型读的状态摘要 */
export function statusText(value) {
  if (!value.ok) {
    return `B-Link bridge unavailable: ${value.error}${value.hint ? ` (${value.hint})` : ''}`
  }
  const parts = [
    `connected=${value.connected}`,
    `busy=${value.busy}`,
    `phase=${value.phase}`,
    `percent=${value.percent}`,
  ]
  if (value.target) parts.push(`target=${value.target}`)
  if (value.device) parts.push(`device=${value.device}`)
  if (value.imageName) parts.push(`image=${value.imageName} (${value.imageSize} B, CRC32 ${value.imageCrc})`)
  if (value.lastAvailable) parts.push(`lastResult=${value.lastOk ? 'ok' : 'failed'}`)
  if (value.error) parts.push(`error=${value.error}`)
  else if (value.message) parts.push(`message=${value.message}`)
  return `B-Link status: ${parts.join('; ')}.`
}

/** 模型读的烧录结果 */
export function burnText(value) {
  if (!value.ok) {
    return `Burn not started: ${value.error}${value.hint ? ` (${value.hint})` : ''}`
  }
  const name = value.path || value.url || ''
  const percent = Math.round(Number(value.percent) || 0)
  if (value.failed) {
    return `Burn failed for ${name}: phase=${value.phase}${value.message ? `; ${value.message}` : ''}.`
  }
  if (value.completed) {
    return `Burn complete for ${name}: target=${value.target || 'unknown'}, 100%${
      value.message ? `; ${value.message}` : ''
    }.`
  }
  return `Burn still running for ${name}: phase=${value.phase}, ${percent}%. Call blink_status for progress.`
}
