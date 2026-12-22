/**
 * Web 朗读按钮（D59 / M4 收尾）：助手回复动作行的 🔊。
 *
 * 位置：`conversation.chat.assistant-actions`（官方复制/反馈同一排；契约照
 * mimo-pkg/package/client.js 的 dsh-mimo-tts 同构先例：props = {messageId, useChat, t}）。
 *
 * 行为：
 * - 点击 🔊：取该条回复文字（useChat 快照优先，DOM 兜底）→ cleanForSpeech +
 *   splitSpeechChunks（逐句独立、≤80 字，与桌宠 split_sentences 逐字同口径 →
 *   两端同文同段命中同一份服务端缓存，D97+）→ 逐段 `POST /pet/v1/tts`
 *   （同源 cookie 鉴权，session_id 拿得到就带 → 该档 D22 闸门与计次；缓存命中
 *   不计次）→ 依次 GET mp3 → Audio 连播；段间 ended 接力。
 * - 再点同一消息 = 停止（pause + revokeObjectURL）。二次点击 <200ms 验收由
 *   内容哈希缓存（服务端 cached:true）+ 浏览器 HTTP 缓存（ETag + max-age=86400）兜住。
 * - D74 起 TTS 随 core 常驻、不再有组件开关 ⇒ 按钮恒渲染；服务不可用时点击后的
 *   显式错误路径兜底——一切失败显式显示（红线 7）。
 *
 * 配置只有一份（core 的 ttsChain，红线 8）：本文件零配置。播放面纯 Web Audio，
 * 无权限 / 无 secure context 依赖，手机浏览器同样生效（设计稿 §4 远程可达性纪律）。
 */
import { cleanForSpeech, splitSpeechChunks } from '/pet/v1/client/speech-text.mjs'

const TTS_API = '/pet/v1/tts'

/* ------------------------------------------------------------ 组件预检 */


async function ttsComponentEnabled() {
  // D74：tts row 退役（服务随 core 常驻）——不再有组件开关可查，按钮恒渲染；
  // 服务不可用时点击后的显式错误路径兜底（红线 7：503 tts-unavailable 带原因）。
  return true
}

/* ------------------------------------------------------------ 播放器单例 */

const player = {
  /** 当前在播的消息 id；null = 空闲。 */
  messageId: null,
  /** 待播分段队列与游标（splitSpeechChunks 的产物）。 */
  chunks: [],
  index: 0,
  audio: null,
  url: null,
  listeners: new Set(),
  emit() {
    for (const fn of player.listeners) {
      try {
        fn()
      } catch {
        /* 订阅者异常不影响播放 */
      }
    }
  },
}

function stopPlayback() {
  if (player.audio) {
    try {
      player.audio.pause()
    } catch {
      /* 忽略 */
    }
    player.audio = null
  }
  if (player.url) {
    try {
      URL.revokeObjectURL(player.url)
    } catch {
      /* 忽略 */
    }
    player.url = null
  }
  player.messageId = null
  player.chunks = []
  player.index = 0
  player.emit()
}

function subscribe(fn) {
  player.listeners.add(fn)
  return () => player.listeners.delete(fn)
}

/** 一段文字 → 音频 blob URL（POST 合成/命中缓存 → GET mp3 字节）。 */
async function resolveAudioUrl(text, sessionId) {
  const body = { text }
  if (sessionId) body.session_id = sessionId
  let res
  try {
    res = await fetch(TTS_API, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      // cleanForSpeech 已在客户端剥掉括号舞台指示（speech-text.mjs）：请求头向服务端声明，
      // 服务端据此对「剥完没话可念」的请求直接回绝，而不是按原文把动作念出来。
      headers: { 'content-type': 'application/json', 'x-pet-strips-actions': '1' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw new Error(`语音合成请求失败：${error?.message ?? error}`)
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => null)
    const code = errBody?.error?.code ?? `HTTP ${res.status}`
    const message = errBody?.error?.message ?? ''
    throw new Error(`语音合成失败：${message || code}（${code}）`)
  }
  const data = await res.json().catch(() => null)
  if (!data?.url) throw new Error('语音合成响应缺少音频地址')
  let audioRes
  try {
    // ETag + cache-control: max-age=86400（api.ts）：二次点击走浏览器 HTTP 缓存
    audioRes = await fetch(data.url, { credentials: 'same-origin' })
  } catch (error) {
    throw new Error(`音频获取失败：${error?.message ?? error}`)
  }
  if (!audioRes.ok) throw new Error(`音频获取失败：HTTP ${audioRes.status}`)
  const blob = await audioRes.blob()
  return URL.createObjectURL(blob)
}

/** 播放一段；ended 或被 stopPlayback 暂停时返回（由调用方判断是否继续）。 */
function playAudio(url) {
  return new Promise((resolve, reject) => {
    const audio = new Audio(url)
    player.audio = audio
    player.url = url
    const detach = () => {
      audio.onended = null
      audio.onpause = null
      audio.onerror = null
    }
    audio.onended = () => {
      detach()
      resolve()
    }
    audio.onpause = () => {
      // 被停止：静默返回，由外层按 player.messageId 判断收尾
      detach()
      resolve()
    }
    audio.onerror = () => {
      detach()
      reject(new Error('音频播放失败'))
    }
    audio.play().catch((error) => {
      detach()
      reject(new Error(`音频播放失败：${error?.message ?? error}`))
    })
  })
}

/** 整条消息的分段连播；中途点击停止（messageId 置空）即静默退出。 */
async function playChunks(messageId, chunks, sessionId) {
  stopPlayback()
  player.messageId = messageId
  player.chunks = chunks
  player.index = 0
  player.emit()
  try {
    while (player.messageId === messageId && player.index < chunks.length) {
      const url = await resolveAudioUrl(chunks[player.index], sessionId)
      if (player.messageId !== messageId) return
      await playAudio(url)
      if (player.messageId !== messageId) return
      player.index += 1
    }
    if (player.messageId === messageId) stopPlayback() // 播完整条 → 归位
  } catch (error) {
    stopPlayback()
    throw error
  }
}

/* ------------------------------------------------------------ 文字提取 */

/** 从 assistant 块的文本拼出朗读内容（照 mimo blocksText）。 */
function blocksText(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** 通过 useChat 快照按 messageId 找这条助手消息的文本（照 mimo textFromSnapshot）。 */
function textFromSnapshot(useChat, messageId) {
  if (typeof useChat !== 'function' || !messageId) return ''
  try {
    return (
      useChat((snapshot) => {
        try {
          for (const key of snapshot.order) {
            const node = snapshot.nodes.get(key)
            if (!node || node.kind !== 'assistant' || !node.data) continue
            const finalNode = node.data.finalNode
            if (!finalNode || finalNode.messageId !== messageId) continue
            return blocksText(node.data.blocks)
          }
        } catch {
          /* 忽略 */
        }
        return ''
      }) ?? ''
    )
  } catch {
    return ''
  }
}

/** DOM 兜底：从动作行往上找最近的前置文本节点（照 mimo textFromDom）。 */
function textFromDom(el) {
  try {
    if (!el) return ''
    const row = el.closest('[data-turn-tail]')
    if (!row) return ''
    let sibling = row.previousElementSibling
    while (sibling) {
      const text = (sibling.innerText ?? '').trim()
      if (text) return text
      sibling = sibling.previousElementSibling
    }
    let parent = row.parentElement
    for (let depth = 0; parent && depth < 4; depth += 1, parent = parent.parentElement) {
      let prev = parent.previousElementSibling
      while (prev) {
        const text = (prev.innerText ?? '').trim()
        if (text) return text
        prev = prev.previousElementSibling
      }
    }
  } catch {
    /* 忽略 */
  }
  return ''
}

/* ------------------------------------------------------------ 按钮 */

const BUTTON_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'transparent',
  border: 'none',
  padding: '0 1px',
  margin: '0',
  height: '20px',
  width: '20px',
  color: 'inherit',
  cursor: 'pointer',
  borderRadius: '4px',
  font: 'inherit',
}

function createButton(ui) {
  const { h, useState, useEffect, useRef, useCallback } = ui
  return function WebTtsAction(props) {
    const messageId = props?.messageId
    const [playing, setPlaying] = useState(player.messageId === messageId)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [visible, setVisible] = useState(true)
    const buttonRef = useRef(null)

    useEffect(() => subscribe(() => setPlaying(player.messageId === messageId)), [messageId])

    useEffect(() => {
      let alive = true
      ttsComponentEnabled().then((enabled) => {
        if (alive) setVisible(enabled)
      })
      return () => {
        alive = false
      }
    }, [])

    // useChat 只能在渲染期调用；点击时复用这次结果，拿不到退化 DOM 兜底。
    const snapshotText = textFromSnapshot(props?.useChat, messageId)
    const resolveText = useCallback(() => snapshotText || textFromDom(buttonRef.current), [snapshotText])

    const toggle = useCallback(async () => {
      setError('')
      if (player.messageId === messageId) {
        stopPlayback()
        return
      }
      const chunks = splitSpeechChunks(resolveText())
      if (chunks.length === 0) {
        setError('这条回复没有可朗读的文字')
        return
      }
      setBusy(true)
      try {
        await playChunks(messageId, chunks, props?.sessionId ?? null)
      } catch (err) {
        setError(String(err?.message ?? err))
      } finally {
        setBusy(false)
      }
    }, [messageId, props?.sessionId, resolveText])

    if (!visible) return null
    const label = playing ? '⏹' : busy ? '…' : '🔊'
    return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
      h('button', {
        ref: buttonRef,
        type: 'button',
        title: playing ? '停止朗读' : '朗读这条回复（再次点击停止）',
        disabled: busy && !playing,
        onClick: toggle,
        'data-pet-webtts': '',
        style: { ...BUTTON_STYLE, opacity: busy && !playing ? 0.5 : 0.72 },
      }, label),
      error
        ? h('span', { role: 'status', style: { fontSize: 11, color: 'var(--destructive, #d9534f)', maxWidth: 280 } }, error)
        : null,
    )
  }
}

/* ------------------------------------------------------------ 挂载 */

/**
 * 注册朗读按钮插槽；返回卸载清理（停止播放）。
 * React 面由 voice.mjs 传入（本模块是纯 ES module，拿不到 ModuleLoader 的 require）。
 */
export function mountWebTts(ctx, ui) {
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function') return () => {}
  ctx.slots.inject('conversation.chat.assistant-actions', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.assistant-actions',
        id: 'pet-suite-webtts',
        order: 5,
        label: '朗读',
      },
      createButton(ui),
    ),
  )
  return () => {
    stopPlayback()
  }
}
