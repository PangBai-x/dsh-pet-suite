/**
 * 浏览器半：DSH Web GUI 输入框旁的语音输入按钮（M3.4，设计稿 D25）。
 *
 * 形态（与 dsh-duet 的 client 半同款：纯 JS + window.__ModuleLoader__，无构建链）：
 * - 注册插槽 `conversation.input.activity`（模型选择器与发送按钮之间）；
 * - 点击 → `getUserMedia` 录音 → 停止 → 重采样到 16k 单声道 → PCM16 WAV；
 * - 录音中旁边出现 ✕（取消并丢弃录音；麦克风键仍=停止并转写，2026-11-24 用户口径）；
 * - **到 60s 上限 = 整段取消丢弃**（不截断、不转写、不发请求），状态行显式说明；
 * - `POST /pet/v1/stt`（同源，带 DSH 登录 cookie；`session_id` 让插件侧按该会话
 *   所属档计 D22 闸门）→ 转写文本 `inputActions.insertText()` **填入输入框不自动
 *   发送**（可编辑，D25）；
 * - 一切失败显式显示（红线 7），不静默丢录音；到上限整段取消并由状态行说明。
 *
 * STT 归 core（红线 8）：浏览器只采集 + 上传，识别在插件侧 SttProvider 链。
 */
window.__ModuleLoader__.load({
  id: 'dsh-pet-suite',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const inject = ['slots', 'conversation']
    const MAX_SECONDS = 60
    const MAX_BYTES = 8 * 1024 * 1024

    /** 录音：MediaRecorder 采集 → decodeAudioData → OfflineAudioContext 重采样 16k。 */
    function createRecorder() {
      let stream
      let recorder
      let chunks = []
      let context
      let timer
      let stopped = false

      const release = () => {
        clearTimeout(timer)
        timer = undefined
        if (stream) {
          for (const track of stream.getTracks()) track.stop()
          stream = undefined
        }
        if (context) {
          context.close().catch(() => {})
          context = undefined
        }
      }

      return {
        /** @param {(error: Error) => void} onError 录音中设备中断 */
        async start(onError) {
          const devices = navigator.mediaDevices
          if (!devices?.getUserMedia) {
            throw new Error('当前页面无法访问麦克风（需要 HTTPS 或 localhost）')
          }
          try {
            stream = await devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
          } catch (error) {
            const name = error?.name || ''
            if (name === 'NotAllowedError') throw new Error('麦克风权限被拒绝')
            if (name === 'NotFoundError') throw new Error('没有找到可用的麦克风')
            throw new Error(`麦克风不可用：${error?.message || name || '未知错误'}`)
          }
          recorder = new MediaRecorder(stream)
          chunks = []
          recorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) chunks.push(event.data)
          }
          recorder.onerror = (event) => {
            if (stopped) return
            stopped = true
            release()
            onError?.(new Error(`录音中断：${event?.error?.message || '设备错误'}`))
          }
          recorder.start()
          // 60s 上限（与桌宠同口径）：到点整段取消丢弃（2026-11-24 用户口径）
          timer = setTimeout(() => {
            if (!stopped) onError?.(null) // null = 到上限，由调用方走取消丢弃
          }, MAX_SECONDS * 1000)
          return {
            /** @returns {Promise<Uint8Array>} 16k 单声道 PCM16 WAV */
            stop: () => new Promise((resolve, reject) => {
              stopped = true
              clearTimeout(timer)
              timer = undefined
              const finish = async () => {
                try {
                  const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })
                  chunks = []
                  const arrayBuffer = await blob.arrayBuffer()
                  context = new AudioContext()
                  const decoded = await context.decodeAudioData(arrayBuffer)
                  const targetLength = Math.max(1, Math.round(decoded.duration * 16000))
                  const offline = new OfflineAudioContext(1, targetLength, 16000)
                  const source = offline.createBufferSource()
                  source.buffer = decoded
                  source.connect(offline.destination)
                  source.start()
                  const rendered = await offline.startRendering()
                  resolve(window.__petSuiteWav.encodeWav(rendered.getChannelData(0)))
                } catch (error) {
                  reject(new Error(`录音处理失败：${error?.message || '未知错误'}`))
                } finally {
                  release()
                }
              }
              if (recorder.state === 'inactive') void finish()
              else {
                recorder.onstop = () => { void finish() }
                recorder.stop()
              }
            }),
            /** 取消：丢弃录音（Esc / 切页 / 组件卸载）。 */
            dispose: () => {
              stopped = true
              chunks = []
              try {
                if (recorder && recorder.state !== 'inactive') recorder.stop()
              } catch {
                /* 已停 */
              }
              release()
            },
          }
        },
      }
    }

    /** 纯转写：POST /pet/v1/stt（同源；cookie 鉴权由插件侧 connection 栅栏收口）。 */
    async function transcribe(audioBase64, sessionId, signal) {
      const response = await fetch('/pet/v1/stt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ audio: audioBase64, ...(sessionId ? { session_id: sessionId } : {}) }),
        signal,
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        /* 非 JSON 响应按 HTTP 状态报 */
      }
      if (!response.ok) {
        const message = body?.error?.message || `HTTP ${response.status}`
        throw new Error(message)
      }
      const text = typeof body?.text === 'string' ? body.text.trim() : ''
      if (!text) throw new Error('未识别到语音内容，请再试一次')
      return text
    }

    function mount(ctx) {
      const React = require('react')
      const { useEffect, useLayoutEffect, useRef, useState } = React
      const h = React.createElement

      /** 插槽组件：props = {sessionId, inputActions, locked, onActiveChange}（DSH 契约）。 */
      function VoiceInputButton({ sessionId, inputActions, locked, onActiveChange }) {
        const [phase, setPhase] = useState('idle') // idle | recording | transcribing | error
        const [elapsed, setElapsed] = useState(0)
        const [message, setMessage] = useState('')
        const capture = useRef(null)
        const span = useRef(null)
        const tick = useRef(null)
        const generation = useRef(0)
        const expanded = phase === 'recording' || phase === 'transcribing'

        useLayoutEffect(() => {
          onActiveChange(expanded)
          return () => onActiveChange(false)
        }, [expanded, onActiveChange])

        const cleanup = () => {
          generation.current += 1
          if (tick.current) clearInterval(tick.current)
          tick.current = null
          capture.current?.dispose()
          capture.current = null
          setElapsed(0)
        }

        useEffect(() => () => cleanup(), [sessionId])

        const stopAndTranscribe = async (run) => {
          const active = capture.current
          if (!active) return
          setPhase('transcribing')
          try {
            const wav = await active.stop()
            if (run !== generation.current) return
            if (wav.byteLength > MAX_BYTES) throw new Error('录音太长（超过 8MB）')
            const text = await transcribe(window.__petSuiteWav.toBase64(wav), sessionId, new AbortController().signal)
            if (run !== generation.current) return
            if (!inputActions.insertText(text, span.current)) {
              setMessage('输入框已变化，请重试（内容未写入）')
              setPhase('error')
              return
            }
            setPhase('idle')
            setMessage('')
          } catch (error) {
            if (run !== generation.current) return
            setMessage(error?.message || '语音识别失败')
            setPhase('error')
          } finally {
            if (run === generation.current) {
              capture.current = null
              if (tick.current) clearInterval(tick.current)
              tick.current = null
              setElapsed(0)
            }
          }
        }

        const start = async () => {
          if (locked || capture.current) return
          const run = ++generation.current
          setMessage('')
          span.current = inputActions.captureInsertion()
          const recorder = createRecorder()
          try {
            const active = await recorder.start((error) => {
              // error === null = 到 60s 上限 → 整段取消丢弃；否则设备中断显式报
              if (run !== generation.current) return
              if (error === null) {
                cancelRecording(`录音超过上限（${MAX_SECONDS} 秒），已取消并丢弃`)
              } else {
                cleanup()
                setMessage(error.message)
                setPhase('error')
              }
            })
            if (run !== generation.current) {
              active.dispose()
              return
            }
            capture.current = active
            setPhase('recording')
            const startedAt = Date.now()
            tick.current = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 250)
          } catch (error) {
            if (run !== generation.current) return
            cleanup()
            setMessage(error?.message || '麦克风不可用')
            setPhase('error')
          }
        }

        const onClick = () => {
          if (phase === 'recording') void stopAndTranscribe(generation.current)
          else if (phase !== 'transcribing') void start()
        }

        const cancelRecording = (notice = '') => {
          // 取消 = 丢弃（不转写、不发请求）；定时器与录音流一并释放。
          // notice 非空 = 到上限等"被动取消"，用状态行显式说明（红线 7）。
          cleanup()
          setMessage(notice)
          setPhase(notice ? 'error' : 'idle')
        }

        const label = phase === 'recording'
          ? `⏺ ${window.__petSuiteWav.secondsLabel(elapsed)}`
          : phase === 'transcribing' ? '识别中…' : '🎤'

        const button = h('button', {
          type: 'button',
          title: phase === 'error' ? message : '语音输入（点击录音，再点停止；识别后填入输入框）',
          disabled: locked || phase === 'transcribing',
          onClick,
          'data-pet-voice-input': '',
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 4, height: 32, padding: '0 8px',
            borderRadius: 8, border: '1px solid var(--border, rgba(127,127,127,.35))',
            background: phase === 'recording' ? 'var(--destructive, #d9534f)' : 'transparent',
            color: phase === 'recording' ? '#fff' : 'inherit',
            font: 'inherit', fontSize: 13, cursor: locked ? 'default' : 'pointer',
            opacity: locked ? 0.5 : 1, whiteSpace: 'nowrap',
          },
        }, label)

        const cancel = phase === 'recording'
          ? h('button', {
            type: 'button',
            title: '取消录音（丢弃这段录音）',
            disabled: locked,
            onClick: () => cancelRecording(),
            'data-pet-voice-cancel': '',
            style: {
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              height: 32, width: 32, padding: 0, borderRadius: 8,
              border: '1px solid var(--border, rgba(127,127,127,.35))',
              background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13,
              cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.5 : 1,
            },
          }, '✕')
          : null

        if (phase !== 'error' || !message) {
          if (cancel === null) return button
          return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } }, button, cancel)
        }
        return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          button,
          cancel,
          h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8, maxWidth: 260 } }, message))
      }

      ctx.slots.inject('conversation.input.activity', () => ctx.slots.register({
        name: 'conversation.input.activity',
      }, VoiceInputButton))

      // ── 插件配置页：语音识别（STT）─────────────────────────────────────
      // 2026-11-25 用户口径：API 地址用输入框，协议用下拉（OpenAI / DashScope /
      // Whisper），不再把供应商写死。页面注册到 Plugins 页的行配置槽
      // `plugins.row.config`，键 = <包名>#<row id>。
      // Qwen 的 OpenAI 兼容面不单列协议——选「OpenAI 兼容」+ compatible-mode 地址即可
      // （请求形状完全相同，用户 2026-11-25 裁定删除冗余项）。
      const PROTOCOLS = [
        {
          id: 'openai-chat',
          label: 'OpenAI 兼容（/v1/chat/completions）',
          base: 'https://api.xiaomimimo.com/v1',
          model: 'mimo-v2.5-asr',
        },
        {
          id: 'dashscope-multimodal',
          label: 'DashScope 兼容（/services/aigc/multimodal-generation/generation）',
          base: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1',
          model: 'qwen-audio-3.0-asr-flash',
        },
        {
          id: 'whisper-transcriptions',
          label: 'OpenAI 转写 / Whisper 类（/v1/audio/transcriptions）',
          base: 'https://api.siliconflow.cn/v1',
          model: 'FunAudioLLM/SenseVoiceSmall',
        },
      ]
      const EMPTY_RING = { id: 'openai-chat', baseUrl: '', model: '', apiKeyEnv: '', apiKey: '' }
      const inputStyle = {
        height: 32, padding: '0 8px', borderRadius: 8, boxSizing: 'border-box',
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13, width: '100%',
      }
      const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }
      const labelStyle = { fontSize: 12, opacity: 0.75 }
      const buttonStyle = {
        height: 30, padding: '0 10px', borderRadius: 8, font: 'inherit', fontSize: 12,
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: 'transparent', color: 'inherit', cursor: 'pointer',
      }

      function normalizeRing(ring) {
        const raw = ring && typeof ring === 'object' ? ring : {}
        return {
          id: raw.id === 'openai-chat-audio' ? 'openai-chat' : (raw.id || 'openai-chat'),
          baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
          model: typeof raw.model === 'string' ? raw.model : '',
          apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv : '',
          apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
        }
      }

      function protocolOf(id) {
        return PROTOCOLS.find((p) => p.id === id) || PROTOCOLS[0]
      }

      function SttConfigPage({ view, form }) {
        const snapshot = form?.state
        const saved = Array.isArray(snapshot?.value?.sttChain) ? snapshot.value.sttChain : []
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [saving, setSaving] = useState(false)
        if (view === 'summary') {
          return h('span', null, '语音识别：API 地址 + 协议（OpenAI 兼容 / DashScope / Whisper），可配主备链')
        }
        const rings = draft ?? saved.map(normalizeRing)
        const writable = Boolean(snapshot?.writable) && !saving
        const update = (index, patch) => {
          setStatus('')
          setDraft(rings.map((ring, i) => (i === index ? { ...ring, ...patch } : ring)))
        }
        const move = (index, delta) => {
          const target = index + delta
          if (target < 0 || target >= rings.length) return
          const next = rings.slice()
          const [item] = next.splice(index, 1)
          next.splice(target, 0, item)
          setStatus('')
          setDraft(next)
        }
        const remove = (index) => {
          setStatus('')
          setDraft(rings.filter((_, i) => i !== index))
        }
        const add = () => {
          setStatus('')
          setDraft([...rings, { ...EMPTY_RING }])
        }
        const save = async () => {
          if (!form || !writable) return
          const clean = rings
            .map((ring) => ({
              id: normalizeRing(ring).id,
              baseUrl: String(ring.baseUrl || '').trim(),
              model: String(ring.model || '').trim(),
              apiKeyEnv: String(ring.apiKeyEnv || '').trim(),
              apiKey: String(ring.apiKey || '').trim(),
            }))
            .filter((ring) => ring.baseUrl || ring.model)
          setSaving(true)
          setStatus('保存中…')
          try {
            const ok = await form.mutate([{ op: 'set', path: ['sttChain'], value: clean }], snapshot?.revision)
            if (ok) {
              setDraft(null)
              setStatus('已保存（下一次语音识别生效）')
            } else {
              setStatus('保存失败：宿主拒绝了这次配置（请检查字段）')
            }
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          } finally {
            setSaving(false)
          }
        }

        const cards = rings.map((ring, index) => {
          const protocol = protocolOf(ring.id)
          return h('div', {
            key: index,
            style: {
              border: '1px solid var(--border, rgba(127,127,127,.35))',
              borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10,
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            h('strong', { style: { fontSize: 13 } }, `供应商 ${index + 1}${index === 0 ? '（主）' : ''}`),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, disabled: index === 0, onClick: () => move(index, -1), title: '上移' }, '↑'),
            h('button', { type: 'button', style: buttonStyle, disabled: index === rings.length - 1, onClick: () => move(index, 1), title: '下移' }, '↓'),
            h('button', { type: 'button', style: buttonStyle, onClick: () => remove(index), title: '删除这个供应商' }, '删除')),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, 'API 地址（Base URL）'),
            h('input', {
              style: inputStyle, value: ring.baseUrl, disabled: !writable,
              placeholder: protocol.base, spellCheck: false,
              onChange: (event) => update(index, { baseUrl: event.target.value }),
            })),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '协议'),
            h('select', {
              style: inputStyle, value: protocol.id, disabled: !writable,
              onChange: (event) => update(index, { id: event.target.value }),
            }, PROTOCOLS.map((p) => h('option', { key: p.id, value: p.id }, p.label)))),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '模型'),
            h('input', {
              style: inputStyle, value: ring.model, disabled: !writable,
              placeholder: protocol.model, spellCheck: false,
              onChange: (event) => update(index, { model: event.target.value }),
            })),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('label', { style: fieldStyle },
              h('span', { style: labelStyle }, '凭据名（DSH 凭据层）'),
              h('input', {
                style: inputStyle, value: ring.apiKeyEnv, disabled: !writable,
                placeholder: '如 XIAOMI_API_KEY / DASHSCOPE_API_KEY', spellCheck: false,
                onChange: (event) => update(index, { apiKeyEnv: event.target.value }),
              })),
            h('label', { style: fieldStyle },
              h('span', { style: labelStyle }, 'API Key（可选，留空则用凭据名）'),
              h('input', {
                style: inputStyle, type: 'password', value: ring.apiKey, disabled: !writable,
                autoComplete: 'off',
                onChange: (event) => update(index, { apiKey: event.target.value }),
              }))))
        })

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 } },
          h('h2', { style: { margin: 0, fontSize: 16, fontWeight: 600 } }, '语音识别（STT）'),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
            '按顺序尝试；主供应商失败自动降级到下一个。协议决定请求路径：OpenAI 兼容走 chat/completions（Qwen 兼容面也用这一项 + compatible-mode 地址），DashScope 走 multimodal-generation；OpenAI 转写 / Whisper 类走 audio/transcriptions（multipart 上传，适合只提供 Whisper 类转写端点的服务，如 SiliconFlow SenseVoice、Groq Whisper）。'),
          cards.length === 0
            ? h('p', { style: { margin: 0, fontSize: 13, opacity: 0.7 } }, '还没有配置识别供应商。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, cards),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('button', { type: 'button', style: buttonStyle, disabled: !writable, onClick: add }, '＋ 添加供应商'),
            h('button', {
              type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable || rings.length === 0, onClick: save,
            }, saving ? '保存中…' : '保存'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          snapshot && !snapshot.writable
            ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。')
            : null)
      }

      ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config',
        // keyed 槽位用 `key`（不是 id）：<包名>#<row id>
        key: 'dsh-pet-suite#pet-suite-core',
      }, SttConfigPage))
    }

    async function apply(ctx) {
      // WAV 纯函数由插件 host 以固定绝对路径提供（M3.4）：client bundle 是
      // /plugins/??… 虚拟路径，相对 import 会 404（实测），必须走绝对 URL。
      const wav = await import('/pet/v1/client/wav.mjs')
      window.__petSuiteWav = wav
      mount(ctx)
      return () => {
        delete window.__petSuiteWav
      }
    }

    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})
