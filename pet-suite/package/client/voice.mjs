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

    const inject = ['slots', 'conversation', 'configForms']
    const MAX_SECONDS = 60
    const MAX_BYTES = 8 * 1024 * 1024

    /** D113：入口中文名来自总览 entryLabels（与会话标题同源）；老后端未下发时退回原值。 */
    const entryName = (entry, labels) => (labels && labels[entry]) || String(entry)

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

      // ── 语音识别（STT）配置面──────────────────────────────────────────
      // 2026-11-25 用户口径：API 地址用输入框，协议用下拉（OpenAI / DashScope /
      // Whisper），不再把供应商写死。D77 起只在 设置 → 鲸鱼娘 → 聊天配置 · STT
      // 挂载（SttConfigPage），插件页行不再有配置入口。
      // Qwen 的 OpenAI 兼容面不单列协议——选「OpenAI 兼容」+ compatible-mode 地址即可
      // （请求形状完全相同，用户 2026-11-25 裁定删除冗余项）。
      const PROTOCOLS = [
        {
          id: 'funasr-local',
          label: '本地 FunASR（SenseVoice，不出网 / 零费用）',
          base: '',
          model: '',
        },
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
      const EMPTY_RING = { id: 'openai-chat', name: '', baseUrl: '', model: '', apiKeyEnv: '', apiKey: '' }
      const LOCAL_PROTOCOL = 'funasr-local'
      const LOCAL_LANGUAGES = ['', 'zh', 'en', 'ja', 'ko', 'yue']
      const inputStyle = {
        height: 32, padding: '0 8px', borderRadius: 8, boxSizing: 'border-box',
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13, width: '100%',
      }
      // 原生下拉弹层（<option>）不继承 <select> 的透明背景：深色主题下弹层是浅底、
      // 文字却是继承来的近白色 → 选项看不见（2026-11-26 实测）。统一用系统色
      // Canvas / CanvasText，它跟随页面 color-scheme（DSH 在 <html> 上设置），
      // 明暗两套主题都自适应，且主题切换不需要重渲染。**新增下拉必须带这个 style。**
      const optionStyle = { background: 'Canvas', color: 'CanvasText' }
      const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 160 }
      const labelStyle = { fontSize: 12, opacity: 0.75 }
      const buttonStyle = {
        height: 30, padding: '0 10px', borderRadius: 8, font: 'inherit', fontSize: 12,
        border: '1px solid var(--border, rgba(127,127,127,.35))',
        background: 'transparent', color: 'inherit', cursor: 'pointer',
      }
      // D134：与 field() 里的 input/select 同高（32px）。凡按钮与 field 同排，
      // 一律用这个样式 + 容器 alignItems:'flex-end'——否则按钮按 30px 居中到
      // 「标签+输入框」整列上，视觉上比输入框高出一截（添加群入口/删除按钮实测）。
      const fieldButtonStyle = { ...buttonStyle, height: 32, alignSelf: 'flex-end' }

      function normalizeRing(ring) {
        const raw = ring && typeof ring === 'object' ? ring : {}
        return {
          id: raw.id === 'openai-chat-audio' ? 'openai-chat' : (raw.id || 'openai-chat'),
          name: typeof raw.name === 'string' ? raw.name.trim() : '',
          baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
          model: typeof raw.model === 'string' ? raw.model : '',
          apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv : '',
          apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
          language: typeof raw.language === 'string' ? raw.language : '',
        }
      }

      function protocolOf(id) {
        return PROTOCOLS.find((p) => p.id === id) || PROTOCOLS[0]
      }

      /** 本地 FunASR 模型卡片（D46）：状态 + 一键下载 + 进度轮询。 */
      function LocalModelCard() {
        const [state, setState] = useState({ status: 'loading' })
        const load = () => fetch('/pet/v1/stt/local')
          .then((res) => res.json())
          .then((body) => setState({ status: 'ready', data: body }))
          .catch((error) => setState({ status: 'error', message: error?.message || '网络错误' }))
        useEffect(() => { load() }, [])
        const downloading = Boolean(state.data?.downloading)
        useEffect(() => {
          if (!downloading) return undefined
          const timer = setInterval(load, 1000)
          return () => clearInterval(timer)
        }, [downloading])
        const startDownload = async () => {
          try {
            await fetch('/pet/v1/stt/local/download', { method: 'POST' })
          } catch (error) {
            setState({ status: 'error', message: error?.message || '网络错误' })
            return
          }
          load()
        }
        if (state.status === 'loading') return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '本地模型状态读取中…')
        if (state.status === 'error') {
          return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `本地模型状态读取失败：${state.message}`)
        }
        const data = state.data || {}
        const percent = data.downloading && data.downloading.total
          ? Math.floor((data.downloading.done / data.downloading.total) * 100)
          : null
        return h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 8,
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, '本地 FunASR 模型（SenseVoiceSmall int8，默认安装）'),
          h('span', { style: { flex: 1 } }),
          h('span', {
            style: { fontSize: 12, color: data.installed ? '#2e9e5b' : 'inherit', opacity: data.installed ? 1 : 0.7 },
          }, data.installed ? '已安装' : '未安装')),
        h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65, lineHeight: 1.6 } },
          `约 ${Math.round((data.total || 0) / 1048576)} MB；插件启动时自动安装，识别完全在本机完成（不出网、零费用）。`
          + '装好不等于启用：本地环要不要进链、排第几，由下面的供应商顺序决定。'),
        percent === null
          ? null
          : h('div', { style: { fontSize: 12 } },
            `下载中 ${percent}%（${data.downloading.file}，${Math.round(data.downloading.done / 1048576)} / ${Math.round(data.downloading.total / 1048576)} MB）`),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button', style: { ...buttonStyle, fontWeight: 600 },
            disabled: downloading || data.installed,
            onClick: startDownload,
          }, data.installed ? '已安装' : downloading ? '下载中…' : '下载模型'),
          data.dir ? h('code', { style: { fontSize: 11, opacity: 0.55, wordBreak: 'break-all' } }, data.dir) : null))
      }

      function SttConfigPage({ view, form }) {
        const snapshot = form?.state
        const saved = Array.isArray(snapshot?.value?.sttChain) ? snapshot.value.sttChain : []
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [saving, setSaving] = useState(false)
        if (view === 'summary') {
          return h('span', null, '语音识别：供应商链（本地 FunASR / OpenAI 兼容 / DashScope / Whisper），按顺序兜底')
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
            .map((ring) => {
              const normalized = normalizeRing(ring)
              return {
                id: normalized.id,
                name: normalized.name,
                baseUrl: String(ring.baseUrl || '').trim(),
                model: String(ring.model || '').trim(),
                apiKeyEnv: String(ring.apiKeyEnv || '').trim(),
                apiKey: String(ring.apiKey || '').trim(),
                ...(normalized.id === LOCAL_PROTOCOL ? { language: normalized.language || '' } : {}),
              }
            })
            // 本地环不需要 baseUrl/model，不能被当成空环过滤掉
            .filter((ring) => ring.id === LOCAL_PROTOCOL || ring.baseUrl || ring.model)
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
            h('strong', { style: { fontSize: 13 } }, `${ring.name || `供应商 ${index + 1}`}${index === 0 ? '（主）' : ''}`),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, disabled: index === 0, onClick: () => move(index, -1), title: '上移' }, '↑'),
            h('button', { type: 'button', style: buttonStyle, disabled: index === rings.length - 1, onClick: () => move(index, 1), title: '下移' }, '↓'),
            h('button', { type: 'button', style: buttonStyle, onClick: () => remove(index), title: '删除这个供应商' }, '删除')),
          field('供应商名（显示名，空 = 用协议/序号）', textInput(ring.name, (v) => update(index, { name: v }), { placeholder: `如 识别${index + 1}`, disabled: !writable })),
          // 字段顺序统一：API 地址 → 协议 → Key → 模型；本地环没有地址/Key/模型，只有协议 + 识别语言
          protocol.id === LOCAL_PROTOCOL
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('label', { style: fieldStyle },
                h('span', { style: labelStyle }, '协议'),
                h('select', {
                  style: inputStyle, value: protocol.id, disabled: !writable,
                  onChange: (event) => update(index, { id: event.target.value }),
                }, PROTOCOLS.map((p) => h('option', { key: p.id, value: p.id, style: optionStyle }, p.label)))),
              h('label', { style: fieldStyle },
                h('span', { style: labelStyle }, '识别语言（空 = 自动判断）'),
                h('select', {
                  style: inputStyle, value: ring.language || '', disabled: !writable,
                  onChange: (event) => update(index, { language: event.target.value }),
                }, LOCAL_LANGUAGES.map((code) => h('option', { key: code || 'auto', value: code, style: optionStyle },
                  code === '' ? '自动' : code)))))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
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
                }, PROTOCOLS.map((p) => h('option', { key: p.id, value: p.id, style: optionStyle }, p.label)))),
              h('label', { style: fieldStyle },
                h('span', { style: labelStyle }, 'API Key（明文；云端供应商必填）'),
                h('input', {
                  style: inputStyle, type: 'password', value: ring.apiKey, disabled: !writable,
                  autoComplete: 'off',
                  onChange: (event) => update(index, { apiKey: event.target.value }),
                })),
              h('label', { style: fieldStyle },
                h('span', { style: labelStyle }, '模型'),
                h('input', {
                  style: inputStyle, value: ring.model, disabled: !writable,
                  placeholder: protocol.model, spellCheck: false,
                  onChange: (event) => update(index, { model: event.target.value }),
                }))))
        })

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 } },
          h('h2', { style: { margin: 0, fontSize: 16, fontWeight: 600 } }, '语音识别（STT）'),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
            '识别按下面的供应商顺序逐个尝试，前一个失败自动换下一个（最后一个 = 兜底）。本地 FunASR 默认装好但**不进链**——需要时加一环，摆在哪就按那个顺序参与（放最后 = 兜底，放最前 = 首选）。云端协议：OpenAI 兼容走 chat/completions（Qwen 兼容面也用这一项 + compatible-mode 地址），DashScope 走 multimodal-generation，OpenAI 转写 / Whisper 类走 audio/transcriptions（multipart，适合只提供 Whisper 类端点的服务）。'),
          h(LocalModelCard),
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

      // ── 语音合成（TTS，M4 / D53）────────────────────────────────────────
      // D77：dsh-pet-suite 各行不再挂 `plugins.row.config`（插件页无配置入口），
      // 全部编辑面收敛到 设置 → 鲸鱼娘（configForms 按行 entry id 取，与槽位无关）。
      // 用户口径（2026-11-27）：「语音设置项里为什么还有 tts 的配置」→ TTS 的
      // 供应商/凭据/音色配置搬到 DSH 这里（红线 8）；桌宠只保留本地兜底。
      // 2026-12-21：Edge 从插件删除（免费兜底由桌宠本地引擎独自承担）；未绑档只走链首，
      // 失败在同一环重试，不再逐个供应商回退——所以这里排的是「谁是默认」，不是备选顺序。
      const TTS_PROTOCOLS = [
        { id: 'openai-speech', label: 'OpenAI 兼容（/audio/speech）', base: 'https://api.openai.com/v1', model: 'tts-1', voice: 'alloy' },
        // D152：BreezeBlue 是 ElevenLabs 风格，voice_id 走路径（不是 body 的 voice 字段）。
        { id: 'breeze-tts', label: 'BreezeBlue（/text-to-speech/{voice_id}）', base: 'https://api.breeze.blue/v1', model: 'breeze-tts-2', voice: '' },
        // D146：统一按协议后缀区分（/audio/speech vs /chat/completions），不写厂商名
        { id: 'mimo-chat', label: 'OpenAI 兼容（/chat/completions）', base: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.5-tts', voice: 'mimo_default' },
      ]
      const EMPTY_TTS_RING = { id: 'openai-speech', name: '', baseUrl: '', model: 'tts-1', voice: 'alloy', speed: 1, apiKeyEnv: '', apiKey: '' }
      // D145：切到 MiMo 协议时，旧兼容面留下的克隆 ID 在官方接口无效 → 回退预置默认。
      // D148：官方文档口径 = 样本转 base64 后 ≤10MB（原始 mp3/wav 约 ≤7.5MB）。
      const MIMO_SAMPLE_MAX_B64 = 10 * 1024 * 1024
      // D149：音色目录 = 服务端目录 ∪ 手动添加 − 用户隐藏。隐藏名单/手动音色只存在浏览器本地，
      // 不写插件配置（克隆样本本来已随 ring.voice 落盘，不必再复制一份进配置）。
      const VOICE_PREFS_KEY = 'whale.tts.voicePrefs.v1'
      function loadVoicePrefs() {
        try {
          const parsed = JSON.parse(localStorage.getItem(VOICE_PREFS_KEY) || 'null')
          return {
            hidden: parsed?.hidden && typeof parsed.hidden === 'object' ? parsed.hidden : {},
            custom: parsed?.custom && typeof parsed.custom === 'object' ? parsed.custom : {},
          }
        } catch {
          return { hidden: {}, custom: {} }
        }
      }
      function persistVoicePrefs(next) {
        try { localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(next)); return true } catch { return false }
      }
      const voiceRingKey = (ring, index) => String(ring?.channelId || '').trim() || `${ring?.id || 'openai-speech'}#${index}`
      const shortVoice = (value, max = 24) => {
        const text = String(value || '')
        return text.length > max ? `${text.slice(0, max)}…` : text
      }
      // D150：官方真机要求 audio.voice 是 data URL（裸 base64 会 400）；同时兼容存量裸 base64。
      const isSampleVoice = (value) => {
        const text = String(value || '')
        return /^data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]{128,}={0,2}$/i.test(text)
          || /^[A-Za-z0-9+/]{128,}={0,2}$/.test(text)
      }
      // D178：音色下拉的唯一口径——服务端目录 ∪ 手动添加 − 隐藏名单，再保留未隐藏的当前值。
      // 语音合成页与档卡 TTS 绑定共用：前者改了隐藏/手动音色，后者下次打开读同一份 localStorage 即同步。
      function voiceOptionsFor(ring, index, entry, prefs, currentVoice = '') {
        const key = ring?.voicePrefsKey || voiceRingKey(ring, index)
        const base = (entry?.voices || []).map((v) => ({ value: v.id, label: String(v.name || '').trim() || v.id }))
        const hidden = prefs?.hidden?.[key] || []
        const custom = prefs?.custom?.[key] || []
        const list = [
          ...base.filter((v) => !hidden.includes(v.value)),
          ...custom.filter((v) => !hidden.includes(v.id)).map((v) => ({ value: v.id, label: String(v.label || '').trim() || shortVoice(v.id) })),
        ]
        if (currentVoice && !hidden.includes(currentVoice) && !list.some((v) => v.value === currentVoice)) {
          list.push({ value: currentVoice, label: `${shortVoice(currentVoice)}（当前配置）` })
        }
        return list
      }

      function normalizeTtsRing(ring) {
        const protocol = TTS_PROTOCOLS.find((p) => p.id === (ring?.id || 'openai-speech')) || TTS_PROTOCOLS[0]
        return {
          id: protocol.id,
          name: String(ring?.name ?? '').trim(),
          channelId: String(ring?.channelId ?? '').trim(),
          baseUrl: String(ring?.baseUrl ?? protocol.base ?? ''),
          model: String(ring?.model ?? protocol.model ?? ''),
          voice: String(ring?.voice ?? protocol.voice ?? ''),
          speed: Number(ring?.speed ?? 1) || 1,
          apiKeyEnv: String(ring?.apiKeyEnv ?? ''),
          apiKey: String(ring?.apiKey ?? ''),
        }
      }

      function TtsConfigPage({ view, form }) {
        const snapshot = form?.state
        const savedAll = Array.isArray(snapshot?.value?.ttsChain) ? snapshot.value.ttsChain : []
        // 存量配置里的 Edge 环（协议已删除）读出来但不展示；保存时也就此丢掉。
        const saved = savedAll.filter((ring) => String(ring?.id || '').trim() !== 'edge-tts')
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [saving, setSaving] = useState(false)
        const [voices, setVoices] = useState([])
        // D144：试听中的环序号（-1 = 无）；试听用当前草稿配置，不落盘、不写缓存。
        const [previewing, setPreviewing] = useState(-1)
        // D149：音色列表本地偏好（隐藏/手动添加）、下拉展开态、新增音色表单。
        const [voicePrefs, setVoicePrefs] = useState(loadVoicePrefs)
        const [openVoiceKey, setOpenVoiceKey] = useState('')
        // D155：音色下拉首行搜索（按显示名 / ID 过滤，不写配置、不进 localStorage）。
        const [voiceQuery, setVoiceQuery] = useState('')
        const [addVoiceKey, setAddVoiceKey] = useState('')
        const [newVoiceName, setNewVoiceName] = useState('')
        const [newVoiceId, setNewVoiceId] = useState('')
        const sampleInput = useRef(null)
        // D157：试听 Audio 必须留住引用，否则播放中可能被 GC 掉（偶发「点了没声音」）。
        const previewRef = useRef({ audio: null, url: '', seq: 0 })
        const releasePreview = () => {
          const current = previewRef.current
          if (current.audio) {
            current.audio.onended = null
            current.audio.onerror = null
            try { current.audio.pause() } catch { /* 已结束 */ }
          }
          if (current.url) URL.revokeObjectURL(current.url)
          previewRef.current = { audio: null, url: '', seq: current.seq }
        }
        useEffect(() => () => { previewRef.current.seq++; releasePreview() }, [])
        useEffect(() => {
          if (!openVoiceKey) return
          const closeOnOutside = (event) => {
            if (!event.target?.closest?.('[data-voice-picker]')) setOpenVoiceKey('')
          }
          document.addEventListener('mousedown', closeOnOutside)
          return () => document.removeEventListener('mousedown', closeOnOutside)
        }, [openVoiceKey])
        useEffect(() => {
          if (view === 'summary') return
          let alive = true
          fetch('/pet/v1/admin/tts/voices')
            .then((r) => r.json().catch(() => null))
            .then((body) => { if (alive) setVoices(Array.isArray(body?.channels) ? body.channels : []) })
            .catch(() => { if (alive) setVoices([]) })
          return () => { alive = false }
          // D156：保存后配置 revision 变化即重拉目录——改了 Key/地址不用退出设置页再进来。
        }, [view, snapshot?.revision])
        if (view === 'summary') {
          return h('span', null, '语音合成：供应商（OpenAI 兼容 /audio/speech · BreezeBlue /text-to-speech · MiMo TTS /chat/completions）；未绑定的档只走第一个，失败原地重试后交桌宠本地引擎；桌宠/QQ/Web 共用这一份配置')
        }
        const rings = draft ?? saved.map(normalizeTtsRing)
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
          setDraft([...rings, { ...EMPTY_TTS_RING }])
        }
        const save = async () => {
          if (!form || !writable) return
          const clean = rings
            .map((ring) => {
              const normalized = normalizeTtsRing(ring)
              return {
                id: normalized.id,
                name: normalized.name,
                channelId: normalized.channelId,
                baseUrl: String(ring.baseUrl || '').trim(),
                model: String(ring.model || '').trim(),
                voice: String(ring.voice || '').trim(),
                speed: Number(ring.speed) || 1,
                apiKeyEnv: String(ring.apiKeyEnv || '').trim(),
                apiKey: String(ring.apiKey || '').trim(),
              }
            })
            .filter((ring) => ring.baseUrl || ring.model || ring.voice)
          setSaving(true)
          setStatus('保存中…')
          try {
            const ok = await form.mutate([
              { op: 'set', path: ['ttsChain'], value: clean },
            ], snapshot?.revision)
            if (ok) {
              setDraft(null)
              setStatus('已保存（下一次朗读生效）')
            } else {
              setStatus('保存失败：宿主拒绝了这次配置（请检查字段）')
            }
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          } finally {
            setSaving(false)
          }
        }
        // D144：音色试听——用当前草稿环（含未保存的密钥/地址）合成一小段，Audio 直接播；
        // 失败显式显示原因（红线 7），不写缓存、不计档闸门。
        const previewVoice = async (index) => {
          const ring = rings[index]
          if (!ring) return
          // D157：每次试听一个序号；重开/切换试听时旧请求的回调不得改新状态。
          const seq = previewRef.current.seq + 1
          previewRef.current.seq = seq
          releasePreview()
          setStatus('')
          setPreviewing(index)
          try {
            const response = await fetch('/pet/v1/admin/tts/preview', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ring: normalizeTtsRing(ring), voice: ring.voice }),
            })
            if (seq !== previewRef.current.seq) return
            if (!response.ok) {
              const payload = await response.json().catch(() => null)
              throw new Error(payload?.error?.message || `HTTP ${response.status}`)
            }
            const blob = await response.blob()
            if (seq !== previewRef.current.seq) return
            if (!blob || blob.size < 256) throw new Error('试听音频为空或过短，换音色/供应商再试')
            const url = URL.createObjectURL(blob)
            const audio = new Audio(url)
            // 留住引用直到播完，防 GC 导致「点了没声音」。
            previewRef.current = { audio, url, seq }
            audio.onended = () => {
              if (seq !== previewRef.current.seq) return
              releasePreview()
              setPreviewing(-1)
            }
            audio.onerror = () => {
              if (seq !== previewRef.current.seq) return
              releasePreview()
              setPreviewing(-1)
              setStatus('试听播放失败（音频格式不支持或文件损坏）')
            }
            await audio.play()
          } catch (error) {
            if (seq !== previewRef.current.seq) return
            releasePreview()
            setPreviewing(-1)
            setStatus(`试听失败：${error?.message || '网络错误'}`)
          }
        }
        // D149/D154：可用音色 = 服务端目录（去掉隐藏）+ 手动添加（去掉隐藏）；当前值若不在目录里，保留为「当前配置」。
        // D154：只显示音色名称（不露 id）——服务端目录的 name 是友好名，手动添加的是用户填的显示名；
        //       没有协议默认音色选项（voice 为空时按钮显示「未选音色」，由合成链自行兜底）。
        const availableVoices = (ring, index, entry) => voiceOptionsFor(ring, index, entry, voicePrefs, ring?.voice)
        const updateVoicePrefs = (next) => {
          setVoicePrefs(next)
          if (!persistVoicePrefs(next)) setStatus('音色列表已改，但浏览器存储超限无法长期记住（本次会话仍有效）')
        }
        const hideVoice = (index, voiceId) => {
          const ring = rings[index]
          if (!ring) return
          const key = voiceRingKey(ring, index)
          const hidden = { ...voicePrefs.hidden, [key]: [...new Set([...(voicePrefs.hidden[key] || []), voiceId])] }
          const custom = { ...voicePrefs.custom }
          // 手动添加的音色被 × 掉 = 真删；重置只恢复服务端目录里的预置音色。
          if ((custom[key] || []).some((v) => v.id === voiceId)) custom[key] = custom[key].filter((v) => v.id !== voiceId)
          updateVoicePrefs({ hidden, custom })
          if (ring.voice === voiceId) {
            const ringKey = String(ring.channelId || '').trim() || ring.id
            const entry = voices.find((v) => v.id === ringKey || v.id === ring.id)
            // D156：用本次的 hidden/custom（state 更新是异步的）选下一个未隐藏音色，
            // 否则旧的 availableVoices 会把刚 × 掉的当前音色又排到第一位。
            const candidates = [
              ...(entry?.voices || []).map((v) => v.id),
              ...(custom[key] || []).map((v) => v.id),
            ]
            update(index, { voice: candidates.find((id) => id && id !== voiceId && !hidden.includes(id)) || '' })
          }
          setVoiceQuery('')
          setOpenVoiceKey('')
        }
        const resetVoices = (index) => {
          const ring = rings[index]
          if (!ring) return
          updateVoicePrefs({ ...voicePrefs, hidden: { ...voicePrefs.hidden, [voiceRingKey(ring, index)]: [] } })
          setStatus('已恢复被移除的音色；手动添加的音色不会被恢复')
          setVoiceQuery('')
          setOpenVoiceKey('')
        }
        const addCustomVoice = (index) => {
          const ring = rings[index]
          const id = String(newVoiceId || '').trim()
          if (!ring || !id) { setStatus('请先填音色 ID／描述，或先导入样本'); return }
          const key = voiceRingKey(ring, index)
          const label = String(newVoiceName || '').trim() || shortVoice(id)
          const custom = { ...voicePrefs.custom, [key]: [...(voicePrefs.custom[key] || []), { id, label }] }
          updateVoicePrefs({ ...voicePrefs, custom })
          const patch = { voice: id }
          // MiMo 样本是 base64，选上后模型自动切 voiceclone，否则官方会按预置音色名解析而失败。
          if (ring.id === 'mimo-chat' && isSampleVoice(id) && !/voiceclone/i.test(ring.model || '')) {
            patch.model = 'mimo-v2.5-tts-voiceclone'
          }
          update(index, patch)
          setAddVoiceKey('')
          setVoiceQuery('')
          setNewVoiceName('')
          setNewVoiceId('')
          setStatus(`已添加音色「${label}」`)
        }
        // D145/D148/D149/D150：MiMo 克隆音色 = mp3/wav 样本 data URL（官方没有按 ID 引用的接口）。
        // 样本在「＋ 添加音色」里读入，作为一条新的自定义音色进下拉，不再占用手填框。
        const readSampleFile = async (file) => {
          if (file.size > Math.floor(MIMO_SAMPLE_MAX_B64 * 3 / 4)) {
            throw new Error('音色样本不能超过 7.5MB（转 base64 后超过官方 10MB 上限，请裁短样本）')
          }
          const bytes = new Uint8Array(await file.arrayBuffer())
          let binary = ''
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          const b64 = btoa(binary)
          if (b64.length > MIMO_SAMPLE_MAX_B64) throw new Error('样本转 base64 后超过官方 10MB 上限，请裁短样本')
          return b64
        }
        const importSampleForAdd = async (event) => {
          const input = event.currentTarget
          const file = input.files?.[0]
          input.value = ''
          if (!file) return
          try {
            const b64 = await readSampleFile(file)
            // D150：官方要 data URL，不是裸 base64（真机 400：audio.voice must be a data URL）。
            const mime = /\.wav$/i.test(file.name || '') || /wav/i.test(file.type || '') ? 'audio/wav' : 'audio/mpeg'
            setNewVoiceId(`data:${mime};base64,${b64}`)
            setNewVoiceName(String(file.name || '').replace(/\.(mp3|wav)$/i, ''))
            setStatus('样本已读入，点「添加音色」完成')
          } catch (error) {
            setStatus(`导入样本失败：${error?.message || '未知错误'}`)
          }
        }
        const cards = rings.map((ring, index) => {
          const protocol = TTS_PROTOCOLS.find((p) => p.id === ring.id) || TTS_PROTOCOLS[0]
          const ringKey = String(ring.channelId || '').trim() || ring.id
          const voiceEntry = voices.find((v) => v.id === ringKey || v.id === ring.id) || null
          const pickerKey = voiceRingKey(ring, index)
          const voiceList = availableVoices(ring, index, voiceEntry)
          // D155：搜索只过滤下拉展示，不改当前选中值与隐藏/手动偏好；名称与 ID 都匹配（ID 便于找自定义音色）。
          const query = voiceQuery.trim().toLowerCase()
          const visibleVoiceList = query
            ? voiceList.filter((v) => String(v.label || '').toLowerCase().includes(query) || String(v.value || '').toLowerCase().includes(query))
            : voiceList
          // D156：已 × 掉的当前音色不再把 ID 冒到按钮上，明确提示它已从列表移除。
          const hiddenForPicker = voicePrefs.hidden[pickerKey] || []
          const currentVoiceLabel = voiceList.find((v) => v.value === ring.voice)?.label
            || (ring.voice
              ? (hiddenForPicker.includes(ring.voice) ? '（音色已从列表移除）' : `${shortVoice(ring.voice)}（当前配置）`)
              : '（未选音色）')
          return h('div', {
            key: index,
            style: {
              border: '1px solid var(--border, rgba(127,127,127,.35))',
              borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10,
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            // 排第一 = 未绑定档的默认（不再是「主 / 备」：失败不换别家）。
            h('strong', { style: { fontSize: 13 } }, `${ring.name || `供应商 ${index + 1}`}${index === 0 ? '（默认）' : ''}`),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, disabled: index === 0, onClick: () => move(index, -1), title: '上移' }, '↑'),
            h('button', { type: 'button', style: buttonStyle, disabled: index === rings.length - 1, onClick: () => move(index, 1), title: '下移' }, '↓'),
            h('button', { type: 'button', style: buttonStyle, onClick: () => remove(index), title: '删除这个供应商' }, '删除')),
          field('供应商名（档卡绑定下拉显示）', textInput(ring.name, (v) => update(index, { name: v }), { placeholder: `如 合成${index + 1}` })),
          // 字段顺序统一：API 地址 → 协议 → Key → 模型 → 音色/语速
          h('label', { style: labelStyle }, protocol.id === 'mimo-chat' ? 'API 地址（不含 /chat/completions）' : protocol.id === 'breeze-tts' ? 'API 地址（不含 /text-to-speech/{voice_id}）' : 'API 地址（不含 /audio/speech）'),
          h('input', { type: 'text', value: ring.baseUrl, placeholder: protocol.base, style: inputStyle, onChange: (e) => update(index, { baseUrl: e.currentTarget.value }) }),
          h('label', { style: labelStyle }, '协议'),
          h('select', {
            value: ring.id,
            style: inputStyle,
            onChange: (e) => {
              const next = TTS_PROTOCOLS.find((p) => p.id === e.currentTarget.value) || TTS_PROTOCOLS[0]
              // D180：音色 id 属于供应商/协议——换协议一律重置为该协议的默认音色，
              // 不把上一家（如供应商1 的 alloy）带到新供应商。MiMo 样本 data URL 是
              // 显式导入的克隆样本，只有继续留在 mimo 协议时才保留（否则塞进 voice_id 路径必炸）。
              const sample = isSampleVoice(ring.voice)
              const nextVoice = sample && next.id === 'mimo-chat' ? ring.voice : (next.voice || '')
              const intoBreeze = next.id === 'breeze-tts' && ring.id !== 'breeze-tts'
              update(index, {
                id: next.id,
                baseUrl: intoBreeze ? next.base : (ring.baseUrl || next.base || ''),
                model: intoBreeze ? next.model : (ring.model || next.model || ''),
                voice: nextVoice,
                apiKey: ring.apiKey,
                apiKeyEnv: ring.apiKeyEnv,
              })
            },
          }, TTS_PROTOCOLS.map((p) => h('option', { key: p.id, value: p.id, style: optionStyle }, p.label))),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('label', { style: labelStyle }, 'API Key（明文）'),
              h('input', { type: 'password', value: ring.apiKey, style: inputStyle, onChange: (e) => update(index, { apiKey: e.currentTarget.value }) }))),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('label', { style: labelStyle }, '模型'),
              h('input', { type: 'text', value: ring.model, placeholder: protocol.model, style: inputStyle, onChange: (e) => update(index, { model: e.currentTarget.value }) })),
            h('div', { style: { flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 } },
              h('label', { style: labelStyle }, '默认音色（下拉选；× 从列表移除，底部「＋ 添加音色」可新增）'),
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' } },
                h('div', { 'data-voice-picker': '', style: { flex: '1 1 160px', minWidth: 0, position: 'relative' } },
                  h('button', {
                    type: 'button', disabled: !writable, title: '选择音色',
                    style: { ...inputStyle, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, textAlign: 'left', cursor: 'pointer' },
                    onClick: () => { setAddVoiceKey(''); setVoiceQuery(''); setOpenVoiceKey(openVoiceKey === pickerKey ? '' : pickerKey) },
                  },
                    h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, currentVoiceLabel),
                    h('span', { style: { opacity: 0.7 } }, '▾')),
                  openVoiceKey === pickerKey
                    ? h('div', {
                        style: {
                          position: 'absolute', zIndex: 30, top: 'calc(100% + 2px)', left: 0, right: 0,
                          maxHeight: 280, overflowY: 'auto', padding: 4,
                          border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 8,
                          background: 'Canvas', color: 'CanvasText', boxShadow: '0 6px 18px rgba(0,0,0,.25)',
                        },
                      },
                        // D155：下拉第一行固定搜索框（滚动时吸顶），按名称/ID 实时过滤下面的音色。
                        h('div', {
                          style: { position: 'sticky', top: -4, zIndex: 1, padding: '0 2px 6px', background: 'Canvas' },
                          onClick: (e) => e.stopPropagation(),
                        },
                          h('input', {
                            type: 'search', value: voiceQuery, placeholder: '搜索音色（名称 / ID）',
                            style: { ...inputStyle, height: 28, fontSize: 12 },
                            autoFocus: true,
                            onChange: (e) => setVoiceQuery(e.currentTarget.value),
                          })),
                        visibleVoiceList.length === 0
                          ? h('div', { style: { padding: '8px 6px', fontSize: 12, opacity: 0.7 } }, '没有匹配的音色')
                          : null,
                        ...visibleVoiceList.map((v) => h('div', {
                          key: v.value,
                          style: {
                            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px', borderRadius: 6,
                            cursor: 'pointer', background: v.value === ring.voice ? 'rgba(127,127,127,.2)' : 'transparent',
                          },
                          onClick: () => { update(index, { voice: v.value }); setVoiceQuery(''); setOpenVoiceKey('') },
                        },
                          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, v.label),
                          v.value === '' ? null : h('button', {
                            type: 'button',
                            style: { ...buttonStyle, height: 20, padding: '0 6px', flex: '0 0 auto' },
                            title: '从列表移除（「重置」可恢复预置音色）',
                            onClick: (e) => { e.stopPropagation(); hideVoice(index, v.value) },
                          }, '×'))),
                        h('div', {
                          style: {
                            borderTop: '1px solid rgba(127,127,127,.25)', marginTop: 4, padding: '6px 6px 2px',
                            cursor: 'pointer', fontSize: 12,
                          },
                          onClick: () => { setVoiceQuery(''); setOpenVoiceKey(''); setAddVoiceKey(pickerKey) },
                        }, '＋ 添加音色'))
                    : null),
                h('button', {
                  type: 'button',
                  style: { ...buttonStyle, height: 32, alignSelf: 'flex-end', whiteSpace: 'nowrap' },
                  title: '用当前配置与选中音色合成一小段试听（不保存、不写缓存）',
                  disabled: !writable || previewing === index,
                  onClick: () => previewVoice(index),
                }, previewing === index ? '播放中…' : '试听'),
                h('button', {
                  type: 'button',
                  style: { ...buttonStyle, height: 32, alignSelf: 'flex-end', whiteSpace: 'nowrap' },
                  title: '恢复被 × 移除的音色（手动添加的音色不恢复）',
                  disabled: !writable,
                  onClick: () => resetVoices(index),
                }, '重置')),
              addVoiceKey === pickerKey
                ? h('div', { style: { border: '1px dashed var(--border, rgba(127,127,127,.35))', borderRadius: 8, padding: 8, display: 'flex', flexDirection: 'column', gap: 6 } },
                  h('span', { style: labelStyle }, '新增音色（音色 ID／描述；MiMo 可导入样本）'),
                  h('input', {
                    type: 'text', value: newVoiceName, placeholder: '显示名（如 我的克隆音色）', style: inputStyle,
                    onChange: (e) => setNewVoiceName(e.currentTarget.value),
                  }),
                  h('input', {
                    type: 'text',
                    value: isSampleVoice(newVoiceId) ? `${shortVoice(newVoiceId, 20)}…（样本已读入）` : newVoiceId,
                    placeholder: protocol.id === 'mimo-chat' ? '音色 ID / voicedesign 描述 / 导入样本' : '音色 ID／名称',
                    style: inputStyle, disabled: isSampleVoice(newVoiceId),
                    onChange: (e) => setNewVoiceId(e.currentTarget.value),
                  }),
                  protocol.id === 'mimo-chat'
                    ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                      h('input', {
                        type: 'file', accept: '.mp3,.wav,audio/mpeg,audio/wav', style: { display: 'none' },
                        ref: sampleInput, disabled: !writable, onChange: importSampleForAdd,
                      }),
                      h('button', {
                        type: 'button', style: buttonStyle, disabled: !writable,
                        title: '导入本地 mp3/wav 作为克隆音色样本（MiMo voiceclone 的 audio.voice 传 data URL）',
                        onClick: () => sampleInput.current?.click(),
                      }, '导入样本'),
                      h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
                        'MiMo 官方没有按音色 ID 调用的通道：样本导入后模型自动设为 mimo-v2.5-tts-voiceclone。'))
                    : null,
                  h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
                    h('button', {
                      type: 'button', style: buttonStyle,
                      onClick: () => { setAddVoiceKey(''); setNewVoiceName(''); setNewVoiceId('') },
                    }, '取消'),
                    h('button', {
                      type: 'button', style: { ...buttonStyle, fontWeight: 600 }, onClick: () => addCustomVoice(index),
                    }, '添加音色')))
                : null,
              voiceEntry?.source === 'mimo-static'
                ? h('span', { style: { fontSize: 11.5, opacity: 0.7 } }, '检测到 MiMo 地址/模型，合成已自动走官方 /chat/completions；克隆音色请在下拉底部「＋ 添加音色」里导入样本。')
                : voiceEntry?.source === 'breeze'
                  ? h('span', { style: { fontSize: 11.5, opacity: 0.7 } }, 'BreezeBlue 音色来自账号音色库（含你自己克隆的），填好 API Key 自动拉取；voice_id 走 URL 路径。')
                  : null),
            h('div', { style: { flex: '0 1 120px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('label', { style: labelStyle }, '语速'),
              h('input', { type: 'number', min: 0.5, max: 2, step: 0.05, value: ring.speed, style: inputStyle, onChange: (e) => update(index, { speed: Number(e.currentTarget.value) }) }),
              protocol.id === 'mimo-chat'
                ? h('span', { style: { fontSize: 11, opacity: 0.7 } }, 'MiMo 无数字语速参数，按官方提示词近似控制')
                : null)),
          )
        })
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75, lineHeight: 1.6 } },
            '桌宠 / QQ / Web 的朗读共用这一份配置。排第一的供应商是未绑定档的默认；某个档要用别的，在「档与入口」的档卡里绑定一个。合成失败只在同一供应商上重试，不再换别家出声；重试仍失败时桌宠改用本地引擎，QQ / Web 只输出文字。'),
          cards.length === 0
            ? h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '还没有供应商，无法朗读；桌宠会用本地引擎。')
            : cards,
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: buttonStyle, disabled: !writable, onClick: add }, '＋ 添加供应商'),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, saving ? '保存中…' : '保存'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          snapshot && !snapshot.writable
            ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。')
            : null)
      }
      // D74：TtsConfigPage 不注册独立配置页（tts row 退役）；D77 起所有行配置页
      // 退役——TtsConfigPage 只由 设置 → 鲸鱼娘 → 聊天配置 TTS 子页签（TtsFields）复用。

      // ── QQ OneBot 传输配置面（M5 第一刀 / D60 + D61 语音链）──────────────
      // D77：QqConfigPage 只在 设置 → 鲸鱼娘 → 聊天软件 · QQ 页签挂载，插件页无入口。
      // 顶部连接状态卡 10s 轮询 /pet/v1/qq/status（qq row QqServiceImpl.status：
      // 连接态 / 重连计数 / 收·回·丢·未绑档·失败计数 / 忙线与群窗口快照）；
      // 表单 = ws 地址、token（明文）、管理员 QQ（owner 判定，§9.3）、
      // D23 群闸门三数值 + @ 触发开关、D21 群语音转写上限、输出模式
      //（text / voice / text+voice，语音失败自动降级补文本，红线 7）、
      // ffmpeg 路径（语音输出转码）、未绑档提示开关。
      const QQ_STATUS_POLL_MS = 10_000
      const QQ_STATE_LABELS = { connected: '已连接', connecting: '连接中…', disconnected: '未连接', error: '出错', idle: '未开播守候' }
      const OUTPUT_MODES = [
        { id: 'text', label: '文本回复', disabled: false },
        { id: 'voice', label: '纯语音（语音失败自动补发文本）', disabled: false },
        { id: 'text+voice', label: '文本 + 语音（先文后语）', disabled: false },
      ]

      function normalizeQqDraft(value) {
        const v = value && typeof value === 'object' ? value : {}
        const ob = v.onebot && typeof v.onebot === 'object' ? v.onebot : {}
        const ofc = v.official && typeof v.official === 'object' ? v.official : {}
        const g = v.gate && typeof v.gate === 'object' ? v.gate : {}
        const num = (raw, d) => (Number.isFinite(Number(raw)) ? Number(raw) : d)
        return {
          onebot: {
            enabled: ob.enabled === true,
            wsUrl: typeof ob.wsUrl === 'string' ? ob.wsUrl : '',
            token: typeof ob.token === 'string' ? ob.token : '',
            tokenEnv: typeof ob.tokenEnv === 'string' ? ob.tokenEnv : '',
          },
          official: {
            enabled: ofc.enabled === true,
            appId: typeof ofc.appId === 'string' ? ofc.appId : '',
            appSecret: typeof ofc.appSecret === 'string' ? ofc.appSecret : '',
            secretEnv: typeof ofc.secretEnv === 'string' ? ofc.secretEnv : '',
            ownerOpenids: Array.isArray(ofc.ownerOpenids) ? ofc.ownerOpenids.map(String).filter(Boolean) : [],
            groupEventName: typeof ofc.groupEventName === 'string' ? ofc.groupEventName : '',
          },
          adminQqs: Array.isArray(v.adminQqs)
            ? v.adminQqs.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
            : [],
          // D165：官方群 openid → 数字群号归一表；双填后两通道共用一条入口。
          groupLinks: Array.isArray(v.groupLinks)
            ? v.groupLinks.map((l) => ({
              openid: String(l?.openid ?? '').trim(),
              groupId: String(l?.groupId ?? '').trim(),
            })).filter((l) => l.openid && l.groupId)
            : [],
          // D166：手动添加的入口清单，重开后据此恢复入口行。
          customEntries: Array.isArray(v.customEntries)
            ? [...new Set(v.customEntries.map((e) => String(e ?? '').trim())
              .filter((e) => /^(qq-group:|qq-official-group:|dm:)\S/.test(e)))]
            : [],
          // D140：顶层通用开关；显式 false 优先，只有顶层没写才回退旧 official.groupMessages。
          groupMessages: v.groupMessages === undefined ? ofc.groupMessages === true : v.groupMessages === true,
          gate: {
            requireAt: g.requireAt !== false,
            perGroupPerMinute: num(g.perGroupPerMinute, 6),
            userCooldownSec: num(g.userCooldownSec, 60),
            voicePerGroupPerMinute: num(g.voicePerGroupPerMinute, 3),
          },
          outputMode: typeof v.outputMode === 'string' ? v.outputMode : 'text',
          ffmpegPath: typeof v.ffmpegPath === 'string' ? v.ffmpegPath : '',
          unboundNotice: v.unboundNotice === true,
        }
      }

      /** D168：按传输统计「已绑档入口数」。bindings = overview.bindings（{entry:{slotId,...}}）。
       *  D165 归一群（groupLinks）两条传输都能命中，各计 1；qq-private 私聊共用同理。 */
      function qqBoundCounts(bindings, groupLinks = []) {
        const bound = Object.entries(bindings || {}).filter(([, b]) => Boolean(b?.slotId)).map(([e]) => e)
        const linkedGroups = new Set((groupLinks || []).map((l) => `qq-group:${String(l.groupId)}`))
        return {
          onebot: bound.filter((e) => e === 'qq-private' || e.startsWith('dm:') || e.startsWith('qq-group:')).length,
          official: bound.filter((e) => e === 'qq-private' || e.startsWith('qq-official-group:') || linkedGroups.has(e)).length,
        }
      }

      /** 连接状态卡（D72 起纯渲染）：轮询上提到 QqConfigPage（表单「添加」面板共用同一份
       *  状态数据，不双轮询）。props.data = /pet/v1/qq/status 应答体；error = {code,message}。 */
      function QqStatusCard({ data = null, error = null, onPickOpenid, bindings = null, groupLinks = [] } = {}) {
        if (!data && !error) return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, 'QQ 连接状态读取中…')
        if (error) {
          const hint = error.code === 'qq-component-disabled'
            ? '（到 Plugins → dsh-pet-suite → 包含的组件 开启 qq 后可用）'
            : ''
          return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } },
            `QQ 状态读取失败：${error.message}${error.code ? `（${error.code}）` : ''}${hint}`)
        }
        const conn = data.connection || {}
        const counters = data.counters || {}
        const busyEntries = (data.gate?.entries || []).filter((e) => e.busy)
        const groups = data.gate?.groups || []
        const voiceGroups = data.gate?.voiceGroups || []
        const stateColor = conn.state === 'connected'
          ? '#2e9e5b'
          : conn.state === 'error' ? 'var(--destructive, #d9534f)' : 'inherit'
        return h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 6,
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, 'OneBot 传输'),
          h('span', { style: { fontSize: 12.5, color: stateColor, fontWeight: 600 } }, QQ_STATE_LABELS[conn.state] || conn.state || '未知'),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11, opacity: 0.6 } },
            `重连 ${conn.reconnects ?? 0} 次 · 心跳 ${conn.lastHeartbeatAt ? new Date(conn.lastHeartbeatAt).toLocaleTimeString() : '—'} · 每 10s 刷新`)),
        h('div', { style: { fontSize: 11.5, opacity: 0.75, wordBreak: 'break-all' } }, `地址：${conn.url || '未配置'}`),
        conn.lastError
          ? h('div', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)', wordBreak: 'break-all' } }, `最近错误：${conn.lastError}`)
          : null,
        h('div', { style: { fontSize: 12 } },
          (() => {
            // D72：OneBot 块显示 OneBot 自己的计数（分账）；official 块在下方各显各的。
            const c = data.onebotCounters || counters
            return `计数：收 ${c.received ?? 0} · 回 ${c.replied ?? 0} · 丢 ${c.dropped ?? 0}`
              + ` · 未绑档 ${c.unbound ?? 0} · 失败 ${c.failed ?? 0} · 命令 ${c.commands ?? 0}（D65）`
          })()),
        h('div', { style: { fontSize: 11.5, opacity: 0.75 } },
          `已绑档入口：${qqBoundCounts(bindings, groupLinks).onebot} 个（私聊 / 数字群；含官方归一到数字群的群）`),
        busyEntries.length > 0 || groups.length > 0 || voiceGroups.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7 } },
            busyEntries.length > 0 ? `忙线：${busyEntries.map((e) => e.key).join('、')}${groups.length > 0 || voiceGroups.length > 0 ? '　' : ''}` : '',
            groups.length > 0 ? `群窗口：${groups.map((g) => `${g.groupId}×${g.windowCount}`).join('、')}` : '',
            voiceGroups.length > 0 ? `群语音窗口：${voiceGroups.map((g) => `${g.groupId}×${g.windowCount}`).join('、')}` : '')
          : null,
        officialCard(data.official, qqBoundCounts(bindings, groupLinks).official))
      }

      /** 官方 Bot 传输状态块（D70；传输未创建 = data.official 缺席 → 不渲染）。
       *  D72：计数与 OneBot 分账各显各的。D73：openid 列表为纯展示（新→旧 + 来源/时间），
       *  一键添加入口移到表单「主人 openid 列表」旁的「添加」面板。 */
      function officialCard(official, boundCount = 0) {
        if (!official) return null
        const ofcColor = official.state === 'connected'
          ? '#2e9e5b'
          : official.state === 'error' ? 'var(--destructive, #d9534f)' : 'inherit'
        const tokenLeft = official.tokenExpiresAt
          ? `${Math.max(0, Math.round((official.tokenExpiresAt - Date.now()) / 60000))} 分钟`
          : '未获取'
        const c = official.counters || {}
        const seen = official.lastOpenids || []
        return h('div', { style: { borderTop: '1px dashed var(--border, rgba(127,127,127,.35))', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('strong', { style: { fontSize: 13 } }, '官方 Bot 传输'),
            h('span', { style: { fontSize: 12.5, color: ofcColor, fontWeight: 600 } }, QQ_STATE_LABELS[official.state] || official.state || '未知'),
            h('span', { style: { flex: 1 } }),
            h('span', { style: { fontSize: 11, opacity: 0.6 } },
              `AppID ${official.appId || '—'} · token 剩余 ${tokenLeft} · 重连 ${official.reconnects ?? 0} 次`)),
          official.lastError
            ? h('div', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)', wordBreak: 'break-all' } }, `最近错误：${official.lastError}`)
            : null,
          h('div', { style: { fontSize: 12 } },
            `计数：收 ${c.received ?? 0} · 回 ${c.replied ?? 0} · 丢 ${c.dropped ?? 0}`
            + ` · 未绑档 ${c.unbound ?? 0} · 失败 ${c.failed ?? 0} · 命令 ${c.commands ?? 0}（各自分账，D72）`),
          h('div', { style: { fontSize: 11.5, opacity: 0.75 } },
            `已绑档入口：${boundCount} 个（官方群 openid + 归一到数字群的群 + 私聊共用）`),
          official.lastGroupDiag
            ? h('div', { style: { fontSize: 11.5, opacity: 0.8, wordBreak: 'break-all' } },
              `最近群消息：${official.lastGroupDiag.text || '（空正文）'}`
              + ` · @识别 ${official.lastGroupDiag.atMe ? '是' : '否'}`
              + ` · ${official.lastGroupDiag.action}`
              + ` · 入口 ${official.lastGroupDiag.entry || '—'}`
              + ` · ${new Date(official.lastGroupDiag.at).toLocaleTimeString()}`)
            : null,
          seen.length > 0
            ? h('div', { style: { fontSize: 11.5, opacity: 0.8, wordBreak: 'break-all', display: 'flex', flexDirection: 'column', gap: 2 } },
              `最近 openid（新→旧，一键添加入口在下方「主人 openid 列表」旁）：`,
              ...seen.map((r) => h('div', { key: r.openid, style: { fontSize: 11, opacity: 0.85 } },
                `${r.openid} · 来自${r.entry} · ${new Date(r.at).toLocaleTimeString()}`)))
            : h('div', { style: { fontSize: 11.5, opacity: 0.7, wordBreak: 'break-all' } },
              `最近 openid：—（收到第一条私聊/群消息后出现在这里；被动回复在途 ${official.pendingReplies ?? 0} 条）`))
      }

      function QqConfigPage({ view, form, overview, reloadOverview, coreForm, tab = 'general' }) {
        const snapshot = form?.state
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [saving, setSaving] = useState(false)
        const [showOpenidPicker, setShowOpenidPicker] = useState(false)
        // 2026-12-18 官方 Bot 扫码连接：当前扫码会话（服务端单例，含二维码 data URL 与结果凭证）。
        const [qrSession, setQrSession] = useState(null)
        const [qrError, setQrError] = useState('')
        const [qqStatusData, setQqStatusData] = useState(null)
        const [qqStatusError, setQqStatusError] = useState(null)
        // 状态轮询上提到表单层（D73）：状态卡与「添加 openid」面板共用同一份数据，不双轮询。
        useEffect(() => {
          if (view === 'summary') return
          let alive = true
          const load = async () => {
            try {
              const res = await fetch('/pet/v1/qq/status', { credentials: 'same-origin', cache: 'no-store' })
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) {
                setQqStatusError({ code: body?.error?.code ?? `HTTP ${res.status}`, message: body?.error?.message || `HTTP ${res.status}` })
              } else {
                setQqStatusError(null)
                setQqStatusData(body)
              }
            } catch (error) {
              if (alive) setQqStatusError({ code: 'network', message: error?.message || '网络错误' })
            }
          }
          load()
          const timer = setInterval(load, QQ_STATUS_POLL_MS)
          return () => { alive = false; clearInterval(timer) }
        }, [view])
        useEffect(() => {
          const sid = qrSession?.id
          if (!sid) return undefined
          let alive = true
          let timer = null
          const pollOnce = async () => {
            try {
              const res = await fetch(`/pet/v1/admin/qq/qr/status?id=${encodeURIComponent(sid)}`, { credentials: 'same-origin', cache: 'no-store' })
              const body = await res.json().catch(() => null)
              if (!alive) return false
              if (!res.ok || !body?.ok) {
                setQrError((body && body.error && body.error.message) || `HTTP ${res.status}`)
                return false
              }
              const s = body.session
              if (!s || s.id !== sid) {
                setQrSession(null)
                setQrError('扫码会话已结束，请重新生成二维码')
                return false
              }
              setQrSession(s)
              if (s.state === 'success') {
                const fallback = normalizeQqDraft(snapshot?.value)
                setDraft((prev) => {
                  const cur = prev ?? {
                    ...fallback,
                    adminQqsText: fallback.adminQqs.join(', '),
                    ownerOpenidsText: fallback.official.ownerOpenids.join(', '),
                  }
                  return {
                    ...cur,
                    official: {
                      ...cur.official,
                      appId: s.appId || cur.official.appId,
                      appSecret: s.appSecret || cur.official.appSecret,
                      enabled: true,
                    },
                  }
                })
                setQrError('')
                setStatus(`扫码成功：已填入 AppID ${s.appId}（AppSecret 一并填入）并勾选启用，点「保存」后生效`)
                return false
              }
              if (s.state === 'failed' || s.state === 'timeout') {
                setQrError(s.error || (s.state === 'timeout' ? '等待扫码超时，请重新生成二维码' : '扫码连接失败'))
                return false
              }
              if (s.state === 'canceled') {
                setQrSession(null)
                return false
              }
              return true
            } catch (error) {
              if (alive) setQrError(error?.message || '网络错误')
              return false
            }
          }
          const loop = async () => {
            const keep = await pollOnce()
            if (alive && keep) timer = setTimeout(loop, 1500)
          }
          loop()
          return () => { alive = false; if (timer) clearTimeout(timer) }
        }, [qrSession?.id])
        if (view === 'summary') {
          return h('span', null, 'QQ 双传输（官方 Bot + OneBot 11，可并存）：文本 + 语音（silk）闭环 + D23 群闸门；未绑档静默丢弃（D22）')
        }
        const saved = normalizeQqDraft(snapshot?.value)
        // adminQqs/ownerOpenids 在草稿里是逗号分隔文本（编辑面），保存时才解析回数组
        const base = draft ?? { ...saved, adminQqsText: saved.adminQqs.join(', '), ownerOpenidsText: saved.official.ownerOpenids.join(', ') }
        const writable = Boolean(snapshot?.writable) && !saving
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const patchOnebot = (next) => patch({ onebot: { ...base.onebot, ...next } })
        const patchOfficial = (next) => patch({ official: { ...base.official, ...next } })
        // 2026-12-18 官方 Bot 扫码连接：生成二维码 → 1.5s 轮询 → 成功自动填 AppID/AppSecret。
        // 服务端会话是单例；二维码过期由服务端/SDK 自动换新码（每次轮询带回最新 qr）。
        const startQrConnect = async () => {
          if (!writable) return
          setQrError('')
          setQrSession(null)
          try {
            const res = await fetch('/pet/v1/admin/qq/qr/start', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}',
            })
            const body = await res.json().catch(() => null)
            if (!res.ok || !body?.ok) throw new Error((body && body.error && body.error.message) || `HTTP ${res.status}`)
            if (body.session) setQrSession(body.session)
          } catch (error) {
            setQrError(error?.message || '网络错误')
          }
        }
        const cancelQrConnect = async () => {
          const sid = qrSession?.id
          setQrSession(null)
          setQrError('')
          try {
            await fetch('/pet/v1/admin/qq/qr/cancel', {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
              body: JSON.stringify(sid ? { id: sid } : {}),
            })
          } catch {
            /* 取消失败不阻断：服务端会话 5 分钟自动超时 */
          }
        }
        // D73：「添加 openid」面板数据源 = 状态轮询的 official.lastOpenids（新者在前，≤10）。
        const seenOpenids = (qqStatusData?.official?.lastOpenids || []).slice(0, 10)
        const currentOwners = String(base.ownerOpenidsText || '')
          .split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean)
        const addToOwners = (oid) => {
          if (currentOwners.includes(oid)) {
            setStatus('该 openid 已在主人列表里')
            return
          }
          patch({ ownerOpenidsText: [...currentOwners, oid].join(', ') })
          setStatus('已把 openid 加进主人列表（记得点保存）')
        }
        const patchGate = (next) => patch({ gate: { ...base.gate, ...next } })
        const save = async () => {
          if (!form || !writable) return
          setSaving(true)
          setStatus('保存中…')
          try {
            const clampNum = (v, d, min, max) => {
              const n = Number(v)
              return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d
            }
            const adminQqs = String(base.adminQqsText || '')
              .split(/[,，;；\s]+/)
              .map((s) => Number(s.trim()))
              .filter((n) => Number.isSafeInteger(n) && n > 0)
            const ownerOpenids = String(base.ownerOpenidsText || '')
              .split(/[,，;；\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
            const outputMode = ['text', 'voice', 'text+voice'].includes(String(base.outputMode))
              ? String(base.outputMode) : 'text'
            const ops = [
              { op: 'set', path: ['onebot'], value: {
                enabled: base.onebot.enabled === true,
                wsUrl: String(base.onebot.wsUrl || '').trim(),
                token: String(base.onebot.token || '').trim(),
                tokenEnv: String(base.onebot.tokenEnv || '').trim(),
              } },
              { op: 'set', path: ['official'], value: {
                enabled: base.official.enabled === true,
                appId: String(base.official.appId || '').trim(),
                appSecret: String(base.official.appSecret || '').trim(),
                secretEnv: String(base.official.secretEnv || '').trim(),
                ownerOpenids,
                // D140：旧字段写回 false，一次保存即完成迁移（后端 normalize 顶层优先）。
                groupMessages: false,
                groupEventName: String(base.official.groupEventName || '').trim().toUpperCase(),
              } },
              { op: 'set', path: ['adminQqs'], value: adminQqs },
              { op: 'set', path: ['groupLinks'], value: Array.isArray(base.groupLinks) ? base.groupLinks : [] },
              { op: 'set', path: ['customEntries'], value: Array.isArray(base.customEntries) ? base.customEntries : [] },
              { op: 'set', path: ['groupMessages'], value: base.groupMessages === true },
              { op: 'set', path: ['gate'], value: {
                requireAt: base.gate.requireAt !== false,
                perGroupPerMinute: clampNum(base.gate.perGroupPerMinute, 6, 1, 60),
                userCooldownSec: clampNum(base.gate.userCooldownSec, 60, 0, 3600),
                voicePerGroupPerMinute: clampNum(base.gate.voicePerGroupPerMinute, 3, 1, 60),
              } },
              { op: 'set', path: ['outputMode'], value: outputMode },
              { op: 'set', path: ['ffmpegPath'], value: String(base.ffmpegPath || '').trim() },
              { op: 'set', path: ['unboundNotice'], value: base.unboundNotice === true },
            ]
            const ok = await form.mutate(ops, snapshot?.revision)
            if (ok) {
              setDraft(null)
              setStatus('已保存（传输即热重连，闸门参数即时生效）')
            } else {
              setStatus('保存失败：宿主拒绝了这次配置（请检查字段）')
            }
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          } finally {
            setSaving(false)
          }
        }
        const numberField = (label, value, onChange, opts = {}) => h('div', { style: { flex: opts.flex || '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4 } },
          h('label', { style: labelStyle }, label),
          h('input', {
            type: 'number', style: inputStyle, value, min: opts.min, max: opts.max,
            disabled: !writable, onChange: (e) => onChange(e.currentTarget.value),
          }))
        const titles = { general: 'QQ · 通用配置', onebot: 'QQ · OneBot 11', official: 'QQ · 官方 Bot' }
        // 2026-12-18 官方 Bot 扫码连接区（QQ 开放平台第三方 Agent 扫码 SDK）：
        // 手机 QQ 扫码授权后自动填 AppID / AppSecret，用户点底部「保存」生效。
        const qrPanel = h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 8, padding: 10,
            display: 'flex', flexDirection: 'column', gap: 8,
          },
        },
        h('strong', { style: { fontSize: 12.5 } }, '扫码连接（手机 QQ 扫二维码自动获取 AppID / AppSecret）'),
        h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7, lineHeight: 1.6 } },
          '点「生成二维码」后用手机 QQ 扫码，在手机上选择要连接的 QQ 机器人并确认；成功后自动填入下方 AppID 与 AppSecret 并勾选启用（仍需点底部「保存」生效）。'
          + '二维码 5 分钟内有效，过期会自动换新码；AppSecret 只在内存里保留到本轮扫码会话结束。'),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            style: { ...buttonStyle, fontWeight: 600 },
            disabled: !writable || qrSession?.state === 'pending',
            onClick: startQrConnect,
          }, qrSession?.state === 'pending' ? '等待手机扫码…' : '生成二维码（扫码连接）'),
          qrSession?.state === 'pending'
            ? h('button', { type: 'button', style: { ...buttonStyle }, disabled: !qrSession?.id, onClick: cancelQrConnect }, '取消扫码')
            : null),
        qrSession?.state === 'pending' && qrSession?.qr
          ? h('div', { style: { display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' } },
            h('img', {
              src: qrSession.qr,
              alt: 'QQ 机器人扫码连接二维码',
              width: 180,
              height: 180,
              style: { width: 180, height: 180, borderRadius: 6, background: '#fff', padding: 4, boxSizing: 'border-box' },
            }),
            h('div', { style: { fontSize: 11.5, opacity: 0.75, lineHeight: 1.8 } },
              '打开手机 QQ → 扫一扫', h('br'), '选择要连接的 QQ 机器人并确认',
              qrSession?.refreshes
                ? h('div', { style: { opacity: 0.8 } }, `二维码已自动刷新 ${qrSession.refreshes} 次`)
                : null))
          : qrSession?.state === 'pending'
            ? h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7 } }, '正在向 QQ 开放平台申请二维码…')
            : null,
        qrError
          ? h('div', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)', wordBreak: 'break-all' } }, `扫码连接失败：${qrError}`)
          : null)
        const intros = {
          general: '群内默认仅 @ 触发；「获取群内全部消息」开关在这里，OneBot 与官方 Bot 共用（开启后非 @ 群消息只记日志、不回复）。主人不受群闸门抑制。未绑档的入口消息静默丢弃、不自动建档（D22）。任何语音失败都会自动降级补发文本（红线 7）。搜索 / 推理按通道配置；回复字数上限按档设置，档与入口里每个档卡单独填。',
          onebot: '插件作为 ws 客户端主动连协议端（NotRainMeow 等，同机 127.0.0.1 或公网域名 + HTTPS 反代，禁止裸 HTTP 公网）。管理员 QQ 号在这里配，两种传输可并存。',
          official: 'QQ 开放平台官方 Bot（appid + secret）。默认只收「@ 它」的群消息与私聊；「获取群内全部消息」开关在通用配置（只记日志不回复）。语音可收发：收用 QQ 平台识别（缺结果时退咱们的 STT），发用咱们的 TTS。openid 是平台按机器人 + 用户生成的稳定 ID，和 OneBot 的 QQ 号是两套。被动回复每条消息最多 5 次（60 分钟内）。',
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 } },
          h('h2', { style: { margin: 0, fontSize: 16, fontWeight: 600 } }, titles[tab] || titles.general),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7, lineHeight: 1.7 } }, intros[tab] || intros.general),
          tab === 'general' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
            h(QqStatusCard, { data: qqStatusData, error: qqStatusError, bindings: overview?.bindings, groupLinks: base.groupLinks ?? [] }),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
              h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
                h('input', { type: 'checkbox', checked: base.groupMessages, disabled: !writable, onChange: (e) => patch({ groupMessages: e.target.checked }) }),
                '获取群内全部消息（D140：OneBot 与官方 Bot 通用）'),
              h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65, lineHeight: 1.6 } },
                '开启后，群里所有人说的话都只写入对应档的日志供事后复盘（带身份标签、正文按不可信内容包裹），不进模型、不回复。'
                + '关闭时只处理 @ 机器人的群消息：OneBot 协议端即使全量上报也直接丢弃非 @，官方 Bot 只收平台推送的 @ 消息。'
                + '官方 Bot 需在 QQ 开放平台后台开通「获取群内全部消息」权限；事件名若有差异在「官方 Bot」页填。')),
            h(EntryBindingSection, {
              title: '入口绑定（QQ 主人 / 群聊）',
              // D165：已双填归一的官方入口不再显示——运行时消息已走数字群入口，留着是孤儿。
              entries: ['qq-private',
                ...(overview?.knownEntries ?? []).filter((e) => {
                  if (!e.startsWith('qq-group:') && !e.startsWith('qq-official-group:') && !e.startsWith('dm:')) return false
                  if (!e.startsWith('qq-official-group:')) return true
                  const oid = e.slice('qq-official-group:'.length)
                  return !(base.groupLinks ?? []).some((l) => l.openid === oid)
                })],
              overview, reloadOverview, allowCustomGroup: true,
              // D163/D165：官方群 openid 下拉数据源；已归一的群不再重复列出。
              officialGroups: (qqStatusData?.official?.recentGroups ?? [])
                .filter((g) => !(base.groupLinks ?? []).some((l) => l.openid === g.groupId)),
              // D167：状态卡「最近 openid」也进下拉——之前只有群 openid 数据源，
              // 状态卡看得到的发送者 openid 在下拉里选不到，用户以为没更新。
              recentOpenids: (qqStatusData?.official?.lastOpenids ?? [])
                .filter((r) => !(base.groupLinks ?? []).some((l) => l.openid === r.openid)),
              groupLinks: base.groupLinks ?? [],
              onLinkGroups: (openid, groupId) => patch({
                groupLinks: [...(base.groupLinks ?? []).filter((l) => l.openid !== openid), { openid, groupId }],
              }),
              // D166：手动入口清单来自已保存配置；入口区「保存入口」按钮调这里写配置，
              // 成功后同步草稿，避免随后点顶部「保存」把刚存的入口覆盖回去。
              customEntries: base.customEntries ?? [],
              onPersistEntries: async (list) => {
                if (!form || !snapshot?.writable) return false
                try {
                  const ok = await form.mutate([{ op: 'set', path: ['customEntries'], value: list }], snapshot?.revision) === true
                  // 落盘成功才同步草稿：失败时不动草稿，避免顶部「保存」把未落盘的入口再写回去。
                  if (ok) patch({ customEntries: list })
                  return ok
                } catch {
                  return false
                }
              },
            }),
            h(ChannelKnobFields, {
              channel: 'qq', snapshot: coreForm?.snapshot, mutate: coreForm?.mutate,
              hint: 'QQ 官方 Bot 与 OneBot 两种传输共用这一份；群场景默认关搜索 / 低推理，私聊按这里的值。入口级 /pet 搜索|推理 覆盖优先。',
            })) : null,
          tab === 'onebot' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.onebot.enabled, disabled: !writable, onChange: (e) => patchOnebot({ enabled: e.target.checked }) }),
              '启用 OneBot 传输'),
            field('协议端 ws 地址', textInput(base.onebot.wsUrl, (v) => patchOnebot({ wsUrl: v }), { placeholder: 'ws://127.0.0.1:3001', disabled: !writable })),
            h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
              h('div', { style: { flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: 4 } },
                h('label', { style: labelStyle }, 'token（明文）'),
                h('input', { type: 'password', style: inputStyle, value: base.onebot.token, autoComplete: 'off', disabled: !writable, onChange: (e) => patchOnebot({ token: e.currentTarget.value }) }))),
            field('主人 / 管理员 QQ 号（逗号分隔；多个号都算同一个主人，私聊共用 QQ 主人入口）',
              textInput(base.adminQqsText, (v) => patch({ adminQqsText: v }), { placeholder: '如 10000, 12345', disabled: !writable }))
          ) : null,
          tab === 'official' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            qrPanel,
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('strong', { style: { fontSize: 13 } }, '官方 Bot（QQ 开放平台，D70）'),
              h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
                h('input', { type: 'checkbox', checked: base.official.enabled, disabled: !writable, onChange: (e) => patchOfficial({ enabled: e.target.checked }) }),
                '启用官方 Bot 传输（可与 OneBot 并存；文本 + 语音；收语音用平台识别、发语音用咱们的 TTS）'),
              h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
                field('AppID', textInput(base.official.appId, (v) => patchOfficial({ appId: v }), { placeholder: '开放平台 AppID', spellCheck: false, disabled: !writable })),
                h('div', { style: { flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: 4 } },
                  h('label', { style: labelStyle }, 'AppSecret（明文）'),
                  h('input', { type: 'password', style: inputStyle, value: base.official.appSecret, autoComplete: 'off', disabled: !writable, onChange: (e) => patchOfficial({ appSecret: e.currentTarget.value }) }))),
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' } },
                h('div', { style: { flex: 1, minWidth: 260, display: 'flex', flexDirection: 'column', gap: 4 } },
                  h('label', { style: labelStyle }, '主人 openid 列表（逗号分隔；多个 ID 都算同一个主人，私聊共用 QQ 主人入口）'),
                  textInput(base.ownerOpenidsText, (v) => patch({ ownerOpenidsText: v }), { placeholder: '私聊机器人一句即出现在「添加」面板；也可手填', spellCheck: false, disabled: !writable })),
                h('button', {
                  type: 'button',
                  disabled: !writable,
                  onClick: () => setShowOpenidPicker((v) => !v),
                  style: { ...fieldButtonStyle, whiteSpace: 'nowrap' },
                }, showOpenidPicker ? '收起 ▴' : '添加 ▾')),
              showOpenidPicker
                ? h('div', {
                  style: {
                    border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 8,
                    padding: 10, display: 'flex', flexDirection: 'column', gap: 6,
                  },
                },
                seenOpenids.length === 0
                  ? h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7 } },
                    '还没有捕获到 openid——让要加主人的人私聊机器人一句、或在群里 @ 一下，这里就会出现（从新到旧，最多 10 条）。')
                  : [
                    h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7 } }, '最近捕获（从新到旧，点「添加为主人」）：'),
                    ...seenOpenids.map((r) => {
                      const already = currentOwners.includes(r.openid)
                      return h('div', {
                        key: r.openid,
                        style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', wordBreak: 'break-all' },
                      },
                      h('span', { style: { fontSize: 11.5, flex: 1, minWidth: 160 } },
                        `${r.openid}（来自${r.entry} · ${new Date(r.at).toLocaleTimeString()}）`),
                      h('button', {
                        type: 'button',
                        disabled: already || !writable,
                        onClick: () => addToOwners(r.openid),
                        style: { ...buttonStyle, fontSize: 11.5 },
                      }, already ? '已在列表' : '添加为主人'))
                    })
                  ],
                )
                : null,
              h('div', { style: { borderTop: '1px solid var(--border, rgba(127,127,127,.25))', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
                h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7 } }, '「获取群内全部消息」开关已移至「通用配置」，OneBot 与官方 Bot 共用。'),
                base.groupMessages
                  ? field('全量群消息事件名（仅官方传输；一般留空，真机抓到不同事件名才填）',
                    textInput(base.official.groupEventName, (v) => patchOfficial({ groupEventName: v }), { placeholder: '留空 = GROUP_MESSAGE_CREATE', spellCheck: false, disabled: !writable }))
                  : null),
              h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65 } },
                '官方传输默认只收「@ 它」的群消息与「私聊它」的消息（平台特性）；在「通用配置」开启「获取群内全部消息」并在平台后台开通权限后，还可收到群内全部消息——只写入日志、不回复。'
                + 'openid 是平台按「机器人 appid + 用户」生成的匿名稳定 ID（拿不到 QQ 号，故此处与 OneBot 的管理员 QQ 号是两套）。'
                + '主人支持填多个（逗号分隔）；所有主人——无论从 OneBot（QQ 号）还是官方传输（openid）进来——私聊共用 qq-private 同一档同一份对话记忆。'
                + '群入口按 openid 独立（qq-official-group:*，需在「档与入口」绑定档后才会生成）。'
                + '被动回复每条消息最多 5 次（60 分钟内），回复单条上限沿用「通用配置」里的闸门。')))
          : null,
          tab === 'general' ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.gate.requireAt, disabled: !writable, onChange: (e) => patchGate({ requireAt: e.target.checked }) }),
              '群内仅 @ 机器人触发（关掉后群里所有文本都会接话，慎关）'),
            h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
              numberField('单群每分钟回复上限', base.gate.perGroupPerMinute, (v) => patchGate({ perGroupPerMinute: v }), { min: 1, max: 60 }),
              numberField('单群每分钟语音转写上限', base.gate.voicePerGroupPerMinute, (v) => patchGate({ voicePerGroupPerMinute: v }), { min: 1, max: 60 }),
              numberField('同用户冷却（秒）', base.gate.userCooldownSec, (v) => patchGate({ userCooldownSec: v }), { min: 0, max: 3600 })),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            field('输出模式', h('select', {
              style: inputStyle, value: base.outputMode, disabled: !writable,
              onChange: (e) => patch({ outputMode: e.currentTarget.value }),
            }, OUTPUT_MODES.map((m) => h('option', { key: m.id, value: m.id, disabled: m.disabled, style: optionStyle }, m.label)))),
            field('ffmpeg 路径（语音输出 silk 转码；留空 = 只查 PATH）',
              textInput(base.ffmpegPath, (v) => patch({ ffmpegPath: v }), { placeholder: '如 C:/path/ffmpeg.exe（也可装进 PATH）', spellCheck: false, disabled: !writable })),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.unboundNotice, disabled: !writable, onChange: (e) => patch({ unboundNotice: e.target.checked }) }),
              '主人私聊入口未绑档时回复提示（群内始终静默）'))) : null,
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, saving ? '保存中…' : '保存'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          snapshot && !snapshot.writable
            ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。')
            : null)
      }

      // D77：QQ 行不再挂 plugins.row.config——QqConfigPage 只在 设置 → 鲸鱼娘 →
      // 聊天软件 · QQ 页签挂载（configForms.get('pet-suite-qq')，与槽位无关）。

      // ── 直播（BiliBili / B 站弹幕）配置页（M6 前置 / D66；D74 组件改名 bilibili）──
      // 三窗管线 + 敏感词/抽样/冷却节流 + 桌宠在线门；回复落会话（桌宠半消费）。
      const LIVE_STATUS_POLL_MS = 5_000

      function normalizeLiveDraft(value) {
        const v = value && typeof value === 'object' ? value : {}
        const num = (raw, d) => (Number.isFinite(Number(raw)) ? Number(raw) : d)
        const words = Array.isArray(v.sensitiveWords)
          ? v.sensitiveWords.map((w) => String(w ?? '').trim()).filter(Boolean)
          : []
        const accentsSrc = v.bubbleAccents && typeof v.bubbleAccents === 'object' ? v.bubbleAccents : {}
        return {
          enabled: v.enabled === true,
          roomId: typeof v.roomId === 'string' ? v.roomId : '',
          offlinePollSec: num(v.offlinePollSec, 60),
          ownerUid: num(v.ownerUid, 0),
          thanksGift: v.thanksGift !== false,
          thanksGuard: v.thanksGuard !== false,
          thanksFollow: v.thanksFollow === true,
          speak: v.speak !== false,
          sampleRate: num(v.sampleRate, 0.25),
          userCooldownSec: num(v.userCooldownSec, 60),
          sensitiveWords: words,
          danmakuWindow: num(v.danmakuWindow, 10),
          giftWindow: num(v.giftWindow, 10),
          bubbleMerge: v.bubbleMerge !== false,
          bubbleMergeWindowMs: num(v.bubbleMergeWindowMs, 2000),
          bubbleAccents: {
            p0: typeof accentsSrc.p0 === 'string' ? accentsSrc.p0 : '#e8a33d',
            p1: typeof accentsSrc.p1 === 'string' ? accentsSrc.p1 : '#6fb7ff',
            p2: typeof accentsSrc.p2 === 'string' ? accentsSrc.p2 : '#8fd07a',
          },
        }
      }

      /** 2026-12-22 抖音直播草稿：形状同 normalizeLiveDraft，另有 cookie / ownerUid 字符串、无 offlinePollSec。 */
      function normalizeDouyinDraft(value) {
        const v = value && typeof value === 'object' ? value : {}
        const num = (raw, d) => (Number.isFinite(Number(raw)) ? Number(raw) : d)
        const words = Array.isArray(v.sensitiveWords)
          ? v.sensitiveWords.map((w) => String(w ?? '').trim()).filter(Boolean)
          : []
        const accentsSrc = v.bubbleAccents && typeof v.bubbleAccents === 'object' ? v.bubbleAccents : {}
        return {
          enabled: v.enabled === true,
          roomId: typeof v.roomId === 'string' ? v.roomId : '',
          cookie: typeof v.cookie === 'string' ? v.cookie : '',
          ownerUid: v.ownerUid === undefined || v.ownerUid === null ? '' : String(v.ownerUid),
          thanksGift: v.thanksGift !== false,
          thanksGuard: v.thanksGuard !== false,
          thanksFollow: v.thanksFollow === true,
          speak: v.speak !== false,
          sampleRate: num(v.sampleRate, 0.25),
          userCooldownSec: num(v.userCooldownSec, 60),
          sensitiveWords: words,
          danmakuWindow: num(v.danmakuWindow, 10),
          giftWindow: num(v.giftWindow, 10),
          bubbleMerge: v.bubbleMerge !== false,
          bubbleMergeWindowMs: num(v.bubbleMergeWindowMs, 2000),
          bubbleAccents: {
            p0: typeof accentsSrc.p0 === 'string' ? accentsSrc.p0 : '#e8a33d',
            p1: typeof accentsSrc.p1 === 'string' ? accentsSrc.p1 : '#6fb7ff',
            p2: typeof accentsSrc.p2 === 'string' ? accentsSrc.p2 : '#8fd07a',
          },
        }
      }

      /** D76 浏览器接力：生成在直播间页面控制台执行的脚本（每 60s 把页面同源
       *  getDanmuInfo 的 token+host 喂给宿主，绕开服务端 -352 指纹风控）。
       *  纯函数（origin/roomId 入参）便于单测；no-cors 直发、不读响应。 */
      function buildLiveBridgeScript(origin, roomId) {
        const base = String(origin || '').replace(/\/+$/, '')
        const rid = String(roomId || '').trim() || '0'
        return [
          '// 鲸鱼娘 · B 站弹幕接力（D76）——在直播间页面 F12 控制台粘贴执行，每 60s 自动续喂',
          '(function () {',
          '  const HOST = ' + JSON.stringify(base) + ';',
          '  const ROOM = ' + JSON.stringify(rid) + ';',
          '  const feed = async () => {',
          '    try {',
          '      const r = await fetch("/xlive/web-room/v1/index/getDanmuInfo?id=" + ROOM + "&type=0&web_location=444.8", { credentials: "include" });',
          '      const j = await r.json();',
          '      if (!j || j.code !== 0 || !j.data || !j.data.token) { console.warn("[鲸鱼娘] 接力取 key 失败", j && j.code); return; }',
          '      await fetch(HOST + "/pet/v1/live/bridge", { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ roomId: ROOM, token: j.data.token, host_list: j.data.host_list }) });',
          '      // no-cors 读不到宿主响应：是否被接受以宿主「直播状态卡」的接力行显示为准',
          '      console.log("[鲸鱼娘] 接力 key 已发送", new Date().toLocaleTimeString());',
          '    } catch (e) { console.warn("[鲸鱼娘] 接力异常", e); }',
          '  };',
          '  feed();',
          '  clearInterval(window.__whaleBridgeTimer);',
          '  window.__whaleBridgeTimer = setInterval(feed, 60000);',
          '  console.log("[鲸鱼娘] 接力已启动（每 60s 续喂；关闭页面即停止）");',
          '})();',
        ].join('\n')
      }

      /** 2026-12-22 抖音直播连接状态卡：5s 轮询 /pet/v1/douyin/status。 */
      function DouyinStatusCard() {
        const [state, setState] = useState({ status: 'loading' })
        useEffect(() => {
          let alive = true
          const load = async () => {
            try {
              const res = await fetch('/pet/v1/douyin/status', { credentials: 'same-origin', cache: 'no-store' })
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) setState({ status: 'error', code: body?.error?.code ?? `HTTP ${res.status}`, message: body?.error?.message || `HTTP ${res.status}` })
              else setState({ status: 'ready', data: body })
            } catch (error) {
              if (alive) setState({ status: 'error', code: 'network', message: error?.message || '网络错误' })
            }
          }
          load()
          const timer = setInterval(load, LIVE_STATUS_POLL_MS)
          return () => { alive = false; clearInterval(timer) }
        }, [])
        if (state.status === 'loading') return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '抖音直播状态读取中…')
        if (state.status === 'error') {
          const hint = state.code === 'douyin-component-disabled' ? '（到 Plugins → dsh-pet-suite → 包含的组件 开启 douyin 后可用）' : ''
          return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } },
            `抖音直播状态读取失败：${state.message}${state.code ? `（${state.code}）` : ''}${hint}`)
        }
        const data = state.data || {}
        const conn = data.connection || {}
        const counters = data.counters || {}
        const color = conn.state === 'connected' ? '#2e9e5b' : conn.state === 'error' ? 'var(--destructive, #d9534f)' : 'inherit'
        const windowLines = Array.isArray(data.window) ? data.window : []
        const giftLines = Array.isArray(data.giftWindowPreview) ? data.giftWindowPreview : []
        const replies = Array.isArray(data.recentReplies) ? data.recentReplies : []
        return h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 6,
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, '抖音弹幕连接'),
          h('span', { style: { fontSize: 12.5, color, fontWeight: 600 } }, QQ_STATE_LABELS[conn.state] || conn.state || '未知'),
          h('span', { style: { fontSize: 12, color: data.online ? '#2e9e5b' : '#c07f00', fontWeight: 600 } }, data.online ? '桌宠在线' : '桌宠离线（暂停生成）'),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11, opacity: 0.6 } },
            `直播间 ${data.roomId || '—'} · 在线 ${conn.memberCount ?? 0} · 点赞 ${conn.likeTotal ?? 0} · 重连 ${conn.reconnects ?? 0} 次 · 每 5s 刷新`)),
        h('div', { style: { fontSize: 11.5, opacity: 0.7, wordBreak: 'break-all' } },
          `内部房间 ${conn.resolvedRoomId || '—'} · 登录态 ${conn.authenticated ? '已带 Cookie' : '匿名'} · 未识别事件 ${conn.ignored ?? 0}`),
        conn.lastError
          ? h('div', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)', wordBreak: 'break-all' } }, `最近错误：${conn.lastError}`)
          : null,
        h('div', { style: { fontSize: 12 } },
          `计数：收 ${counters.received ?? 0} · 生成 ${counters.generated ?? 0} · 抽样丢 ${counters.sampled ?? 0}`
          + ` · 节流丢 ${counters.dropped ?? 0} · 离线丢 ${counters.unavailable ?? 0} · 未绑档 ${counters.unbound ?? 0} · 失败 ${counters.failed ?? 0}`),
        windowLines.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `弹幕窗口（注入 ${windowLines.length} 条）：\n${windowLines.slice(-5).join('\n')}`)
          : null,
        giftLines.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `礼物窗口（注入 ${giftLines.length} 条）：\n${giftLines.slice(-5).join('\n')}`)
          : null,
        replies.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `最近回复：\n${replies.slice(-3).join('\n')}`)
          : null)
      }

      /** 连接状态卡：5s 轮询 /pet/v1/live/status（弹幕节奏快，比 QQ 的 10s 密）。 */
      function LiveStatusCard() {
        const [state, setState] = useState({ status: 'loading' })
        useEffect(() => {
          let alive = true
          const load = async () => {
            try {
              const res = await fetch('/pet/v1/live/status', { credentials: 'same-origin', cache: 'no-store' })
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) {
                setState({ status: 'error', code: body?.error?.code ?? `HTTP ${res.status}`, message: body?.error?.message || `HTTP ${res.status}` })
              } else {
                setState({ status: 'ready', data: body })
              }
            } catch (error) {
              if (alive) setState({ status: 'error', code: 'network', message: error?.message || '网络错误' })
            }
          }
          load()
          const timer = setInterval(load, LIVE_STATUS_POLL_MS)
          return () => { alive = false; clearInterval(timer) }
        }, [])
        if (state.status === 'loading') return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '直播状态读取中…')
        if (state.status === 'error') {
          const hint = state.code === 'live-component-disabled'
            ? '（到 Plugins → dsh-pet-suite → 包含的组件 开启 bilibili 后可用）'
            : ''
          return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } },
            `直播状态读取失败：${state.message}${state.code ? `（${state.code}）` : ''}${hint}`)
        }
        const data = state.data || {}
        const conn = data.connection || {}
        const counters = data.counters || {}
        const stateColor = conn.state === 'connected'
          ? '#2e9e5b'
          : conn.state === 'error' ? 'var(--destructive, #d9534f)' : 'inherit'
        const windowLines = Array.isArray(data.window) ? data.window : []
        const giftLines = Array.isArray(data.giftWindowPreview) ? data.giftWindowPreview : []
        const replies = Array.isArray(data.recentReplies) ? data.recentReplies : []
        return h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 6,
          },
        },
        conn.state === 'idle'
          ? h('div', { style: { fontSize: 11.5, opacity: 0.75 } },
            `未开播：不建弹幕连接、不走风控守候，每 ${data.offlinePollSec || 60}s 复查一次开播状态（D107）。` +
            `下次复查 ${conn.nextRetryAt ? new Date(conn.nextRetryAt).toLocaleTimeString() : '—'}。`)
          : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, 'B 站弹幕连接'),
          h('span', { style: { fontSize: 12.5, color: stateColor, fontWeight: 600 } },
            conn.patrolling
              ? `守候中（下次尝试 ${conn.nextRetryAt ? new Date(conn.nextRetryAt).toLocaleTimeString() : '—'}）`
              : QQ_STATE_LABELS[conn.state] || conn.state || '未知'),
          conn.bridgeActive
            ? h('span', { style: { fontSize: 11.5, color: '#2e9e5b', fontWeight: 600 } },
              `接力 key 在用（${conn.bridgeAt ? new Date(conn.bridgeAt).toLocaleTimeString() : '—'} 喂入）`)
            : null,
          h('span', { style: { fontSize: 12, color: data.online ? '#2e9e5b' : '#c07f00', fontWeight: 600 } }, data.online ? '桌宠在线' : '桌宠离线（暂停生成）'),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11, opacity: 0.6 } },
            `房间 ${conn.roomid || '—'} · 人气 ${conn.popularity ?? 0} · 重连 ${conn.reconnects ?? 0} 次 · 每 5s 刷新`)),
        conn.patrolling
          ? h('div', { style: { fontSize: 11.5, opacity: 0.75 } },
            '守候模式：-352 指纹风控期间按分钟级慢速重试（不撞墙，保连接信用）；风控放行即自动连回，弹幕链无需人工干预（D75）。')
          : null,
        conn.lastError
          ? h('div', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)', wordBreak: 'break-all' } }, `最近错误：${conn.lastError}`)
          : null,
        h('div', { style: { fontSize: 12 } },
          `计数：收 ${counters.received ?? 0} · 生成 ${counters.generated ?? 0} · 抽样丢 ${counters.sampled ?? 0}`
          + ` · 节流丢 ${counters.dropped ?? 0} · 离线丢 ${counters.unavailable ?? 0} · 未绑档 ${counters.unbound ?? 0} · 失败 ${counters.failed ?? 0}`),
        windowLines.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `弹幕窗口（注入 ${windowLines.length} 条）：\n${windowLines.slice(-5).join('\n')}`)
          : null,
        giftLines.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `礼物窗口（注入 ${giftLines.length} 条）：\n${giftLines.slice(-5).join('\n')}`)
          : null,
        replies.length > 0
          ? h('div', { style: { fontSize: 11.5, opacity: 0.7, whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
            `最近回复：\n${replies.slice(-3).join('\n')}`)
          : null)
      }

      /** D76 接力卡：B 站对非浏览器客户端的 getDanmuInfo 有指纹风控（-352）。本卡
       *  生成一段脚本，在直播间页面控制台执行（同站调用天然放行），把 key 喂给宿主。
       *  守候模式继续兜底；两者共存。 */
      function LiveBridgeCard({ roomId }) {
        const [copied, setCopied] = useState('')
        const origin = typeof location !== 'undefined' ? location.origin : ''
        const script = buildLiveBridgeScript(origin, roomId)
        const copy = async () => {
          try {
            if (navigator.clipboard) await navigator.clipboard.writeText(script)
            setCopied('已复制，去直播间页面 F12 控制台粘贴执行')
          } catch {
            setCopied('复制失败：请手动全选下方脚本复制')
          }
        }
        return h('div', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 8,
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, '浏览器接力（可选，绕开 -352 风控）'),
          h('span', { style: { flex: 1 } }),
          h('button', { type: 'button', style: buttonStyle, onClick: copy }, '复制脚本')),
        h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.75, lineHeight: 1.7 } },
          'B 站对服务端直连的弹幕连接信息接口有指纹级风控（-352）。在你自己浏览器的直播间页面（F12 控制台）'
          + '粘贴执行下面脚本，它会每 60s 把页面同源取得的 key 喂给宿主，弹幕链立即可用；关闭页面即停止。'
          + '不执行也没关系——守候模式会在风控放行时自动连回。'),
        h('textarea', {
          readOnly: true, value: script, spellCheck: false,
          style: {
            ...inputStyle, minHeight: 150, fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 11,
            whiteSpace: 'pre', overflow: 'auto', resize: 'vertical',
          },
        }),
        h('p', { style: { margin: 0, fontSize: 11, opacity: 0.6, lineHeight: 1.6 } },
          roomId
            ? '提示：脚本里的房间号取当前表单值，改房间号后请重新复制。'
            : '提示：先在下方填房间号并保存，脚本才能带对房间号。',
          ' 本机部署直接可用；跨机（LAN/WinServer）需把脚本里的宿主地址改成实际 IP，'
          + '且浏览器 https 页面会强制升级 http 请求——此时请给宿主配 https 反代或用 SSH 隧道。'),
        copied ? h('p', { role: 'status', style: { margin: 0, fontSize: 11.5, opacity: 0.8 } }, copied) : null)
      }

      function LiveConfigPage({ view, form, overview, reloadOverview, coreForm, platform = 'bilibili' }) {
        const snapshot = form?.state
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [saving, setSaving] = useState(false)
        const isDouyin = platform === 'douyin'
        if (view === 'summary') {
          return h('span', null, isDouyin
            ? '直播（抖音弹幕）：三窗管线 + 抽样/冷却/敏感词节流 + 桌宠在线门；未绑档静默丢弃（D22）'
            : '直播（B 站弹幕）：三窗管线 + 抽样/冷却/敏感词节流 + 桌宠在线门；未绑档静默丢弃（D22）')
        }
        const saved = isDouyin ? normalizeDouyinDraft(snapshot?.value) : normalizeLiveDraft(snapshot?.value)
        // sensitiveWords 在草稿里是逗号分隔文本（编辑面），保存时才解析回数组
        const base = draft ?? { ...saved, sensitiveWordsText: saved.sensitiveWords.join(', ') }
        const writable = Boolean(snapshot?.writable) && !saving
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const save = async () => {
          if (!form || !writable) return
          setSaving(true)
          setStatus('保存中…')
          try {
            const clampNum = (v, d, min, max) => {
              const n = Number(v)
              return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d
            }
            const clampFloat = (v, d, min, max) => {
              const n = Number(v)
              return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
            }
            const words = String(base.sensitiveWordsText || '')
              .split(/[,，;；\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
            const roomId = String(base.roomId || '').trim()
            const platformOps = isDouyin
              ? [
                { op: 'set', path: ['cookie'], value: String(base.cookie || '').trim() },
                { op: 'set', path: ['ownerUid'], value: String(base.ownerUid || '').trim() },
              ]
              : [
                { op: 'set', path: ['offlinePollSec'], value: clampNum(base.offlinePollSec, 60, 10, 3600) },
                { op: 'set', path: ['ownerUid'], value: clampNum(base.ownerUid, 0, 0, 9007199254740991) },
              ]
            const ops = [
              { op: 'set', path: ['enabled'], value: base.enabled === true && roomId !== '' },
              { op: 'set', path: ['roomId'], value: roomId },
              ...platformOps,
              { op: 'set', path: ['thanksGift'], value: base.thanksGift !== false },
              { op: 'set', path: ['thanksGuard'], value: base.thanksGuard !== false },
              { op: 'set', path: ['thanksFollow'], value: base.thanksFollow === true },
              { op: 'set', path: ['speak'], value: base.speak !== false },
              { op: 'set', path: ['sampleRate'], value: clampFloat(base.sampleRate, 0.25, 0, 1) },
              { op: 'set', path: ['userCooldownSec'], value: clampNum(base.userCooldownSec, 60, 0, 3600) },
              { op: 'set', path: ['sensitiveWords'], value: words },
              { op: 'set', path: ['danmakuWindow'], value: clampNum(base.danmakuWindow, 10, 0, 50) },
              { op: 'set', path: ['giftWindow'], value: clampNum(base.giftWindow, 10, 0, 50) },
              { op: 'set', path: ['bubbleMerge'], value: base.bubbleMerge !== false },
              { op: 'set', path: ['bubbleMergeWindowMs'], value: clampNum(base.bubbleMergeWindowMs, 2000, 0, 10000) },
              { op: 'set', path: ['bubbleAccents'], value: {
                p0: String(base.bubbleAccents?.p0 || '').trim(),
                p1: String(base.bubbleAccents?.p1 || '').trim(),
                p2: String(base.bubbleAccents?.p2 || '').trim(),
              } },
            ]
            const ok = await form.mutate(ops, snapshot?.revision)
            if (ok) {
              setDraft(null)
              setStatus(isDouyin
                ? '已保存（直播间号 / Cookie 变更即热重连，节流/呈现参数即时生效）'
                : '已保存（房间号变更即热重连，节流/呈现参数即时生效）')
            } else {
              setStatus('保存失败：宿主拒绝了这次配置（请检查字段）')
            }
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          } finally {
            setSaving(false)
          }
        }
        const numberField = (label, value, onChange, opts = {}) => h('div', { style: { flex: opts.flex || '1 1 120px', display: 'flex', flexDirection: 'column', gap: 4 } },
          h('label', { style: labelStyle }, label),
          h('input', {
            type: 'number', style: inputStyle, value, min: opts.min, max: opts.max, step: opts.step,
            disabled: !writable, onChange: (e) => onChange(e.currentTarget.value),
          }))
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 } },
          h('h2', { style: { margin: 0, fontSize: 16, fontWeight: 600 } }, isDouyin ? '直播（抖音弹幕）' : '直播（B 站弹幕）'),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7, lineHeight: 1.7 } },
            isDouyin
              ? '插件连抖音直播间弹幕（网页端只读协议；匿名可收弹幕/关注/粉丝团，礼物消息可能需要网页登录 Cookie）。'
                + '弹幕进「抖音-弹幕」窗（抽样 + 冷却 + 敏感词节流），主人 UID 的弹幕进「抖音-主人」窗（绕节流），礼物/粉丝团/关注进「抖音-礼物」窗。'
                + '三窗出厂不绑档（D22 零自动建档）——在下面给 live:dy-<直播间号> 入口绑档后才会生成。'
                + '桌宠是唯一投递面：离线时暂停全部生成；回复直接落会话，桌宠半负责气泡/朗读。'
              : '插件以匿名身份连 B 站弹幕 ws（社区通用协议）。弹幕进「b站-弹幕」窗（抽样 + 冷却 + 敏感词节流），'
                + '主人 UID 的弹幕进「b站-主人」窗（绕节流），礼物/上舰/关注进「b站-礼物」窗（谢礼文案由 LLM 生成）。'
                + '三窗出厂不绑档（D22 零自动建档）——在下面直接给 live 入口绑档后才会生成。'
                + '桌宠离线时暂停全部生成（桌宠是唯一投递面）；回复直接落会话，桌宠半负责气泡/朗读。'
                + '回复字数上限按档设置（「档与入口」里每个档卡的「回复字数上限」；谢礼与弹幕回复同一口径），留空 = 不限制；桌宠读的是会话原文、不做截断。'),
          isDouyin ? h(DouyinStatusCard) : h(LiveStatusCard),
          h(EntryBindingSection, {
            title: isDouyin ? '入口绑定（抖音-礼物 / 抖音-主人 / 抖音-弹幕）' : '入口绑定（b站-礼物 / b站-主人 / b站-弹幕）',
            entries: [...new Set([
              ...(overview?.knownEntries ?? []).filter((e) => (isDouyin ? e.startsWith('live:dy-') : e.startsWith('live:') && !e.startsWith('live:dy-'))),
              ...(String(base.roomId || '').trim()
                ? ['p0', 'p1', 'p2'].map((p) => isDouyin ? `live:dy-${String(base.roomId).trim()}:${p}` : `live:${String(base.roomId).trim()}:${p}`)
                : []),
            ])],
            overview, reloadOverview,
          }),
          h(ChannelKnobFields, {
            channel: 'live', snapshot: coreForm?.snapshot, mutate: coreForm?.mutate,
            hint: isDouyin
              ? '抖音-礼物 / 抖音-主人 / 抖音-弹幕 三窗共用这一份直播通道默认（与 B 站直播共用 live 键）；弹幕不可信，出厂关搜索 / 低推理。'
              : 'b站-礼物 / b站-主人 / b站-弹幕 三窗共用这一份直播通道默认；弹幕不可信，出厂关搜索 / 低推理。',
          }),
          isDouyin ? null : h(LiveBridgeCard, { roomId: base.roomId }),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.enabled, disabled: !writable, onChange: (e) => patch({ enabled: e.target.checked }) }),
              isDouyin ? '启用抖音直播弹幕接入（需填直播间号）' : '启用 B 站弹幕接入（需填房间号）'),
            isDouyin
              ? field('直播间号（live.douyin.com/ 后面的数字）', textInput(base.roomId, (v) => patch({ roomId: v }), { placeholder: '如 63938949042', disabled: !writable }))
              : field('房间号（短号或真实号）', textInput(base.roomId, (v) => patch({ roomId: v }), { placeholder: '如 21452505', disabled: !writable })),
            isDouyin
              ? field('网页 Cookie（可选；留空 = 匿名，匿名可能收不到礼物消息）',
                textInput(base.cookie, (v) => patch({ cookie: v }), { password: true, placeholder: '浏览器登录 live.douyin.com 后复制 Cookie', disabled: !writable }))
              : null,
            h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
              isDouyin ? null : numberField('未开播复查间隔（秒）', base.offlinePollSec, (v) => patch({ offlinePollSec: v }), { min: 10, max: 3600 }),
              isDouyin
                ? field('主人抖音用户 ID（UID；留空 = 不启用主人窗）', textInput(base.ownerUid, (v) => patch({ ownerUid: v }), { placeholder: '在自己直播间发条弹幕，从状态卡 [UID:...] 抄', disabled: !writable, spellCheck: false }))
                : numberField('主人 B 站 UID（0 = 未配）', base.ownerUid, (v) => patch({ ownerUid: v }), { min: 0 }),
              numberField('弹幕抽样率（0~1）', base.sampleRate, (v) => patch({ sampleRate: v }), { min: 0, max: 1, step: 0.05 }),
              numberField('同用户冷却（秒）', base.userCooldownSec, (v) => patch({ userCooldownSec: v }), { min: 0, max: 3600 }),
              numberField('弹幕窗口条数（注入）', base.danmakuWindow, (v) => patch({ danmakuWindow: v }), { min: 0, max: 50 }),
              numberField('礼物窗口条数（注入）', base.giftWindow, (v) => patch({ giftWindow: v }), { min: 0, max: 50 }))),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.thanksGift, disabled: !writable, onChange: (e) => patch({ thanksGift: e.target.checked }) }),
              '收到礼物时生成谢礼（互动窗）'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.thanksGuard, disabled: !writable, onChange: (e) => patch({ thanksGuard: e.target.checked }) }),
              isDouyin ? '加入/升级粉丝团时生成感谢（互动窗）' : '开通舰长/提督/总督时生成感谢（互动窗）'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.thanksFollow, disabled: !writable, onChange: (e) => patch({ thanksFollow: e.target.checked }) }),
              '新关注时生成欢迎（互动窗，默认关）'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.speak, disabled: !writable, onChange: (e) => patch({ speak: e.target.checked }) }),
              '朗读直播回复（元数据；桌宠半消费）'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 } },
              h('input', { type: 'checkbox', checked: base.bubbleMerge, disabled: !writable, onChange: (e) => patch({ bubbleMerge: e.target.checked }) }),
              '弹幕气泡合并（合并窗内多条折叠一条多行气泡 + 一次朗读；礼物/主人不受影响）'),
            h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
              numberField('合并窗口（毫秒，0 = 不合并）', base.bubbleMergeWindowMs, (v) => patch({ bubbleMergeWindowMs: v }), { min: 0, max: 10000, step: 100 }),
              field('礼物气泡色（p0）', textInput(base.bubbleAccents.p0, (v) => patch({ bubbleAccents: { ...base.bubbleAccents, p0: v } }), { placeholder: '#e8a33d', disabled: !writable, spellCheck: false })),
              field('主人弹幕气泡色（p1）', textInput(base.bubbleAccents.p1, (v) => patch({ bubbleAccents: { ...base.bubbleAccents, p1: v } }), { placeholder: '#6fb7ff', disabled: !writable, spellCheck: false })),
              field('弹幕回复气泡色（p2）', textInput(base.bubbleAccents.p2, (v) => patch({ bubbleAccents: { ...base.bubbleAccents, p2: v } }), { placeholder: '#8fd07a', disabled: !writable, spellCheck: false }))),
            h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65 } },
              '呈现面配置由桌宠每轮从状态接口现取（改完约 3 秒内生效）；色值格式 #rgb 或 #rrggbb，非法值按出厂色处理。')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            field('附加敏感词（逗号分隔；在内置底表之上叠加，只拦弹幕文本）',
              textInput(base.sensitiveWordsText, (v) => patch({ sensitiveWordsText: v }), { placeholder: '词1, 词2', disabled: !writable })),
            h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65 } },
              '敏感词命中的弹幕直接丢弃不进生成链；内置底表（广告/诱导/违法类）不可关闭，此表为用户追加。')),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, saving ? '保存中…' : '保存'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          snapshot && !snapshot.writable
            ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。')
            : null)
      }

      // D77：BiliBili 行不再挂 plugins.row.config——LiveConfigPage 只在
      // 设置 → 鲸鱼娘 → 直播 · BiliBili 页签挂载（configForms.get('pet-suite-bilibili')）。


      // ── 设置 → 鲸鱼娘（D44）────────────────────────────────────────────
      // 五域（D130）：必备配置 / 聊天配置 / 聊天软件 / 直播 / 桌宠连接。
      // 组件启用/停用仍在 Plugins 页的「包含的组件」开关（DSH 原生语义）。
      // D129：通道旋钮不再集中堆在聊天模型页——pet / qq / live 各自挂到功能区。
      // web 不是绑定入口（红线 1），不再给一个实际上不作用于 agent 的旋钮面。
      const SEARCH_MODES = ['off', 'auto', 'always']
      const SEARCH_LABELS = { off: '关（不用搜索工具）', auto: '自动（模型自己判断）', always: '总是（每轮先搜）' }
      const REASONING_MODES = ['default', 'low', 'medium', 'high']
      const REASONING_LABELS = { default: '默认（不指定）', low: '低', medium: '中', high: '高' }

      function card(title, children) {
        return h('section', {
          style: {
            border: '1px solid var(--border, rgba(127,127,127,.35))',
            borderRadius: 12, padding: 14, display: 'flex', flexDirection: 'column', gap: 10,
          },
        },
        title ? h('h3', { style: { margin: 0, fontSize: 14, fontWeight: 600 } }, title) : null,
        children)
      }

      function field(label, control, style) {
        return h('label', { style: style ? { ...fieldStyle, ...style } : fieldStyle }, h('span', { style: labelStyle }, label), control)
      }

      function textInput(value, onChange, opts = {}) {
        return h('input', {
          style: inputStyle, value: value ?? '', spellCheck: false,
          type: opts.password ? 'password' : 'text',
          autoComplete: opts.password ? 'off' : undefined,
          placeholder: opts.placeholder || '',
          disabled: opts.disabled,
          onChange: (event) => onChange(event.target.value),
        })
      }

      function selectInput(value, options, onChange, disabled, style) {
        return h('select', {
          style: style ? { ...inputStyle, ...style } : inputStyle, value, disabled,
          onChange: (event) => onChange(event.target.value),
        }, options.map((o) => {
          // D113：选项可为 { value, label }——入口/档/卡在界面上一律显示中文名。
          const option = typeof o === 'string' ? { value: o, label: o } : o
          return h('option', { key: option.value, value: option.value, style: optionStyle, title: option.title || option.label || option.value }, option.label ?? option.value)
        }))
      }

      /**
       * D129：联网搜索 / 推理等级按功能区配置（桌宠连接 / QQ / 直播）。
       * 配置真源仍是 core.config.channelDefaults；QQ 官方 Bot 与 OneBot 两种传输共用
       * qq 一个键。老配置里的 qq-official / qq-onebot 只作只读兜底，保存只写 qq。
       */
      function ChannelKnobFields({ channel, snapshot, mutate, hint }) {
        const defaults = snapshot?.value?.channelDefaults || {}
        const raw = channel === 'qq'
          ? (defaults.qq ?? defaults['qq-onebot'] ?? defaults['qq-official'] ?? {})
          : (defaults[channel] || {})
        const effective = { search: raw.search || 'auto', reasoning: raw.reasoning || 'default' }
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        useEffect(() => { setDraft(null) }, [effective.search, effective.reasoning, snapshot?.revision])
        const value = draft ?? effective
        const writable = Boolean(snapshot?.writable) && typeof mutate === 'function'
        const patch = (next) => { setStatus(''); setDraft({ ...value, ...next }) }
        const save = async () => {
          if (!writable) return
          setStatus('保存中…')
          try {
            // 整组回写：只动本通道一个键，其它通道与存量老键原样保留。
            const ok = await mutate([{ op: 'set', path: ['channelDefaults'], value: { ...defaults, [channel]: { search: value.search, reasoning: value.reasoning } } }], snapshot?.revision)
            setStatus(ok ? '已保存（下一轮生效）' : '保存失败：宿主拒绝了这次配置')
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px dashed var(--border, rgba(127,127,127,.35))', paddingTop: 8 } },
          h('strong', { style: { fontSize: 13 } }, '搜索与推理（本通道默认）'),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' } },
            field('联网搜索', selectInput(value.search, SEARCH_MODES.map((v) => ({ value: v, label: SEARCH_LABELS[v] })), (v) => patch({ search: v }), !writable)),
            field('推理等级', selectInput(value.reasoning, REASONING_MODES.map((v) => ({ value: v, label: REASONING_LABELS[v] })), (v) => patch({ reasoning: v }), !writable)),
            h('button', { type: 'button', style: { ...fieldButtonStyle, fontWeight: 600 }, disabled: !writable || !draft, onClick: save }, '保存')),
          h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
            hint || '这里是本通道的默认；某个入口用 /pet 搜索、/pet 推理 改过的粘性覆盖优先于这里。档级模型绑定里显式选的推理等级也优先。'),
          status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null)
      }

      /**
       * D114：入口→档绑定放在各自的功能区（桌宠连接 / 聊天软件 · QQ / 直播 · BiliBili）。
       * 每行一个中文入口名 + 档下拉；「（未绑定）」= 显式解绑（D22 静默丢弃，零自动建档）。
       */
      function EntryBindingSection({ title, entries, overview, reloadOverview, allowCustomGroup, officialGroups = [], recentOpenids = [], groupLinks = [], onLinkGroups, customEntries = [], onPersistEntries }) {
        const [status, setStatus] = useState('')
        const [customGroup, setCustomGroup] = useState('')
        // D163：官方群 openid 下拉选值（空 = 只按群号绑 OneBot；非空 = 绑官方 Bot）。
        const [customOfficial, setCustomOfficial] = useState('')
        // D167：下拉里选「手动输入 openid」时填的值（不写配置，仅本次添加用）。
        const [manualOfficial, setManualOfficial] = useState('')
        // D166：手动入口从已保存配置恢复（不再只是本地 state），添加/删除即时落盘。
        const [extra, setExtra] = useState(customEntries)
        const [hidden, setHidden] = useState([])
        // 保存后 snapshot 更新 → customEntries prop 变化，同步回本地（重开恢复的兜底）。
        const customKey = customEntries.join('|')
        useEffect(() => { setExtra(customEntries) }, [customKey])
        const slots = overview?.slots ?? []
        const labels = overview?.entryLabels ?? {}
        const bindings = overview?.bindings ?? {}
        const all = [...new Set([...(entries || []), ...extra])].filter((entry) => !hidden.includes(entry))
        const labelOf = (entry) => {
          if (labels[entry]) return labels[entry]
          if (entry.startsWith('qq-group:')) return `QQ 群 ${entry.slice('qq-group:'.length)}`
          if (entry.startsWith('qq-official-group:')) return `QQ 群 ${entry.slice('qq-official-group:'.length)}（官方）`
          if (entry.startsWith('live:')) {
            // D130：三窗显示名与会话标题同源（b站-* / 抖音-*），不再带 p0/p1/p2 和房号。
            const parts = entry.slice('live:'.length).split(':')
            const name = { p0: '礼物', p1: '主人', p2: '弹幕' }[parts[1]] || parts[1]
            return `${String(parts[0] || '').startsWith('dy-') ? '抖音' : 'b站'}-${name || ''}`
          }
          return entry
        }
        // D167：下拉数据源 = 最近官方群（群 openid）+ 状态卡「最近 openid」（发送者）+ 手动输入。
        // 之前只喂 officialGroups（群 openid），状态卡显示的 lastOpenids 进不来，用户看着有却选不到。
        const officialOpenidOptions = [
          ...officialGroups.map((g) => ({ value: g.groupId, label: `QQ 群 ${g.groupId}（官方）` })),
          ...recentOpenids.map((r) => ({ value: r.openid, label: `${r.openid}（最近${r.entry || 'openid'}）` })),
          { value: '__manual__', label: '＋ 手动输入 openid' },
        ]
        const seenOfficial = new Set()
        const officialOpenidChoices = officialOpenidOptions.filter((o) => {
          if (!o.value || seenOfficial.has(o.value)) return false
          seenOfficial.add(o.value)
          return true
        })
        const apply = async (body) => {
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(BINDINGS_ADMIN_API, body)
            setStatus(data.ok ? (data.note || '已更新') : `失败：${data.error || '未知错误'}`)
            if (data.ok) reloadOverview?.()
            return data.ok === true
          } catch (error) {
            setStatus(`失败：${error?.message || '网络错误'}`)
            return false
          }
        }
        const addGroup = () => {
          // D165：群号与 openid 双填 = 同一群的两个通道 → 只建一条数字群入口，
          // 官方消息运行时按 groupLinks 归一到它；单选则照旧建对应那条。
          const id = String(customGroup || '').trim().replace(/^qq-group:/, '')
          // D167：下拉选「手动输入」时取文本框的值；否则取下拉选值。
          const rawOfficial = customOfficial === '__manual__' ? manualOfficial : customOfficial
          const official = String(rawOfficial || '').trim().replace(/^qq-official-group:/, '')
          if (!id && !official) return
          let entry
          if (id && official) {
            onLinkGroups?.(official, id)
            entry = `qq-group:${id}`
          } else {
            entry = id ? `qq-group:${id}` : `qq-official-group:${official}`
          }
          const exists = all.includes(entry)
          if (!exists) setExtra([...extra, entry])
          setStatus(exists
            ? '入口已在列表中'
            : `已添加：${labelOf(entry)}（点下方「保存入口」后永久保留；选档绑定后才能收消息）`)
          setCustomGroup('')
          setCustomOfficial('')
          setManualOfficial('')
        }
        // D133：用户加进来的群入口要能删——已绑档的先解绑，再从当前列表移除。
        const removeEntry = async (entry) => {
          if (bindings[entry]?.slotId) {
            const ok = await apply({ op: 'unbind', entry })
            if (!ok) { setStatus(`移除失败：入口「${labelOf(entry)}」解绑失败，未从列表移除`); return }
          }
          setHidden((prev) => (prev.includes(entry) ? prev : [...prev, entry]))
          setExtra((prev) => prev.filter((item) => item !== entry))
          setStatus(`已移除入口「${labelOf(entry)}」${bindings[entry]?.slotId ? '（已解绑）' : ''}（点下方「保存入口」永久生效）`)
        }
        // D166：入口绑定区自带「保存入口」按钮——把当前入口清单一次写进配置，
        // 所见即所得，不必滚到页面底部找那个管整页的「保存」。
        const saveEntries = async () => {
          if (!onPersistEntries) { setStatus('保存失败：当前页面不可写'); return }
          setStatus('保存中…')
          const ok = await onPersistEntries(extra)
          setStatus(ok ? '入口已保存，重开设置页仍在' : '保存失败：宿主拒绝或网络错误，请重试')
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px dashed var(--border, rgba(127,127,127,.35))', paddingTop: 8 } },
          h('span', { style: labelStyle }, title),
          h('span', { style: { fontSize: 11.5, opacity: 0.65 } }, '选档即绑定；未绑的入口按 D22 静默丢弃，不会自动建档。'),
          ...all.map((entry) => {
            const bound = bindings[entry]?.slotId || '（未绑定）'
            const canRemove = allowCustomGroup && (entry.startsWith('qq-group:') || entry.startsWith('qq-official-group:'))
            // D163：去掉「所属档」标签；名字与下拉同行垂直居中对齐（不再用 field 的上下两行结构）。
            return h('div', { key: entry, style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 12, flex: '1 1 130px', minWidth: 120 } }, labelOf(entry)),
              h('div', { style: { flex: '1 1 160px', minWidth: 140, display: 'flex', alignItems: 'center' } },
                selectInput(bound, ['（未绑定）', ...slots.map((s) => ({ value: s.id, label: s.name }))], (v) => {
                  if (v === bound) return
                  void apply(v === '（未绑定）' ? { op: 'unbind', entry } : { op: 'rebind', entry, slotName: v })
                })),
              canRemove
                ? h('button', { type: 'button', style: fieldButtonStyle, title: '从入口列表移除（已绑档会先解绑）', onClick: () => void removeEntry(entry) }, '删除')
                : null)
          }),
          allowCustomGroup
            ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('div', { style: { flex: '1 1 150px', minWidth: 130, display: 'flex', flexDirection: 'column', gap: 4 } },
                h('span', { style: labelStyle }, '新群号（OneBot）'),
                textInput(customGroup, setCustomGroup, { placeholder: '如 123456，留空则不绑 OneBot' })),
              // D167：官方群 openid 下拉——状态卡「最近 openid」+ 最近官方群都列进去，
              // 末尾多一项「手动输入 openid」可自己粘；选中后出输入框。都不自动建入口。
              h('div', { style: { flex: '1 1 200px', minWidth: 170, display: 'flex', flexDirection: 'column', gap: 4 } },
                h('span', { style: labelStyle }, '官方群 openid'),
                selectInput(customOfficial, [
                  { value: '', label: '（不选，仅按群号绑 OneBot）' },
                  ...officialOpenidChoices,
                ], setCustomOfficial),
                customOfficial === '__manual__'
                  ? textInput(manualOfficial, setManualOfficial, { placeholder: '粘贴官方群 openid' })
                  : null),
              h('button', { type: 'button', style: fieldButtonStyle, onClick: addGroup }, '＋ 添加群入口'),
              // D166：入口区自带的保存键——所见即所得，把上面的入口清单一次落盘。
              onPersistEntries
                ? h('button', {
                  type: 'button', style: { ...fieldButtonStyle, fontWeight: 600 },
                  title: '把入口清单写入配置，重开设置页仍在', onClick: () => void saveEntries(),
                }, '保存入口')
                : null)
            : null,
          status ? h('span', { style: { fontSize: 11.5, opacity: 0.8 } }, status) : null)
      }

      // 红线 7：这一段出任何异常都要在页面上显式可见 —— 否则宿主插槽边界
      // 会把它吞成一块空白（2026-11-26 实测：TDZ ReferenceError 就表现为空白）。
      function guarded(label, render) {
        try {
          return render()
        } catch (error) {
          return h('pre', { style: { margin: 0, padding: 10, fontSize: 11, whiteSpace: 'pre-wrap', color: 'var(--destructive, #d9534f)' } },
            `${label}渲染失败：${String(error?.stack || error)}`)
        }
      }

      function CoreFields(props) {
        return guarded('必备配置', () => CoreFieldsInner(props))
      }

      /** 必备配置 = 部署面（workspace / preset / 工具白名单 / 管理口令），不含模型。 */
      function CoreFieldsInner({ snapshot, mutate }) {
        const value = snapshot?.value || {}
        const writable = Boolean(snapshot?.writable)
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const base = draft ?? {
          workspacePath: value.workspacePath || '',
          agentPreset: value.agentPreset || '',
          toolWhitelist: Array.isArray(value.toolWhitelist) ? value.toolWhitelist.join(', ') : '',
          conversationWindow: Number.isFinite(value.conversationWindow) ? value.conversationWindow : 100,
          minContextWindow: Number.isFinite(value.minContextWindow) ? value.minContextWindow : 0,
          localToken: value.localToken || '',
        }
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const save = async () => {
          if (!writable) return
          setStatus('保存中…')
          try {
            const ops = [
              { op: 'set', path: ['workspacePath'], value: String(base.workspacePath || '').trim() },
              { op: 'set', path: ['agentPreset'], value: String(base.agentPreset || '').trim() },
              { op: 'set', path: ['toolWhitelist'], value: String(base.toolWhitelist || '').split(',').map((s) => s.trim()).filter(Boolean) },
              { op: 'set', path: ['conversationWindow'], value: Math.max(0, Math.min(500, Math.floor(Number(base.conversationWindow) || 0))) },
              { op: 'set', path: ['minContextWindow'], value: Math.max(0, Math.min(2000000, Math.floor(Number(base.minContextWindow) || 0))) },
              { op: 'set', path: ['localToken'], value: String(base.localToken || '').trim() },
            ]
            const ok = await mutate(ops, snapshot?.revision)
            if (ok) { setDraft(null); setStatus('已保存（下一轮生效）') }
            else setStatus('保存失败：宿主拒绝了这次配置')
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { flex: 1, minWidth: 260 } }, field('workspace 路径（会话归属 + 沙箱边界）',
              textInput(base.workspacePath, (v) => patch({ workspacePath: v }), { placeholder: '如 C:/Users/you/Documents/whale-workspace', disabled: !writable }))),
            h('div', { style: { flex: 1, minWidth: 180 } }, field('agent preset（空 = 部署默认）',
              textInput(base.agentPreset, (v) => patch({ agentPreset: v }), { placeholder: 'pet-chat', disabled: !writable })))),
          field('工具白名单（逗号分隔；出厂 memory, attachment, todo）',
            textInput(base.toolWhitelist, (v) => patch({ toolWhitelist: v }), { placeholder: 'memory, attachment, todo', disabled: !writable })),
          field('档内对话注入条数（最近 N 条；0 = 不注入，日志仍落盘可查）',
            textInput(String(base.conversationWindow), (v) => patch({ conversationWindow: v }), { placeholder: '100', disabled: !writable })),
          field('模型上下文最小限制（token；0 = 不限制，如 400000）',
            textInput(String(base.minContextWindow), (v) => patch({ minContextWindow: v }), { placeholder: '0', disabled: !writable })),
          h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7 } },
            '判断当前模型是否能用：窗口 ≥ 该值直接可用；低于该值但当前会话上下文还没到「窗口×80%」压缩阈值也可用（新对话一律放行）。' +
            '只有当前上下文已达压缩阈值才按聊天链顺序跳到下一个模型。容量以 DSH 配置的 contextWindow 为准，' +
            '当前上下文按本档对话日志粗估；元数据缺失/查询失败的模型无法判定，按原选择调用并留痕。'),
          field('管理级 token（空 = 同机开放；组网/公网必配）',
            textInput(base.localToken, (v) => patch({ localToken: v }), { password: true, placeholder: '与桌宠/QQ 客户端连接口令一致', disabled: !writable })),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, '保存必备配置'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          !writable ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。') : null)
      }

      /** 记忆蒸馏（M1.5 §10.1）：自动触发默认关（每次蒸馏是一次模型调用）；
       *  手动 /pet 记忆 提炼 不受开关门控。喂料只认 owner 入口（桌宠 + QQ 私聊）。 */
      function DistillFields(props) {
        return guarded('记忆蒸馏', () => DistillFieldsInner(props))
      }

      function DistillFieldsInner({ snapshot, mutate }) {
        const value = snapshot?.value || {}
        const writable = Boolean(snapshot?.writable)
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [catalog, setCatalog] = useState({ status: 'loading' })
        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/models')
            .then(async (res) => {
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) setCatalog({ status: 'error', message: body?.error?.message || `HTTP ${res.status}` })
              else setCatalog({ status: 'ready', providers: Array.isArray(body?.providers) ? body.providers : [] })
            })
            .catch((error) => { if (alive) setCatalog({ status: 'error', message: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [])
        const distillValue = value.distill && typeof value.distill === 'object' ? value.distill : {}
        const modelValue = distillValue.model && typeof distillValue.model === 'object' ? distillValue.model : {}
        const base = draft ?? {
          enabled: distillValue.enabled === true,
          dailyAt: String(distillValue.dailyAt || '04:00'),
          everyMessages: String(distillValue.everyMessages ?? 40),
          model: { provider: String(modelValue.provider || ''), model: String(modelValue.model || '') },
        }
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const providers = catalog.providers || []
        const providerOf = (id) => providers.find((item) => item.id === id)
        const known = new Set(providers.map((provider) => provider.id))
        const dm = base.model || { provider: '', model: '' }
        const dmProviderInfo = providerOf(dm.provider)
        const dmModels = dmProviderInfo?.models || []
        const dmModelKnown = dmModels.some((model) => model.id === dm.model)
        const dmUnknown = Boolean(dm.provider) && providers.length > 0 && !dmProviderInfo
        const save = async () => {
          if (!writable) return
          if (dmUnknown) { setStatus('保存失败：蒸馏供应商不在 DSH 目录里'); return }
          setStatus('保存中…')
          try {
            // 目录可用时剔除不在目录里的供应商/模型（与聊天模型同口径，界面已显式标出）
            const prov = String(dm.provider || '').trim()
            const mid = String(dm.model || '').trim()
            const cleanModel = prov && mid && (providers.length === 0 || known.has(prov)) ? { provider: prov, model: mid } : { provider: '', model: '' }
            const ops = [
              {
                op: 'set',
                path: ['distill'],
                value: {
                  enabled: base.enabled === true,
                  dailyAt: /^\d{1,2}:\d{2}$/.test(String(base.dailyAt || '').trim()) ? String(base.dailyAt).trim() : '04:00',
                  everyMessages: Math.max(5, Math.min(500, Math.floor(Number(base.everyMessages) || 40))),
                  model: cleanModel,
                },
              },
            ]
            const ok = await mutate(ops, snapshot?.revision)
            if (ok) { setDraft(null); setStatus('已保存（下一轮生效）') }
            else setStatus('保存失败：宿主拒绝了这次配置')
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } },
            '蒸馏 = LLM 把勾选了「启用蒸馏」的档的新对话提炼成 L2 日摘要（≤300 字）与 L3 长期事实，写入记忆后每轮自动注入【记忆】段。别人的话（群成员 / 观众 / 私聊对方）只记成带身份 ID 的「关于别人」记录，绝不记成主人的事（红线 3）；哪些档参与蒸馏在「档与入口」里逐档勾选。'),
          h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
            h('label', { style: { ...fieldStyle, flexDirection: 'row', alignItems: 'center', gap: 8 } },
              h('input', { type: 'checkbox', checked: base.enabled, disabled: !writable, onChange: (e) => patch({ enabled: e.target.checked }) }),
              h('span', { style: { ...labelStyle, margin: 0 } }, '自动蒸馏（每日定时 / 攒够条数，只作用于已启用蒸馏的档）')),
            field('每日触发时刻（HH:MM）', textInput(base.dailyAt, (v) => patch({ dailyAt: v }), { placeholder: '04:00', disabled: !writable })),
            field('攒够条数（提前触发）', textInput(base.everyMessages, (v) => patch({ everyMessages: v }), { placeholder: '40', disabled: !writable }))),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, borderTop: '1px solid var(--border, rgba(127,127,127,.2))', paddingTop: 10 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('strong', { style: { fontSize: 13 } }, '蒸馏模型（D101）'),
              h('span', { style: { flex: 1 } }),
              h('button', {
                type: 'button', style: buttonStyle,
                disabled: !writable || (!dm.provider && !dm.model),
                onClick: () => patch({ model: { provider: '', model: '' } }),
                title: '清空后蒸馏跟随聊天链首',
              }, '清空（跟随聊天链）')),
            h('label', { style: fieldStyle },
              h('span', { style: labelStyle }, '供应商'),
              providers.length > 0
                ? h('select', {
                  style: inputStyle, value: dm.provider, disabled: !writable,
                  onChange: (event) => { patch({ model: { provider: event.target.value, model: '' } }) },
                }, [
                  h('option', { key: '__empty', value: '', style: optionStyle }, '（跟随聊天链）'),
                  ...(dmProviderInfo || !dm.provider ? [] : [h('option', { key: '__current', value: dm.provider, style: optionStyle }, `${dm.provider}（不在 DSH 目录里）`)]),
                  ...providers.map((provider) => h('option', { key: provider.id, value: provider.id, style: optionStyle },
                    provider.name && provider.name !== provider.id ? `${provider.name}（${provider.id}）` : provider.id)),
                ])
                : textInput(dm.provider, (v) => patch({ model: { ...dm, provider: v } }), { placeholder: 'provider（目录不可用可手填）', disabled: !writable })),
            h('label', { style: fieldStyle },
              h('span', { style: labelStyle }, '模型'),
              dmModels.length > 0
                ? h('select', {
                  style: inputStyle, value: dm.model, disabled: !writable,
                  onChange: (event) => { patch({ model: { ...dm, model: event.target.value } }) },
                }, [
                  h('option', { key: '__empty', value: '', style: optionStyle }, '（跟随聊天链）'),
                  ...(dmModelKnown || !dm.model ? [] : [h('option', { key: '__current', value: dm.model, style: optionStyle }, `${dm.model}（不在目录里）`)]),
                  ...dmModels.map((model) => h('option', { key: model.id, value: model.id, style: optionStyle },
                    model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id)),
                ])
                : textInput(dm.model, (v) => patch({ model: { ...dm, model: v } }), { placeholder: '模型 id', disabled: !writable })),
            dmUnknown
              ? h('span', { style: { fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `供应商「${dm.provider}」不在 DSH 目录里，保存时会被清空。`)
              : h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
                dm.provider && dm.model
                  ? '蒸馏固定用这个模型（地址/密钥在 DSH 设置→模型）；给蒸馏单独配一个便宜/大上下文的模型可省钱。'
                  : '当前跟随聊天链首。蒸馏每次喂入一天对话（≤200 行），常规上下文的模型已足够；单配模型的价值主要是省钱/换快模型。')),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } },
            '自动触发只处理今天之前的对话（「次日凌晨补昨日」口径）；手动 /pet 记忆 提炼 会连今天的一起提炼，且只对已启用蒸馏的档生效。蒸馏失败会显式留痕（/pet 记忆 状态 可见），不会静默。对话上下文与自动压缩遵循 DSH 模型设置里的 contextWindow，具体容量以 DSH 当前配置为准。'),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, '保存蒸馏设置'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          !writable ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。') : null)
      }

      // ── 主动唤醒（R26，推翻 D7）─────────────────────────────────────────────
      // 上半：什么时候主动（core config 的 proactive 块，一次写整块——与记忆蒸馏同款）；
      // 下半：哪些对话主动（逐对话勾选，存 store，走 /pet/v1/admin/proactive）。
      // 纪律：勾选 / 立即唤醒的事件处理器只拿对话的 key（数据），不从渲染出来的节点取值（§9 #53）。
      const PROACTIVE_ADMIN_API = '/pet/v1/admin/proactive'
      const PROACTIVE_STATUS_LABEL = { sent: '已发送', queued: '等桌宠来取', error: '失败', empty: '没有产出文本', stale: '桌宠没来取，已作废' }
      const PROACTIVE_DELIVERY_LABEL = { pet: '桌宠气泡 + 朗读', qq: 'QQ 消息（按 QQ 输出模式）' }
      /** 进页签后取总览的最大尝试次数（含第一次）；都没取到就停下并给重试按钮。 */
      const PROACTIVE_OVERVIEW_ATTEMPTS = 6

      function proactiveClock(value, fallback) {
        const text = String(value ?? '').trim()
        return /^\d{1,2}:\d{2}$/.test(text) ? text : fallback
      }

      function proactiveInt(value, min, max, fallback) {
        const n = Math.floor(Number(value))
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
      }

      function proactiveTime(ms) {
        if (!ms) return ''
        const d = new Date(ms)
        const pad = (n) => String(n).padStart(2, '0')
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
      }

      function ProactiveFields(props) {
        return guarded('主动唤醒', () => ProactiveFieldsInner(props))
      }

      function ProactiveFieldsInner({ snapshot, mutate, overview, reloadOverview }) {
        const value = snapshot?.value || {}
        const writable = Boolean(snapshot?.writable)
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [rowStatus, setRowStatus] = useState('')
        const [running, setRunning] = useState('')
        // 勾选的乐观态（点下去立刻看到，总览刷新回来对上以后清掉）
        const [pending, setPending] = useState({})
        const raw = value.proactive && typeof value.proactive === 'object' ? value.proactive : {}
        const base = draft ?? {
          enabled: raw.enabled === true,
          minIntervalMin: String(raw.minIntervalMin ?? 60),
          maxIntervalMin: String(raw.maxIntervalMin ?? 360),
          quietStart: String(raw.quietStart ?? '23:00'),
          quietEnd: String(raw.quietEnd ?? '08:00'),
          maxUnanswered: String(raw.maxUnanswered ?? 3),
          dailyLimit: String(raw.dailyLimit ?? 5),
          prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
        }
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const rows = Array.isArray(overview?.proactive?.conversations) ? overview.proactive.conversations : []
        const defaultPrompt = typeof overview?.proactive?.defaultPrompt === 'string' ? overview.proactive.defaultPrompt : ''
        // 总览没取到 ≠ 没有对话（R26 追加）：外层只在配置 revision 变化时重取总览，宿主刚重启时
        // 页面可能先于插件路由就绪打开，首次落空后这里就会一直显示「还没有任何对话」。所以进页签
        // 先确认一次：没拿到就退避重试，到头给出原因和重试按钮，不把「没加载到」说成「没有」。
        // 这里只有重试节流用的计数，不存任何业务数据（§9 #53）。
        const overviewReady = Boolean(overview?.proactive)
        const [attempts, setAttempts] = useState(0)
        const [gaveUp, setGaveUp] = useState(false)
        useEffect(() => {
          if (overviewReady || gaveUp) return
          if (attempts >= PROACTIVE_OVERVIEW_ATTEMPTS) { setGaveUp(true); return }
          const waitMs = attempts === 0 ? 0 : Math.min(1500 * attempts, 6000)
          const timer = setTimeout(() => { setAttempts((n) => n + 1); reloadOverview?.() }, waitMs)
          return () => clearTimeout(timer)
        }, [overviewReady, attempts, gaveUp])
        const retryOverview = () => { setGaveUp(false); setAttempts(0) }
        useEffect(() => {
          setPending((prev) => {
            const kept = Object.entries(prev).filter(([key, want]) => {
              const current = rows.find((row) => row.key === key)
              return current ? current.enabled !== want : false
            })
            return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept)
          })
        }, [overview])
        const groups = []
        for (const slot of Array.isArray(overview?.slots) ? overview.slots : []) {
          const items = rows.filter((row) => row.slotId === slot.id)
          if (items.length) groups.push({ slotName: slot.name, items })
        }
        const grouped = new Set(groups.flatMap((group) => group.items.map((row) => row.key)))
        const orphans = rows.filter((row) => !grouped.has(row.key))
        if (orphans.length) groups.push({ slotName: '其它档', items: orphans })

        const save = async () => {
          if (!writable) return
          setStatus('保存中…')
          try {
            const ops = [{
              op: 'set',
              path: ['proactive'],
              value: {
                enabled: base.enabled === true,
                minIntervalMin: proactiveInt(base.minIntervalMin, 10, 1440, 60),
                maxIntervalMin: proactiveInt(base.maxIntervalMin, 10, 1440, 360),
                quietStart: proactiveClock(base.quietStart, '23:00'),
                quietEnd: proactiveClock(base.quietEnd, '08:00'),
                maxUnanswered: proactiveInt(base.maxUnanswered, 1, 50, 3),
                dailyLimit: proactiveInt(base.dailyLimit, 1, 50, 5),
                prompt: String(base.prompt ?? '').trim(),
              },
            }]
            const ok = await mutate(ops, snapshot?.revision)
            if (ok) { setDraft(null); setStatus('已保存（下一跳生效）') }
            else setStatus('保存失败：宿主拒绝了这次配置')
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }

        const toggle = (key, next) => {
          setRowStatus('')
          setPending((prev) => ({ ...prev, [key]: next }))
          void postAdmin(PROACTIVE_ADMIN_API, { op: 'set-target', key, enabled: next })
            .then(({ status: http, data }) => {
              if (!data?.ok) setRowStatus(`勾选没保存上：${data?.error || `HTTP ${http}`}`)
              reloadOverview?.()
            })
            .catch((error) => { setRowStatus(`勾选没保存上：${error?.message || '网络错误'}`); reloadOverview?.() })
        }

        const runNow = (key) => {
          setRowStatus('')
          setRunning(key)
          void postAdmin(PROACTIVE_ADMIN_API, { op: 'run', key })
            .then(({ status: http, data }) => {
              // 桌宠对话走待取件：服务端会说明几秒内冒泡 / 最迟一分钟（没有桌宠对话开着时桌宠慢轮询）
              if (data?.ok) setRowStatus(data.note || `已发出：${data.value?.text || '去看那条对话'}`)
              else setRowStatus(`没发出：${data?.error || `HTTP ${http}`}`)
            })
            .catch((error) => setRowStatus(`没发出：${error?.message || '网络错误'}`))
            .finally(() => { setRunning(''); reloadOverview?.() })
        }

        const hintStyle = { margin: 0, fontSize: 12, opacity: 0.75 }
        const textareaStyle = { ...inputStyle, minHeight: 120, resize: 'vertical', lineHeight: 1.5 }
        const rowBase = { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0', borderTop: '1px solid var(--border, rgba(127,127,127,.2))' }
        const badgeStyle = { fontSize: 11.5, padding: '1px 8px', borderRadius: 999, border: '1px solid var(--border, rgba(127,127,127,.45))', whiteSpace: 'nowrap' }
        const deliveryOf = (row) => PROACTIVE_DELIVERY_LABEL[row.delivery] || `不能主动：${row.deliveryReason || '这个入口不支持'}`
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: hintStyle },
            '主动唤醒 = 你勾选的对话里，距上次有人说话满一个间隔后，她在这条对话自己的档、人设和记忆里主动说一句。桌宠对话冒气泡，桌宠开着「念出回复」就朗读；QQ 对话按 QQ 行的输出模式发（文本 / 语音；官方 Bot 走主动消息，有独立配额）。从没聊过的对话不主动；连续没人回到达上限就停。每次主动是一次模型调用。'),
          card('什么时候主动', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
              h('label', { style: { ...fieldStyle, flexDirection: 'row', alignItems: 'center', gap: 8 } },
                h('input', { type: 'checkbox', checked: base.enabled, disabled: !writable, onChange: (e) => patch({ enabled: e.target.checked }) }),
                h('span', { style: { ...labelStyle, margin: 0 } }, '启用主动唤醒（总开关；下面勾了的对话才会自动发）')),
              field('最短间隔（分钟）', textInput(base.minIntervalMin, (v) => patch({ minIntervalMin: v }), { placeholder: '60', disabled: !writable })),
              field('最长间隔（分钟）', textInput(base.maxIntervalMin, (v) => patch({ maxIntervalMin: v }), { placeholder: '360', disabled: !writable })),
              field('免打扰开始（HH:MM）', textInput(base.quietStart, (v) => patch({ quietStart: v }), { placeholder: '23:00', disabled: !writable })),
              field('免打扰结束（HH:MM）', textInput(base.quietEnd, (v) => patch({ quietEnd: v }), { placeholder: '08:00', disabled: !writable }))),
            h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
              field('连续没人回的上限', textInput(base.maxUnanswered, (v) => patch({ maxUnanswered: v }), { placeholder: '3', disabled: !writable })),
              field('每个对话每天上限', textInput(base.dailyLimit, (v) => patch({ dailyLimit: v }), { placeholder: '5', disabled: !writable }))),
            h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
              '间隔从「上次有人说话」或「上次主动」里较晚的那个算起，在区间内随机取一个时刻；免打扰可跨夜（如 23:00–08:00）。这些是全插件范围的设置，不随档。'),
            base.enabled ? null : h('span', { style: { fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '总开关现在是关的：下面勾了也不会自动发（「立即唤醒」不受影响）。'))),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '唤醒指令'),
            h('textarea', { style: textareaStyle, value: base.prompt, spellCheck: false, disabled: !writable, onChange: (e) => patch({ prompt: e.target.value }) }),
            h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
              '到点时作为一回合消息送进那条对话，她只输出要说的话。占位符：{{current_time}} 当前时刻 · {{idle}} 多久没人说话 · {{unanswered}} 连续没人回的次数 · {{entry}} 对话名 · {{slot}} 档名。留空 = 用内置的默认指令。'),
            defaultPrompt
              ? h('button', { type: 'button', style: fieldButtonStyle, disabled: !writable, onClick: () => patch({ prompt: defaultPrompt }) }, '填入默认指令')
              : null),
          card('哪些对话主动', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('p', { style: hintStyle },
              '一个档里有多条对话，逐条勾选。直播三窗（插件发不了弹幕）和非主人的私聊（对方没同意过）不在可勾范围，只列出来说明原因。'),
            !overviewReady
              ? h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
                h('span', { role: 'status', style: hintStyle }, gaveUp
                  ? (overview
                    ? '宿主里的插件没有主动唤醒服务：多半是 DSH Web 还没重启到新版，重启后再试。'
                    : '档与入口总览没取到：宿主可能刚重启，或「鲸鱼娘」的 core 行没装载。')
                  : '正在加载档与入口总览…'),
                gaveUp
                  ? h('button', { type: 'button', style: fieldButtonStyle, onClick: retryOverview }, '重试')
                  : null)
              : groups.length === 0
              ? h('p', { style: hintStyle }, '还没有任何对话：桌宠 / QQ 入口绑好档并说过第一句话之后，会出现在这里。')
              : groups.map((group) => h('div', { key: group.slotName, style: { display: 'flex', flexDirection: 'column' } },
                h('div', { style: { ...rowBase, borderTop: 'none', fontWeight: 600, fontSize: 12.5 } }, `档「${group.slotName}」`),
                group.items.map((row) => {
                  const enabled = row.key in pending ? pending[row.key] : row.enabled
                  const last = row.lastRunAt
                    ? `${proactiveTime(row.lastRunAt)} ${PROACTIVE_STATUS_LABEL[row.lastStatus] || row.lastStatus}`
                    : '还没主动过'
                  return h('div', { key: row.key, style: rowBase },
                    row.selectable
                      ? h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 } },
                        h('input', { type: 'checkbox', checked: enabled, onChange: () => toggle(row.key, !enabled) }),
                        h('span', { style: { fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.entryLabel),
                        h('span', { style: badgeStyle }, deliveryOf(row)))
                      : h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, opacity: 0.7 } },
                        h('span', { style: { fontSize: 13 } }, row.entryLabel),
                        h('span', { style: badgeStyle }, deliveryOf(row))),
                    h('span', { style: { flex: 2, minWidth: 0, fontSize: 11.5, opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      title: row.lastError || '' },
                      `${last}${row.enabled && row.nextAt ? ` · 下次最早 ${proactiveTime(row.nextAt)}` : ''} · 没人回 ${row.unanswered} · 今天 ${row.usedToday}${row.pending ? ' · 有一条等桌宠来取' : ''}${row.lastError ? ` · ${row.lastError}` : ''}`),
                    h('button', {
                      type: 'button', style: fieldButtonStyle,
                      disabled: !row.selectable || running !== '',
                      onClick: () => runNow(row.key),
                    }, running === row.key ? '生成中…' : '立即唤醒'))
                }))),
            rowStatus ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.85 } }, rowStatus) : null)),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, '保存主动唤醒设置'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          !writable ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，全局设置只读（逐对话勾选不受影响）。') : null)
      }

      function ChatModelFields(props) {
        return guarded('聊天模型', () => ChatModelFieldsInner(props))
      }

      /** 聊天模型（D49）= 供应商链（只选 DSH 已配置的供应商/模型）+ 各通道默认。
       *
       * 地址 / 协议（/v1/chat/completions、/v1/Responses、/v1/messages）/ 密钥
       * 都在 DSH「设置 → 模型」里配——插件只从宿主 llm 服务拉目录（D49），
       * 不重复一套连接配置，也不会拼错 provider id。 */
      function ChatModelFieldsInner({ snapshot, mutate }) {
        const value = snapshot?.value || {}
        const writable = Boolean(snapshot?.writable)
        const [draft, setDraft] = useState(null)
        const [status, setStatus] = useState('')
        const [catalog, setCatalog] = useState({ status: 'loading' })
        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/models')
            .then(async (res) => {
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) setCatalog({ status: 'error', message: body?.error?.message || `HTTP ${res.status}` })
              else {
                setCatalog({
                  status: 'ready',
                  providers: Array.isArray(body?.providers) ? body.providers : [],
                  reason: body?.reason,
                })
              }
            })
            .catch((error) => { if (alive) setCatalog({ status: 'error', message: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [])
        const base = draft ?? {
          chatChain: Array.isArray(value.chatChain) ? value.chatChain.map((c) => ({ ...c, name: String(c?.name ?? '') })) : [],
          // D83：视觉模型（截图提问 / 看看屏幕 / 主动识屏）；空 = 跟随聊天链
          visionModel: value.visionModel && typeof value.visionModel === 'object'
            ? { provider: String(value.visionModel.provider || ''), model: String(value.visionModel.model || ''), name: String(value.visionModel.name || '') }
            : { provider: '', model: '', name: '' },
        }
        const patch = (next) => { setStatus(''); setDraft({ ...base, ...next }) }
        const save = async () => {
          if (!writable) return
          setStatus('保存中…')
          try {
            // 2026-11-26 用户口径：不在 DSH 目录里的供应商保存时移除（界面上已
            // 显式列出名字，不是静默删）。目录没读到时不删——不能因为一次读取
            // 失败就把用户配置清掉。
            const known = new Set(providers.map((provider) => provider.id))
            const clean = base.chatChain
              .map((item) => ({ provider: String(item.provider || '').trim(), model: String(item.model || '').trim(), name: String(item.name || '').trim() }))
              .filter((item) => item.provider && item.model)
              .filter((item) => providers.length === 0 || known.has(item.provider))
            // D83：视觉模型——provider/model 任一为空 = 清空（跟随聊天链）；
            // 目录可用时同样剔除不在目录里的供应商（与 chatChain 同口径）。
            const visionRaw = base.visionModel || {}
            const visionProvider = String(visionRaw.provider || '').trim()
            const visionModelId = String(visionRaw.model || '').trim()
            const visionClean = visionProvider && visionModelId
              && (providers.length === 0 || known.has(visionProvider))
              ? { provider: visionProvider, model: visionModelId, name: String(visionRaw.name || '').trim() }
              : { provider: '', model: '' }
            const ops = [
              { op: 'set', path: ['chatChain'], value: clean },
              { op: 'set', path: ['visionModel'], value: visionClean },
            ]
            const ok = await mutate(ops, snapshot?.revision)
            if (ok) { setDraft(null); setStatus('已保存（下一轮生效）') }
            else setStatus('保存失败：宿主拒绝了这次配置')
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }
        const providers = catalog.providers || []
        const providerOf = (id) => providers.find((item) => item.id === id)
        const unknownProviders = providers.length === 0
          ? []
          : [...new Set(base.chatChain
            .map((item) => String(item.provider || '').trim())
            .filter((id) => id && !providers.some((provider) => provider.id === id)))]
        const source = base.chatChain
        // D83：视觉模型（截图提问 / 看看屏幕 / 主动识屏）——同一份 DSH 模型目录
        const vision = base.visionModel || { provider: '', model: '' }
        const visionProviderInfo = providerOf(vision.provider)
        const visionModels = (visionProviderInfo?.models || [])
        const visionModelKnown = visionModels.some((model) => model.id === vision.model)
        const visionUnknown = Boolean(vision.provider) && providers.length > 0 && !visionProviderInfo
        const chain = source.map((item, index) => {
          const entry = providerOf(item.provider)
          const models = entry?.models || []
          const modelKnown = models.some((model) => model.id === item.model)
          const providerKnown = Boolean(entry)
          const note = catalog.status === 'error'
            ? `模型目录读取失败：${catalog.message}（下面按手填处理）`
            : entry?.error
              ? `该供应商的模型列表读取失败：${entry.error}（模型可手填）`
              : ''
          return h('div', {
            key: index,
            style: {
              border: '1px solid var(--border, rgba(127,127,127,.35))',
              borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10,
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            h('strong', { style: { fontSize: 13 } }, `${item.name || `供应商 ${index + 1}`}${index === 0 ? '（链首）' : ''}`),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', style: buttonStyle, disabled: !writable || index === 0, onClick: () => {
              // 注意：必须从 source（数据）派生，chain 是本轮渲染出来的 VNode 数组
              const next = source.slice(); const [x] = next.splice(index, 1); next.splice(index - 1, 0, x); patch({ chatChain: next })
            }, title: '上移' }, '↑'),
            h('button', { type: 'button', style: buttonStyle, disabled: !writable || index === source.length - 1, onClick: () => {
              const next = source.slice(); const [x] = next.splice(index, 1); next.splice(index + 1, 0, x); patch({ chatChain: next })
            }, title: '下移' }, '↓'),
            h('button', { type: 'button', style: buttonStyle, disabled: !writable, onClick: () => {
              patch({ chatChain: source.filter((_, i) => i !== index) })
            }, title: '删除这个供应商' }, '删除')),
          field('供应商名（档卡模型下拉显示）', textInput(item.name || '', (v) => {
            const next = source.slice(); next[index] = { ...item, name: v }; patch({ chatChain: next })
          }, { placeholder: `如 模型${index + 1}`, disabled: !writable })),
          // 供应商：目录可用 = 下拉（当前值不在目录里也保留，不丢存量配置）；
          // 目录不可用 = 手填，绝不把用户堵死。
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '供应商'),
            providers.length > 0
              ? h('select', {
                style: inputStyle, value: item.provider, disabled: !writable,
                onChange: (event) => {
                  const next = source.slice()
                  next[index] = { ...item, provider: event.target.value, model: '' }
                  patch({ chatChain: next })
                },
              }, [
                ...(providerKnown ? [] : [h('option', { key: '__current', value: item.provider, style: optionStyle },
                  item.provider ? `${item.provider}（不在 DSH 目录里）` : '（请选择供应商）')]),
                ...providers.map((provider) => h('option', { key: provider.id, value: provider.id, style: optionStyle },
                  provider.name && provider.name !== provider.id ? `${provider.name}（${provider.id}）` : provider.id)),
              ])
              : textInput(item.provider, (v) => {
                const next = source.slice(); next[index] = { ...item, provider: v }; patch({ chatChain: next })
              }, { placeholder: 'provider（如 apiling）', disabled: !writable })),
          // 模型：该供应商的目录里有就下拉；没有/读取失败就手填。
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '模型'),
            models.length > 0
              ? h('select', {
                style: inputStyle, value: item.model, disabled: !writable,
                onChange: (event) => {
                  const next = source.slice(); next[index] = { ...item, model: event.target.value }; patch({ chatChain: next })
                },
              }, [
                ...(modelKnown ? [] : [h('option', { key: '__current', value: item.model, style: optionStyle },
                  item.model ? `${item.model}（不在目录里）` : '（请选择模型）')]),
                ...models.map((model) => h('option', { key: model.id, value: model.id, style: optionStyle },
                  model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id)),
              ])
              : textInput(item.model, (v) => {
                const next = source.slice(); next[index] = { ...item, model: v }; patch({ chatChain: next })
              }, { placeholder: 'model（如 glm-5.3-flash）', disabled: !writable })),
          note ? h('span', { style: { fontSize: 11.5, opacity: 0.7 } }, note) : null)
        })

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7, lineHeight: 1.7 } },
            '链首 = 档未绑定模型时的回退，其余按顺序兜底。供应商与模型从 DSH 已配置的模型里选；'
            + 'API 地址、协议（/v1/chat/completions、/v1/Responses、/v1/messages）和密钥在 '
            + 'DSH「设置 → 模型 → 添加自定义供应商」里配。联网搜索 / 推理等级这些行为旋钮已按通道分散到「桌宠连接 / 聊天软件 → QQ / 直播 → BiliBili」各自的功能区；'
            + 'Web 是会话总览，不是绑定入口，没有这里可配的旋钮。'),
          catalog.status === 'loading'
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, '模型目录读取中…')
            : null,
          catalog.status === 'ready' && catalog.reason
            ? h('span', { style: { fontSize: 12, color: 'var(--destructive, #d9534f)' } }, catalog.reason)
            : null,
          catalog.status === 'ready' && providers.length === 0 && !catalog.reason
            ? h('span', { style: { fontSize: 12, opacity: 0.7 } }, 'DSH 还没有配置任何模型供应商（去「设置 → 模型」添加）。')
            : null,
          unknownProviders.length > 0
            ? h('span', { style: { fontSize: 12, color: 'var(--destructive, #d9534f)' } },
              `以下供应商不在 DSH 目录里，保存时会被移除：${unknownProviders.join('、')}`)
            : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            chain.length === 0 ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, '未配置（回退到 DSH 的默认模型）') : chain,
            h('button', {
              type: 'button', style: buttonStyle, disabled: !writable,
              onClick: () => {
                const first = providers.find((provider) => (provider.models || []).length > 0) || providers[0]
                patch({
                  // 从 source（数据）追加——chain 是本轮渲染的 VNode 数组，追加它会存进配置
                    chatChain: [...source, {
                      provider: first?.id || '',
                      model: first?.models?.[0]?.id || '',
                      name: '',
                    }],
                })
              },
            }, '＋ 添加供应商')),
          // D83：视觉模型独立配置（截图提问 / 看看屏幕 / 主动识屏 三个入口共用）
          h('div', {
            style: {
              border: '1px solid var(--border, rgba(127,127,127,.35))',
              borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 10,
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            h('strong', { style: { fontSize: 13 } }, '视觉模型（文件识别 / 截图提问 / 看看屏幕 / 主动识屏；QQ 与桌宠对话带图时也走它）'),
            h('span', { style: { flex: 1 } }),
            h('button', {
              type: 'button', style: buttonStyle,
              disabled: !writable || (!vision.provider && !vision.model),
              onClick: () => patch({ visionModel: { provider: '', model: '' } }),
              title: '清空后视觉入口跟随聊天链',
            }, '清空（跟随聊天模型）')),
          field('视觉供应商名（显示名）', textInput(vision.name || '', (v) => patch({ visionModel: { ...vision, name: v } }), { placeholder: '如 看图主力', disabled: !writable })),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '供应商'),
            providers.length > 0
              ? h('select', {
                style: inputStyle, value: vision.provider, disabled: !writable,
                onChange: (event) => { patch({ visionModel: { ...vision, provider: event.target.value, model: '' } }) },
              }, [
                h('option', { key: '__empty', value: '', style: optionStyle }, '（跟随聊天模型）'),
                ...(visionProviderInfo || !vision.provider ? [] : [h('option', { key: '__current', value: vision.provider, style: optionStyle },
                  `${vision.provider}（不在 DSH 目录里）`)]),
                ...providers.map((provider) => h('option', { key: provider.id, value: provider.id, style: optionStyle },
                  provider.name && provider.name !== provider.id ? `${provider.name}（${provider.id}）` : provider.id)),
              ])
              : textInput(vision.provider, (v) => patch({ visionModel: { ...vision, provider: v } }), { placeholder: 'provider', disabled: !writable })),
          h('label', { style: fieldStyle },
            h('span', { style: labelStyle }, '模型'),
            visionModels.length > 0
              ? h('select', {
                style: inputStyle, value: vision.model, disabled: !writable,
                onChange: (event) => { patch({ visionModel: { ...vision, model: event.target.value } }) },
              }, [
                h('option', { key: '__empty', value: '', style: optionStyle }, '（请选择视觉模型）'),
                ...(visionModelKnown || !vision.model ? [] : [h('option', { key: '__current', value: vision.model, style: optionStyle },
                  `${vision.model}（不在目录里）`)]),
                ...visionModels.map((model) => h('option', { key: model.id, value: model.id, style: optionStyle },
                  model.name && model.name !== model.id ? `${model.name}（${model.id}）` : model.id)),
              ])
              : textInput(vision.model, (v) => patch({ visionModel: { ...vision, model: v } }), { placeholder: '视觉模型 id', disabled: !writable })),
          h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
            vision.provider || vision.model
              ? '视觉入口使用这个模型；聊天入口不受影响（设置立即生效，下一次识图即用）。'
              : '当前跟随聊天链（档绑定 > 链首）。给识图单独配一个模型可避开长会话的图片上限。'),
          visionUnknown
            ? h('span', { style: { fontSize: 12, color: 'var(--destructive, #d9534f)' } },
              `视觉供应商「${vision.provider}」不在 DSH 目录里，保存时会被清空。`)
            : null),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, disabled: !writable, onClick: save }, '保存聊天配置'),
            status ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, status) : null),
          !writable ? h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, '当前 profile 不可写，配置只读。') : null)
      }

      function TtsFields(props) {
        return guarded('语音合成', () => TtsFieldsInner(props))
      }

      /** TTS（D74）：供应商链编辑器（真编辑，本页即权威面）+ 各档语音绑定。 */
      function TtsFieldsInner({ overview, snapshot, mutate }) {
        if (!overview) return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '读取中…')
        const bound = (overview.slots || []).filter((slot) => slot.ttsBinding)
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(TtsConfigPage, { view: 'page', form: { state: snapshot, mutate } }),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px dashed var(--border, rgba(127,127,127,.35))', paddingTop: 8 } },
            h('span', { style: labelStyle }, '各档语音绑定'),
            bound.length === 0
              ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, '各档尚未绑定（都走上面排第一的供应商）')
              : bound.map((slot) => {
                const b = slot.ttsBinding
                return h('div', { key: slot.id, style: { fontSize: 12 } }, `${slot.name || slot.id}：${b.channelId}${b.voiceIds?.length ? `(${b.voiceIds[0]})` : ''}`)
              })),
          h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.7, lineHeight: 1.6 } },
            '档级绑定在「档与入口」页签编辑：一个档只绑一个供应商 + 音色；没绑的档走这里排第一的供应商。'))
      }

      // ── 档/卡编辑器（M1.5 第二刀 / D64，设计稿 §9.2.1） ─────────────────────
      // 纪律：列表增删从数据派生（§9 #53）；新增 select 全走 selectInput（#48）；
      // 高危操作（删档/删卡）走确认码两段式——POST 无码 → confirm-required + 码 →
      // 显码确认 → 带码重发（60 秒 TTL，与 /pet 命令共用同一码空间）。

      const SLOTS_ADMIN_API = '/pet/v1/admin/slots'
      const CARDS_ADMIN_API = '/pet/v1/admin/cards'
      const BINDINGS_ADMIN_API = '/pet/v1/admin/bindings'
      const CAP_TITLES = { stt: '语音识别（STT）', imagegen: '生图', videogen: '生视频', tts: '语音合成（TTS）' }

      async function postAdmin(path, body) {
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        })
        const data = await res.json().catch(() => null)
        return { status: res.status, data: data || {} }
      }

      /** 高危确认面板：显示服务端发的码 + 确认/取消。 */
      function ConfirmPanel({ pending, onClose, setStatus, reload }) {
        if (!pending) return null
        const confirm = async () => {
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(pending.api, { ...pending.body, confirmCode: pending.code })
            if (data.ok) {
              setStatus(data.note || '已执行')
              onClose()
              reload()
            } else {
              setStatus(`执行失败：${data.error || '未知错误'}`)
              onClose()
            }
          } catch (error) {
            setStatus(`执行失败：${error?.message || '网络错误'}`)
            onClose()
          }
        }
        return h('div', {
          role: 'alertdialog',
          'aria-label': '高危操作确认',
          style: {
            border: '1px solid var(--destructive, #d9534f)', borderRadius: 10, padding: 12,
            display: 'flex', flexDirection: 'column', gap: 8,
          },
        },
        h('strong', { style: { fontSize: 13, color: 'var(--destructive, #d9534f)' } }, pending.title),
        h('p', { style: { margin: 0, fontSize: 12 } }, `确认码：${pending.code}（60 秒内有效）`),
        h('div', { style: { display: 'flex', gap: 8 } },
          h('button', { type: 'button', style: { ...buttonStyle, fontWeight: 600 }, onClick: confirm }, '确认执行'),
          h('button', { type: 'button', style: buttonStyle, onClick: onClose }, '取消')))
      }

      /** 单档编辑卡（D129：整卡一个「保存」按钮；入口绑定仍在各功能区）。
       *  isNew = 新建档：同一份完整表单，保存走 create op 一次落盘。 */
      function SlotCard({ slot, cards, channels, catalog, slots, entryLabels, setStatus, reload, openConfirm, configuredChatProviders, configuredTtsChannels, isNew = false, onCreate }) {
        const [open, setOpen] = useState(isNew)
        const [nameDraft, setNameDraft] = useState(slot.name)
        const [folderDraft, setFolderDraft] = useState(slot.workspaceFolder || '')
        // D143：档级主人称呼（空 = 不注入，由角色卡决定；各档独立）。
        const [titleDraft, setTitleDraft] = useState(slot.ownerTitle || '')
        // D119：档级回复字数上限（空 = 未设 = 不限制，D121 起没有通道默认）。
        const limitText = (value) => (value == null ? '' : String(value))
        const capsFromSlot = (caps) => {
          const out = {}
          for (const key of Object.keys(CAP_TITLES)) {
            const p = (caps || {})[key] || {}
            out[key] = { enabled: p.enabled === true, cooldownSec: String(p.cooldownSec ?? 0), dailyLimit: String(p.dailyLimit ?? 0) }
          }
          return out
        }
        const [limitDraft, setLimitDraft] = useState(limitText(slot.replyCharLimit))
        const [mainCardDraft, setMainCardDraft] = useState(slot.mainCardId || '')
        const [chatDraft, setChatDraft] = useState(slot.chatModel
          ? { provider: slot.chatModel.provider, model: slot.chatModel.model }
          : null)
        // 档级 TTS 绑定：一个档只绑一个供应商 + 音色（2026-12-21 起不再支持多绑定）。
        // 服务端下发的 slot.ttsBinding 已把存量多绑定折叠成第一项；voiceIds 草稿是字符串。
        const normTts = (d) => {
          const channelId = String(d?.channelId || '').trim()
          if (!channelId) return null
          return { channelId, voiceIds: String(d?.voiceIds || '').split(',').map((s) => s.trim()).filter(Boolean) }
        }
        const ttsDraftOf = (s) => {
          const b = s?.ttsBinding
          const voice = Array.isArray(b?.voiceIds) ? String(b.voiceIds[0] || '') : String(b?.voiceIds || '')
          return { channelId: String(b?.channelId || ''), voiceIds: voice }
        }
        const [ttsDraft, setTtsDraft] = useState(() => ttsDraftOf(slot))
        // D115：蒸馏开关本地乐观态——勾选立即生效，避免异步 reload 期间受控 checkbox 回弹。
        const [distillOn, setDistillOn] = useState(slot.distillEnabled === true || slot.distillGroups === true)
        const [capsDraft, setCapsDraft] = useState(() => capsFromSlot(slot.capabilities))
        // D134：刚保存成功的短时回显，给用户明确体感（按钮文案变「✓ 已保存」）。
        const [justSaved, setJustSaved] = useState(false)

        // D110：SlotCard 按 slot.id 常驻，open 只切展示；reload() 后 slot 换新对象但
        // useState 不会重新初始化 —— 草稿必须跟随服务端字段同步，否则保存完再展开
        // 仍显示旧值（默认档会话文件夹看起来「没保存」）。只在对应服务端字段真的
        // 变化时回写，避免别的档触发 reload 冲掉正在输入的草稿。
        useEffect(() => { setFolderDraft(slot.workspaceFolder || '') }, [slot.workspaceFolder])
        useEffect(() => { setTitleDraft(slot.ownerTitle || '') }, [slot.ownerTitle])
        useEffect(() => { setLimitDraft(limitText(slot.replyCharLimit)) }, [slot.replyCharLimit])
        useEffect(() => { setNameDraft(slot.name) }, [slot.name])
        useEffect(() => { setMainCardDraft(slot.mainCardId || '') }, [slot.mainCardId])
        useEffect(() => {
          setChatDraft(slot.chatModel
            ? { provider: slot.chatModel.provider, model: slot.chatModel.model }
            : null)
        }, [slot.chatModel?.provider, slot.chatModel?.model])
        const ttsKey = JSON.stringify(ttsDraftOf(slot))
        useEffect(() => { setTtsDraft(ttsDraftOf(slot)) }, [ttsKey])
        useEffect(() => {
          setDistillOn(slot.distillEnabled === true || slot.distillGroups === true)
        }, [slot.distillEnabled, slot.distillGroups])
        const capsKey = Object.keys(CAP_TITLES).map((key) => {
          const p = (slot.capabilities || {})[key] || {}
          return `${key}:${p.enabled === true}:${p.cooldownSec ?? 0}:${p.dailyLimit ?? 0}`
        }).join('|')
        useEffect(() => { setCapsDraft(capsFromSlot(slot.capabilities)) }, [capsKey])

        const run = async (api, body, okText) => {
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(api, body)
            if (data.ok) {
              setStatus(data.note || okText || '已执行')
              reload()
            } else {
              setStatus(`执行失败：${data.error || '未知错误'}`)
            }
            return data
          } catch (error) {
            setStatus(`执行失败：${error?.message || '网络错误'}`)
            return { ok: false }
          }
        }

        // D129：整卡统一保存——所有草稿先校验完再落盘，避免「基本信息存了、模型没存」的半截状态。
        const readLimit = () => {
          const raw = String(limitDraft || '').trim()
          if (raw === '') return { ok: true, value: null }
          if (!/^\d+$/.test(raw)) return { ok: false }
          const n = Number(raw)
          if (n < 10 || n > 500) return { ok: false }
          return { ok: true, value: n }
        }
        const readChat = () => {
          if (!chatDraft) return { ok: true, value: null }
          const provider = String(chatDraft.provider || '').trim()
          if (!provider) return { ok: false }
          // D131：模型 id 已经在「聊天模型」里配好，档卡只选供应商，保存时从那条链带出来。
          const model = (configuredChatProviders.find((o) => o.value === provider) || {}).model || ''
          if (!model) return { ok: false }
          return { ok: true, value: { provider, model } }
        }
        const readTts = () => ({ ok: true, value: normTts(ttsDraft) })
        const readCaps = () => {
          const out = {}
          for (const key of Object.keys(CAP_TITLES)) {
            const next = capsDraft[key]
            out[key] = {
              enabled: next.enabled === true,
              cooldownSec: Math.max(0, Math.floor(Number(next.cooldownSec) || 0)),
              dailyLimit: Math.max(0, Math.floor(Number(next.dailyLimit) || 0)),
            }
          }
          return out
        }
        // D174：称呼可填多个别名（逗号 / 顿号分隔），前端与后端同口径：去空、去重、每个 ≤32 字、最多 6 个。
        const cleanTitle = (value) => {
          const seen = new Set()
          const out = []
          String(value || '').split(/[,，、]/).forEach((part) => {
            const title = part.trim().slice(0, 32)
            if (!title || seen.has(title)) return
            seen.add(title)
            out.push(title)
          })
          return out.slice(0, 6).join('、')
        }
        // D134：整卡脏状态——所有草稿与服务端一致时禁用保存（置灰、不可点），
        // 口径与 saveAll 的逐项比较完全一致；新建档永远可保存（走 create）。
        const dirty = (() => {
          if (isNew) return true
          if (String(nameDraft || '').trim() !== slot.name) return true
          if (String(folderDraft || '').trim() !== String(slot.workspaceFolder || '').trim()) return true
          if (cleanTitle(titleDraft) !== String(slot.ownerTitle || '').trim()) return true
          if (String(limitDraft || '') !== limitText(slot.replyCharLimit)) return true
          if (String(mainCardDraft || '').trim() !== String(slot.mainCardId || '').trim()) return true
          if (JSON.stringify(readChat().value) !== JSON.stringify(slot.chatModel ?? null)) return true
          if (JSON.stringify(readTts().value) !== JSON.stringify(normTts(ttsDraftOf(slot)))) return true
          const caps = readCaps()
          for (const key of Object.keys(CAP_TITLES)) {
            const prev = (slot.capabilities || {})[key] || {}
            const next = caps[key]
            if (next.enabled !== (prev.enabled === true)
              || next.cooldownSec !== Number(prev.cooldownSec || 0)
              || next.dailyLimit !== Number(prev.dailyLimit || 0)) return true
          }
          return false
        })()
        useEffect(() => { if (dirty) setJustSaved(false) }, [dirty])
        useEffect(() => {
          if (!justSaved) return undefined
          const timer = setTimeout(() => setJustSaved(false), 1800)
          return () => clearTimeout(timer)
        }, [justSaved])

        const saveAll = async () => {
          if (!dirty) { setStatus('没有需要保存的更改'); return }
          const name = String(nameDraft || '').trim()
          if (!name) { setStatus('档名不能为空'); return }
          const folder = String(folderDraft || '').trim()
          if (folder.length > 120) { setStatus('会话文件夹不能超过 120 字符'); return }
          const title = cleanTitle(titleDraft)
          const limit = readLimit()
          if (!limit.ok) { setStatus('回复字数上限要填 10–500 的整数（或留空）'); return }
          const chat = readChat()
          if (!chat.ok) { setStatus('聊天模型里给这个供应商配过模型 id 才能绑定（或选「未绑定」）'); return }
          const tts = readTts()
          if (!tts.ok) { setStatus('TTS 供应商要选一个（或选「未绑定」）'); return }
          const caps = readCaps()
          if (isNew) {
            if (typeof onCreate !== 'function') return
            const card = cards.find((c) => c.id === mainCardDraft)
            await onCreate({
              op: 'create', name,
              ...(card ? { mainCardId: card.id } : {}),
              ...(folder ? { workspaceFolder: folder } : {}),
              ownerTitle: title,
              replyCharLimit: limit.value,
              chatModel: chat.value,
              ttsBinding: tts.value,
              capabilities: caps,
              distillEnabled: distillOn,
            })
            return
          }
          if (name !== slot.name) {
            const data = await run(SLOTS_ADMIN_API, { op: 'rename', slotId: slot.id, name })
            if (!data.ok) return
          }
          const card = String(mainCardDraft || '').trim()
          if (card && card !== slot.mainCardId) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-main-card', slotId: slot.id, card })
            if (!data.ok) return
          }
          if (folder !== String(slot.workspaceFolder || '').trim()) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-workspace-folder', slotId: slot.id, folder })
            if (!data.ok) return
          }
          if (title !== String(slot.ownerTitle || '').trim()) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-owner-title', slotId: slot.id, title })
            if (!data.ok) return
          }
          if (String(limit.value ?? '') !== limitText(slot.replyCharLimit)) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-reply-char-limit', slotId: slot.id, limit: limit.value })
            if (!data.ok) return
          }
          const chatBefore = slot.chatModel ? JSON.stringify(slot.chatModel) : null
          const chatAfter = chat.value ? JSON.stringify(chat.value) : null
          if (chatAfter !== chatBefore) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-chat-model', slotId: slot.id, chatModel: chat.value })
            if (!data.ok) return
          }
          const ttsBefore = JSON.stringify(normTts(ttsDraftOf(slot)))
          const ttsAfter = JSON.stringify(tts.value)
          if (ttsAfter !== ttsBefore) {
            const data = await run(SLOTS_ADMIN_API, { op: 'set-tts-binding', slotId: slot.id, ttsBinding: tts.value })
            if (!data.ok) return
          }
          for (const key of Object.keys(CAP_TITLES)) {
            const prev = (slot.capabilities || {})[key] || {}
            const next = caps[key]
            if (next.enabled === (prev.enabled === true)
              && next.cooldownSec === Number(prev.cooldownSec || 0)
              && next.dailyLimit === Number(prev.dailyLimit || 0)) continue
            const data = await run(SLOTS_ADMIN_API, { op: 'set-capability', slotId: slot.id, capability: key, policy: next })
            if (!data.ok) return
          }
          setJustSaved(true)
          setStatus('已保存（下一轮生效）')
        }

        const mainCardName = (cards.find((c) => c.id === slot.mainCardId) || {}).name || slot.mainCardId || '—'
        const cardOptions = cards.map((c) => ({ value: c.id, label: c.name }))
        if (mainCardDraft && !cardOptions.some((o) => o.value === mainCardDraft)) cardOptions.push({ value: mainCardDraft, label: '（卡已删除，请改选）' })
        // D130：绑定下拉只列「聊天模型 / 语音合成」里已经添加过的供应商，标签用自定义名字。
        const providerOptions = (configuredChatProviders || []).slice()
        if (chatDraft?.provider && !providerOptions.some((o) => o.value === chatDraft.provider)) {
          providerOptions.unshift({ value: chatDraft.provider, label: `${chatDraft.provider}（已不在聊天链里）` })
        }
        const ttsOptions = (configuredTtsChannels || []).map((c) => ({ value: c.id, label: c.label || c.name }))
        {
          // 绑定的供应商已被从合成链里删掉：仍显示出来（标明），让用户能看见并改选，而不是静默变空。
          const id = String(ttsDraft?.channelId || '').trim()
          if (id && !ttsOptions.some((o) => o.value === id)) ttsOptions.unshift({ value: id, label: `${id}（已不在合成链里）` })
        }
        // D178/D179：音色下拉 = 语音合成页同款目录；「用供应商默认音色」= voiceIds 空。
        // D181：档卡下拉用紧凑固定宽度；音色名截断显示（完整名放 title），避免样本 data URL 把原生 select 撑到几百像素。
        const slotSelectFieldStyle = { flex: '0 1 200px', minWidth: 150 }
        const slotSelectStyle = { width: '100%', maxWidth: 200 }
        const slotVoiceOptionsFor = (row) => {
          const channel = (configuredTtsChannels || []).find((c) => c.id === row?.channelId) || null
          const currentVoice = String(row?.voiceIds || '').split(',')[0] || ''
          const raw = channel
            ? [{ value: '', label: '（用供应商默认音色）' }, ...voiceOptionsFor(
              { id: channel.id, channelId: channel.id, voice: channel.voice, voicePrefsKey: channel.ringKey },
              0, channel, loadVoicePrefs(), currentVoice,
            )]
            : []
          const seen = new Set()
          return raw.filter((o) => {
            if (!o?.value && o?.value !== '') return false
            if (seen.has(o.value)) return false
            seen.add(o.value)
            return true
          }).map((o) => {
            const full = String(o.label || o.value)
            return { ...o, label: shortVoice(full, 22), title: full }
          })
        }
        // D183：目录拉取失败时明确告诉用户，避免把「只剩当前 voc_ 音色」误认为就这些音色。
        const ttsVoiceError = (configuredTtsChannels || []).find((c) => c.id === ttsDraft?.channelId)?.error || ''
        const patchTts = (patch) => setTtsDraft({ ...ttsDraft, ...patch })

        return h('div', {
          key: slot.id,
          style: { border: '1px solid var(--border, rgba(127,127,127,.25))', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, isNew ? '新建档（填完下面全部配置，点保存即建档）' : (slot.name || slot.id)),
          isNew ? null : h('code', { style: { fontSize: 11, opacity: 0.7 } }, slot.id),
          !isNew && slot.factory ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, '旧出厂档（D112 起与新建档一样可删）') : null,
          h('span', { style: { flex: 1 } }),
          isNew ? null : h('span', { style: { fontSize: 11, opacity: 0.6 } },
            `${slot.entries.length} 入口 · ${slot.sessions.length} 对话 · 主卡 ${mainCardName}${slot.chatModel ? ` · ${slot.chatModel.provider}/${slot.chatModel.model}` : ' · 模型链首'}${slot.ownerTitle ? ` · 称呼「${slot.ownerTitle}」` : ''}${slot.replyCharLimit ? ` · 回复 ≤${slot.replyCharLimit} 字` : ''}`),
          isNew ? null : h('button', { type: 'button', style: buttonStyle, onClick: () => setOpen(!open) }, open ? '收起' : '编辑'),
          isNew ? null : h('button', {
            type: 'button', style: buttonStyle,
            title: '删除档（高危，需确认码；旧出厂档同样可删）',
            onClick: () => openConfirm(`删除档「${slot.name}」——档记忆与对话将随档清理、不可恢复`, SLOTS_ADMIN_API, { op: 'delete', slotId: slot.id }),
          }, '删档')),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          slot.entries.length === 0
            ? h('span', { style: { fontSize: 12, opacity: 0.6 } }, '未绑定入口')
            : slot.entries.map((entry) => h('span', {
              key: entry.entry,
              style: { fontSize: 11, padding: '2px 6px', borderRadius: 6, background: 'rgba(127,127,127,.12)' },
            }, `${entryName(entry.entry, entryLabels)}${entry.temporary ? '（临时换档中）' : ''}`))),
        !open ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, borderTop: '1px solid var(--border, rgba(127,127,127,.2))', paddingTop: 8 } },
          // 基本信息
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' } },
            field('档名', textInput(nameDraft, setNameDraft, { disabled: false })),
            field('会话文件夹（在 workspace 下；空 = 用档名）', textInput(folderDraft, setFolderDraft, { placeholder: '如 work / live' })),
            field('回复字数上限（字；空 = 不限制）', textInput(limitDraft, setLimitDraft, { placeholder: '如 50 / 200' })),
            field('主人称呼（本档专用；多个用逗号分隔；空 = 由角色卡决定）', textInput(titleDraft, setTitleDraft, { placeholder: '如 主人, 小主人, 老公' })),
            field('主卡（新入口起步人格；按卡名选）', selectInput(mainCardDraft || '（未设置）', [isNew ? '（用卡库首卡）' : '（未设置）', ...cardOptions], (v) => {
              if (v === '（未设置）') setMainCardDraft('')
              else if (v !== '（用卡库首卡）') setMainCardDraft(v)
            })),
          ),
          h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
            'D109：每个档的会话（含蒸馏）会放进各自文件夹；改名/改目录只对新建会话生效，老会话留在原目录。会话标题只写功能名，不再带档名。'),
          h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
            'D143/D174：主人称呼按档设置、各档可不同（本档的桌宠 / QQ / 直播 / Web 入口共用）；可填多个别名（逗号 / 顿号分隔，最多 6 个），模型会按语境轮换使用。只改口吻，不改身份/信任/记忆判定。留空 = 不注入称呼规则，由角色卡决定。'),
          // D119/D121：档级回复字数上限——回复长度的唯一设置面，所有通道按档配置；留空不限制
          h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
            `回复字数上限写进本档所有入口（桌宠 / QQ / 直播）的硬性提示词，优先于角色卡里写的字数/风格偏好；QQ 发送时超出部分会被截断，桌宠 / 直播只靠提示词约束。`
            + `留空 = 不限制，此时才由角色卡自行决定长短（QQ、直播、桌宠、Web 同一个口径，没有另外的默认值）。`),
          // 模型绑定（D20/D130）：常驻下拉，选项 = 聊天模型里已配置的供应商名字。
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' } },
            field('聊天模型供应商', selectInput(chatDraft?.provider || '', [
              { value: '', label: '（未绑定，走链首）' }, ...providerOptions,
            ], (v) => {
              if (!v) { setChatDraft(null); return }
              const picked = (catalog.providers || []).find((p) => p.id === v)
              const configured = providerOptions.find((o) => o.value === v)
              setChatDraft({ provider: v, model: String(configured?.model || picked?.models?.[0]?.id || '') })
            })),
            ),
          // TTS 绑定（2026-12-21 起一个档只绑一个供应商 + 音色）：没绑 = 走「语音合成」里排第一的供应商。
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' } },
              field('TTS 供应商', selectInput(ttsDraft?.channelId || '', [
                { value: '', label: '（未绑定，走语音合成里排第一的）' }, ...ttsOptions,
              ], (v) => patchTts({ channelId: v, voiceIds: '' }), false, slotSelectStyle), slotSelectFieldStyle),
              ttsDraft?.channelId
                ? field('音色', selectInput(String(ttsDraft.voiceIds || ''), slotVoiceOptionsFor(ttsDraft), (v) => patchTts({ voiceIds: v }), false, slotSelectStyle), slotSelectFieldStyle)
                : null),
            h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
              '音色下拉与「语音合成」里该供应商的目录一致；留空 = 用供应商默认音色。合成失败只在绑定的这个供应商上重试，不会换成别家；重试仍失败时桌宠改用本地引擎。'),
            ttsVoiceError
              ? h('span', { style: { fontSize: 11.5, color: 'var(--destructive, #d9534f)' } },
                `音色目录读取失败：${ttsVoiceError}。到「语音合成」检查该供应商的 Key / 地址，或在音色下拉底部「＋ 添加音色」手填。`)
              : null),
          // D101：档级蒸馏总开关——勾 = 本档所有会话（桌宠/QQ私聊/QQ群/dm）都参与蒸馏；不勾 = 该档一律不蒸馏
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 } },
              h('input', {
                type: 'checkbox',
                checked: distillOn,
                onChange: (e) => {
                  const next = e.target.checked
                  setDistillOn(next)
                  // D129：新建档时蒸馏随整卡保存一起落盘；老档沿用即时保存。
                  if (isNew) return
                  void run(SLOTS_ADMIN_API, {
                    op: 'set-distill-enabled', slotId: slot.id, enabled: next,
                  }).then((data) => {
                    if (!data?.ok) setDistillOn(slot.distillEnabled === true || slot.distillGroups === true)
                  })
                },
              }),
              h('span', null, '启用蒸馏（勾选后本档所有会话——桌宠 / QQ 主人 / QQ 群 / 他人私聊 / 直播——的新对话都参与记忆蒸馏；不勾则该档一律不蒸馏。多个主人 / 管理员 ID 都算同一个人；别人按「昵称[QQ号 / UID / openid]」区分，昵称可能重复，认人只看 ID）')),
            h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
              '别人（群成员 / 观众 / 私聊对方）的话是不可信输入：只记成带 ID 的「关于别人」记录，绝不记成主人的喜好或约定；本档不勾选时手动 /pet 记忆 提炼也会被拒绝。')),
          // 能力开关（D22 四项）
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('span', { style: labelStyle }, '能力开关与频次（D22：成功触发才计数，0 = 不限）'),
            ...Object.keys(CAP_TITLES).map((key) => {
              const next = capsDraft[key]
              const setNext = (patch) => setCapsDraft({ ...capsDraft, [key]: { ...next, ...patch } })
              return h('div', { key, style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
                h('label', { style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 } },
                  h('input', { type: 'checkbox', checked: next.enabled, onChange: (e) => setNext({ enabled: e.target.checked }) }),
                  h('span', null, CAP_TITLES[key])),
                field('冷却（秒）', textInput(next.cooldownSec, (v) => setNext({ cooldownSec: v }), { placeholder: '0' })),
                field('每日上限', textInput(next.dailyLimit, (v) => setNext({ dailyLimit: v }), { placeholder: '0' })))
            })),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', {
              type: 'button',
              style: {
                ...fieldButtonStyle, fontWeight: 600,
                opacity: dirty ? 1 : 0.45,
                cursor: dirty ? 'pointer' : 'not-allowed',
              },
              disabled: !dirty,
              title: dirty ? undefined : '没有需要保存的更改',
              onClick: saveAll,
            }, justSaved ? '✓ 已保存' : (isNew ? '保存（新建档）' : '保存')),
            h('span', { style: { fontSize: 11.5, opacity: 0.7 } },
              dirty ? '一个按钮保存整张档卡：基本信息 / 模型 / TTS / 蒸馏 / 能力开关。' : '没有改动，保存按钮已置灰。'))
        ))
      }

      /** 卡库编辑器（§9.2.1：全字段编辑、version+1 版本化；删除走确认码）。
       *  D129：isNew = 点「新建卡」直接展开全字段表单，保存走 create op。 */
      function CardRow({ card, slots, setStatus, reload, openConfirm, isNew = false, onCreate }) {
        const [open, setOpen] = useState(isNew)
        const [draft, setDraft] = useState({
          name: card.name,
          personaPrompt: card.personaPrompt || '',
          style: card.style || '',
          taboos: card.taboos || '',
          examples: card.examples || '',
        })
        // D129：卡库显示卡名；被引用档也显示档名，不再露 slot-xxx / card-xxx。
        const slotName = (id) => (slots || []).find((s) => s.id === id)?.name || id
        const refs = [...(card.entryRefs || []), ...(card.mainCardRefs || []).map((id) => `档：${slotName(id)}`)]
        const save = async () => {
          if (isNew) {
            if (typeof onCreate === 'function') await onCreate(draft)
            return
          }
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(CARDS_ADMIN_API, { op: 'update', cardId: card.id, patch: draft })
            if (data.ok) { setStatus(data.note || '已保存'); reload() }
            else setStatus(`保存失败：${data.error || '未知错误'}`)
          } catch (error) {
            setStatus(`保存失败：${error?.message || '网络错误'}`)
          }
        }
        const textareaStyle = { ...inputStyle, minHeight: 64, resize: 'vertical', fontFamily: 'inherit' }
        return h('div', {
          key: card.id,
          style: { border: '1px solid var(--border, rgba(127,127,127,.25))', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, isNew ? '新建卡（卡库显示卡名）' : (card.name || '（未命名卡）')),
          !isNew ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, `v${card.version} · 提示词 ${(card.personaPrompt || '').length} 字`) : null,
          refs.length > 0 ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, `被引用：${refs.join('、')}`) : null,
          h('span', { style: { flex: 1 } }),
          !isNew ? h('button', { type: 'button', style: buttonStyle, onClick: () => setOpen(!open) }, open ? '收起' : '编辑') : null,
          !isNew ? h('button', {
            type: 'button', style: buttonStyle,
            title: '删除卡（高危，需确认码；被入口使用的卡会被服务端拒绝）',
            onClick: () => openConfirm(`删除卡「${card.name}」`, CARDS_ADMIN_API, { op: 'delete', cardId: card.id }),
          }, '删卡') : null),
        !open ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          field('卡名', textInput(draft.name, (v) => setDraft({ ...draft, name: v }))),
          field('personaPrompt（每轮 system 注入，红线 4）', h('textarea', { style: textareaStyle, value: draft.personaPrompt, onChange: (e) => setDraft({ ...draft, personaPrompt: e.target.value }) })),
          field('style（说话风格）', h('textarea', { style: textareaStyle, value: draft.style, onChange: (e) => setDraft({ ...draft, style: e.target.value }) })),
          field('taboos（禁忌）', h('textarea', { style: textareaStyle, value: draft.taboos, onChange: (e) => setDraft({ ...draft, taboos: e.target.value }) })),
          field('examples（示例对话）', h('textarea', { style: textareaStyle, value: draft.examples, onChange: (e) => setDraft({ ...draft, examples: e.target.value }) })),
          h('button', { type: 'button', style: { ...buttonStyle, alignSelf: 'flex-start', fontWeight: 600 }, onClick: save }, isNew ? '保存（新建卡）' : `保存卡（version+1，当前 v${card.version}）`)))
      }

      /**
       * 「档与入口」页签主体：档编辑器 + 卡库（数据 = overview；每次保存成功后重拉）。
       * D137：自己的 reloadTick 只刷新本页；档/卡变更后必须同时刷新顶层 overview，
       * 否则桌宠/QQ/直播功能区的 EntryBindingSection 拿不到新档，要重开设置窗口才看得到。
       */
      function SlotsEditor({ configSnapshot, reloadOverview }) {
        const [state, setState] = useState({ status: 'loading' })
        const [status, setStatus] = useState('')
        const [reloadTick, setReloadTick] = useState(0)
        const [pending, setPending] = useState(null)
        const [catalog, setCatalog] = useState({ providers: [] })
        // D129：点新建 → 展开完整表单（不是三框/两框快捷创建），保存成功即关闭。
        const [creatingSlot, setCreatingSlot] = useState(false)
        const [ttsVoices, setTtsVoices] = useState([])
        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/tts/voices')
            .then((r) => r.json().catch(() => null))
            .then((body) => { if (alive) setTtsVoices(Array.isArray(body?.channels) ? body.channels : []) })
            .catch(() => { if (alive) setTtsVoices([]) })
          return () => { alive = false }
          // D181：语音合成配置改动（revision）/ 本页重载后重新拉目录，避免档卡音色下拉停在旧数据。
        }, [reloadTick, configSnapshot?.revision])

        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/overview')
            .then(async (res) => {
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) setState({ status: 'error', message: body?.error?.message || `HTTP ${res.status}` })
              else setState({ status: 'ready', data: body })
            })
            .catch((error) => { if (alive) setState({ status: 'error', message: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [reloadTick])

        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/models')
            .then(async (res) => {
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (res.ok && body?.providers) setCatalog({ providers: body.providers })
              else setCatalog({ providers: [], error: body?.error?.message || `HTTP ${res.status}` })
            })
            .catch((error) => { if (alive) setCatalog({ providers: [], error: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [])

        // D137：本页重拉 + 顶层总览重拉（后者供各功能区的入口绑定下拉即时看到新档/新卡）。
        const reload = () => {
          setReloadTick((x) => x + 1)
          reloadOverview?.()
        }
        const openConfirm = (title, api, body) => {
          setStatus('请求确认码…')
          void (async () => {
            try {
              const { data } = await postAdmin(api, body)
              if (data.code === 'confirm-required' && data.confirmCode) {
                setStatus('')
                setPending({ title, api, body, code: data.confirmCode })
              } else if (data.ok) {
                setStatus(data.note || '已执行')
                reload()
              } else {
                setStatus(`执行失败：${data.error || '未知错误'}`)
              }
            } catch (error) {
              setStatus(`执行失败：${error?.message || '网络错误'}`)
            }
          })()
        }

        // D129：SlotCard 的「保存（新建档）」把整张表单交给这里，一次 create 落盘。
        const createSlot = async (body) => {
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(SLOTS_ADMIN_API, body)
            if (data.ok) {
              setStatus(data.note || '已新建档')
              setCreatingSlot(false)
              reload()
              return true
            }
            setStatus(`新建失败：${data.error || '未知错误'}`)
          } catch (error) {
            setStatus(`新建失败：${error?.message || '网络错误'}`)
          }
          return false
        }

        /** 新建档的空白模板（与主卡/能力出厂值同源，交给 SlotCard 复用同一份表单）。 */
        const blankSlot = () => {
          const caps = {}
          for (const key of Object.keys(CAP_TITLES)) caps[key] = { enabled: true, cooldownSec: 0, dailyLimit: 0 }
          return {
            id: '__new__', name: '', mainCardId: cards[0]?.id || '',
            capabilities: caps, entries: [], sessions: [],
            workspaceFolder: '', ownerTitle: '', replyCharLimit: null, distillEnabled: false,
          }
        }

        if (state.status === 'loading') return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '读取中…')
        if (state.status === 'error') return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `读取失败：${state.message}`)
        const data = state.data
        const slots = data.slots || []
        const cards = data.cards || []
        const channels = data.ttsChannels || []
        // D130：档卡绑定下拉的数据源 = 聊天模型 / 语音合成里已配置的供应商（名字优先）。
        const configuredChatProviders = (configSnapshot?.value?.chatChain || []).map((ring, i) => ({
          value: String(ring?.provider || '').trim(),
          label: String(ring?.name || '').trim() || `${ring?.provider || '供应商'} ${i + 1}`,
          model: String(ring?.model || '').trim(),
        })).filter((o) => o.value)
        // D131：总览的 ttsChannels 是执行面真源（服务端已滤掉存量 Edge 环），
        // 与 configSnapshot 的环按 id 合并——不能只信表单快照，否则会漏掉只在总览里出现的环。
        const configuredTtsChannels = (() => {
          const byId = new Map()
          ;(channels || []).forEach((c, i) => {
            const id = String(c?.id || '').trim() || `ring-${i + 1}`
            byId.set(id, { id, ringKey: `${id}#${i}`, name: String(c?.name || '').trim() || id, voice: c?.voice || '', voices: c?.voice ? [{ id: c.voice, name: c.voice }] : [] })
          })
          ;(configSnapshot?.value?.ttsChain || []).filter((ring) => String(ring?.id || '').trim() !== 'edge-tts').forEach((ring, i) => {
            const id = String(ring?.channelId || '').trim() || String(ring?.id || '').trim() || `ring-${i + 1}`
            const voiceEntry = ttsVoices.find((v) => v.id === id || v.id === ring?.id) || null
            const prev = byId.get(id) || {}
            byId.set(id, {
              id,
              ringKey: voiceRingKey(ring, i),
              name: String(ring?.name || '').trim() || prev.name || voiceEntry?.name || `${ring?.id || '供应商'} ${i + 1}`,
              voice: String(ring?.voice || voiceEntry?.voice || prev.voice || ''),
              error: String(voiceEntry?.error || ''),
              voices: voiceEntry?.voices || prev.voices || (ring?.voice ? [{ id: ring.voice, name: ring.voice }] : []),
            })
          })
          return [...byId.values()].map((c, i) => ({ ...c, label: `${c.name}${i === 0 ? '（默认）' : ''}` }))
        })()

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } },
            '档 = 记忆单位（主卡引用 + 模型/TTS 绑定 + 能力开关 + 该档全部会话）；换档 = 人格+记忆整体换，切卡 = 只换说话方式（记忆不动）。出厂无预设：先到「聊天配置 → 卡库」建卡，再点「＋ 新建档」展开完整配置，配完点保存即建档；入口绑定到「桌宠连接 / 聊天软件 → QQ / 直播 → BiliBili」各功能区选档。高危操作（删档/删卡）需要确认码。'),
          h(ConfirmPanel, { pending, onClose: () => setPending(null), setStatus, reload }),
          status ? h('p', { role: 'status', style: { margin: 0, fontSize: 12, opacity: 0.85 } }, status) : null,
          // 新建档：展开完整档卡表单，保存即建档（D129）
          h('button', {
            type: 'button', style: { ...buttonStyle, fontWeight: 600, alignSelf: 'flex-start' },
            disabled: cards.length === 0 && !creatingSlot,
            title: cards.length === 0 ? '请先到下方卡库建一张卡' : undefined,
            onClick: () => setCreatingSlot((v) => !v),
          }, creatingSlot ? '收起新建档' : '＋ 新建档'),
          creatingSlot ? h(SlotCard, {
            key: '__new_slot__', slot: blankSlot(), cards, channels, catalog, slots,
            entryLabels: data.entryLabels, setStatus, reload, openConfirm,
            configuredChatProviders, configuredTtsChannels,
            isNew: true, onCreate: createSlot,
          }) : null,
          // 档列表
          slots.length === 0
            ? h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '还没有档（用上面的「＋ 新建档」创建）。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              slots.map((slot) => h(SlotCard, {
                key: slot.id,
                slot,
                cards,
                channels,
                catalog,
                slots,
                entryLabels: data.entryLabels,
                setStatus,
                reload,
                openConfirm,
                configuredChatProviders,
                configuredTtsChannels,
              }))),
          h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.65 } },
            '入口绑定已按通道归位：桌宠四窗在「桌宠连接」，QQ 主人/群聊在「聊天软件 → QQ」，直播三窗在「直播 → BiliBili」。卡库已移到「聊天配置 → 卡库」。')
        )
      }

      /** 卡库独立页签（D132）：从「档与入口」搬出，避免档列表和角色卡挤在一页。D137：同步顶层总览。 */
      function CardsEditor({ reloadOverview }) {
        const [state, setState] = useState({ status: 'loading' })
        const [status, setStatus] = useState('')
        const [reloadTick, setReloadTick] = useState(0)
        const [pending, setPending] = useState(null)
        const [creatingCard, setCreatingCard] = useState(false)
        // D137：本页重拉 + 顶层总览重拉（后者供各功能区的入口绑定下拉即时看到新档/新卡）。
        const reload = () => {
          setReloadTick((x) => x + 1)
          reloadOverview?.()
        }
        const openConfirm = (title, api, body) => {
          setStatus('请求确认码…')
          void (async () => {
            try {
              const { data } = await postAdmin(api, body)
              if (data.code === 'confirm-required' && data.confirmCode) {
                setStatus('')
                setPending({ title, api, body, code: data.confirmCode })
              } else if (data.ok) {
                setStatus(data.note || '已执行')
                reload()
              } else setStatus(`执行失败：${data.error || '未知错误'}`)
            } catch (error) {
              setStatus(`执行失败：${error?.message || '网络错误'}`)
            }
          })()
        }
        const createCard = async (draft) => {
          setStatus('执行中…')
          try {
            const { data } = await postAdmin(CARDS_ADMIN_API, {
              op: 'create', name: draft.name, personaPrompt: draft.personaPrompt,
              style: draft.style, taboos: draft.taboos, examples: draft.examples,
            })
            if (data.ok) {
              setStatus(data.note || '已新建卡')
              setCreatingCard(false)
              reload()
              return true
            }
            setStatus(`新建卡失败：${data.error || '未知错误'}`)
          } catch (error) {
            setStatus(`新建卡失败：${error?.message || '网络错误'}`)
          }
          return false
        }
        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/overview')
            .then(async (res) => {
              const body = await res.json().catch(() => null)
              if (!alive) return
              if (!res.ok) setState({ status: 'error', message: body?.error?.message || `HTTP ${res.status}` })
              else setState({ status: 'ready', data: body })
            })
            .catch((error) => { if (alive) setState({ status: 'error', message: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [reloadTick])

        if (state.status === 'loading') return h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '读取中…')
        if (state.status === 'error') return h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `读取失败：${state.message}`)
        const cards = state.data.cards || []
        const slots = state.data.slots || []
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.75 } },
            '卡库 = 全局角色卡，任意档可引用；卡库显示卡名、下拉也按卡名，提交仍是卡 id。换卡只换说话方式，记忆不动。点「＋ 新建卡」展开全字段表单，配完点保存即建卡。'),
          h(ConfirmPanel, { pending, onClose: () => setPending(null), setStatus, reload }),
          status ? h('p', { role: 'status', style: { margin: 0, fontSize: 12, opacity: 0.85 } }, status) : null,
          h('button', {
            type: 'button', style: { ...buttonStyle, fontWeight: 600, alignSelf: 'flex-start' },
            onClick: () => setCreatingCard((v) => !v),
          }, creatingCard ? '收起新建卡' : '＋ 新建卡'),
          creatingCard ? h(CardRow, {
            key: '__new_card__', card: { id: '__new__', name: '', personaPrompt: '', style: '', taboos: '', examples: '', version: 1 },
            slots, setStatus, reload, openConfirm, isNew: true, onCreate: createCard,
          }) : null,
          cards.length === 0 && !creatingCard
            ? h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '还没有卡（点上面的「＋ 新建卡」直接填全字段）。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              cards.map((card) => h(CardRow, { key: card.id, card, slots, setStatus, reload, openConfirm })))
        )
      }

      // D130：可选组件看板退役；组件启用/停用仍在 Plugins → dsh-pet-suite 的「包含的组件」里。

      function PetConnection({ enabled, overview, reloadOverview, coreForm }) {
        const [state, setState] = useState({ status: 'loading' })
        const bindingPanel = h(EntryBindingSection, {
          title: '入口绑定（桌宠四窗）',
          entries: ['pet-ai', 'pet-files', 'pet-shot', 'pet-screen'],
          overview, reloadOverview,
        })
        const knobPanel = h(ChannelKnobFields, { channel: 'pet', snapshot: coreForm?.snapshot, mutate: coreForm?.mutate })
        useEffect(() => {
          let alive = true
          Promise.all([
            fetch('/pet/v1/pet/connection').then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => null) })),
            fetch('/pet/v1/pet/status').then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => null) })),
          ]).then(([conn, status]) => { if (alive) setState({ status: 'ready', conn, status }) })
            .catch((error) => { if (alive) setState({ status: 'error', message: error?.message || '网络错误' }) })
          return () => { alive = false }
        }, [enabled])
        if (!enabled) {
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
              '桌宠服务端组件未启用。在 Plugins → dsh-pet-suite → 包含的组件 启用 pet 后，这里显示连接信息与在线状态。'),
            knobPanel, bindingPanel)
        }
        if (state.status === 'loading') return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '读取中…'), knobPanel, bindingPanel)
        if (state.status === 'error') return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `读取失败：${state.message}`), knobPanel, bindingPanel)
        const conn = state.conn.ok ? state.conn.body : null
        const status = state.status.ok ? state.status.body : null
        if (!conn) return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } }, '桌宠组件未启用或不可用。'), knobPanel, bindingPanel)
        const origin = conn.origin || (typeof location !== 'undefined' ? location.origin : '')
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { fontSize: 12 } },
            '连接地址：', h('code', null, origin), '　入口：', h('code', null, (conn.entries || []).join(' / ') || '—')),
          h('div', { style: { fontSize: 12 } },
            '令牌：', conn.tokenConfigured ? `已配置（来源 ${conn.tokenSource}）` : '未配置（同机开放）'),
          h('div', { style: { fontSize: 12 } },
            '在线客户端：', status && status.clients && status.clients.length > 0
              ? status.clients.map((c) => `${c.id}${c.version ? `@${c.version}` : ''}`).join('、')
              : '无（60s 内有请求才算在线）'),
          h('div', { style: { display: 'flex', gap: 8 } },
            h('button', {
              type: 'button', style: buttonStyle,
              onClick: () => { if (navigator.clipboard) navigator.clipboard.writeText(origin).catch(() => {}) },
            }, '复制连接地址')),
          knobPanel, bindingPanel)
      }

      function PetSuiteSettings() {
        let form
        let formError = ''
        try {
          form = ctx.configForms?.get?.('pet-suite-core')
        } catch (error) {
          formError = String(error?.message || error)
        }
        if (formError) {
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: 12 } },
            h('h2', { style: { margin: 0, fontSize: 17, fontWeight: 600 } }, '鲸鱼娘'),
            h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } }, `配置表单读取失败：${formError}`))
        }
        if (!form) {
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, padding: 12 } },
            h('h2', { style: { margin: 0, fontSize: 17, fontWeight: 600 } }, '鲸鱼娘'),
            h('p', { style: { margin: 0, fontSize: 12, color: 'var(--destructive, #d9534f)' } },
              '配置表单未就绪：ctx.configForms.get("pet-suite-core") 返回空。请确认 core row 已启用且已装载。'))
        }
        const [snapshot, setSnapshot] = useState(form.getSnapshot())
        const [overview, setOverview] = useState(null)
        useEffect(() => {
          const unsubscribe = form.subscribe(() => setSnapshot(form.getSnapshot()))
          return () => { if (typeof unsubscribe === 'function') unsubscribe() }
        }, [])
        // D114：绑定改动后由各功能区主动刷新总览（不依赖配置 revision 变化）。
        const reloadOverview = () => {
          fetch('/pet/v1/admin/overview')
            .then((res) => res.json().catch(() => null))
            .then((body) => { if (body?.ok) setOverview(body) })
            .catch(() => {})
        }
        useEffect(() => {
          let alive = true
          fetch('/pet/v1/admin/overview')
            .then((res) => res.json().catch(() => null))
            .then((body) => { if (alive && body?.ok) setOverview(body) })
            .catch(() => {})
          return () => { alive = false }
        }, [snapshot?.revision])
        const petEnabled = Boolean((overview?.components || []).find((c) => c.id === 'pet-suite-pet' && c.enabled))
        // D74：QQ / BiliBili 两行配置表单（configForms 按 row id 取；行未装载 = null →
        // 页面里给指引）。与 settings 前例（configForms.get('pet-suite-core')）同款。
        let qqForm = null
        let liveForm = null
        let douyinForm = null
        try { qqForm = ctx.configForms?.get?.('pet-suite-qq') ?? null } catch { /* 行未装载 */ }
        try { liveForm = ctx.configForms?.get?.('pet-suite-bilibili') ?? null } catch { /* 行未装载 */ }
        try { douyinForm = ctx.configForms?.get?.('pet-suite-douyin') ?? null } catch { /* 行未装载 */ }
        const [qqSnapshot, setQqSnapshot] = useState(qqForm?.getSnapshot() ?? null)
        const [liveSnapshot, setLiveSnapshot] = useState(liveForm?.getSnapshot() ?? null)
        const [douyinSnapshot, setDouyinSnapshot] = useState(douyinForm?.getSnapshot() ?? null)
        useEffect(() => {
          const unsubs = []
          if (qqForm && typeof qqForm.subscribe === 'function') unsubs.push(qqForm.subscribe(() => setQqSnapshot(qqForm.getSnapshot())))
          if (liveForm && typeof liveForm.subscribe === 'function') unsubs.push(liveForm.subscribe(() => setLiveSnapshot(liveForm.getSnapshot())))
          if (douyinForm && typeof douyinForm.subscribe === 'function') unsubs.push(douyinForm.subscribe(() => setDouyinSnapshot(douyinForm.getSnapshot())))
          return () => unsubs.forEach((u) => { if (typeof u === 'function') u() })
        }, [])
        // 顶部按钮导航 + 下方内容（2026-11-26 用户口径）：默认展开「必备配置」，
        // 点其它按钮切换下面显示哪一块，不再把五块全挤在一页。
        // 聊天相关配置收进「聊天配置」一个页签（D79）：聊天模型 / STT / TTS / 记忆蒸馏 / 主动唤醒 / 档与入口。
        const [active, setActive] = useState('core')
        const [modelTab, setModelTab] = useState('chat')
        // D130：聊天软件 / 直播是一级域，具体软件是二级导航（为微信 / TG 等预留）。
        // D133：聊天软件 → QQ → 通用配置 / OneBot / 官方 Bot 三级导航。
        const [chatAppTab, setChatAppTab] = useState('qq')
        const [qqTab, setQqTab] = useState('general')
        const [liveTab, setLiveTab] = useState('bilibili')
        const mutate = (ops, rev) => form.mutate(ops, rev)
        const coreForm = { snapshot, mutate }
        const overviewOf = () => overview
        const sections = [
          {
            id: 'core',
            title: '必备配置',
            desc: 'workspace、agent preset、工具白名单、管理口令',
          },
          {
            id: 'chat',
            title: '聊天配置',
            desc: '聊天模型 / 语音识别（STT）/ 语音合成（TTS）/ 记忆蒸馏 / 主动唤醒 / 档与入口——聊天相关配置（桌面 / Web / QQ / 直播共用）',
          },
          {
            id: 'chat-apps',
            title: '聊天软件',
            desc: '按软件接入配置（当前 QQ；微信 / TG 等接入后在二级导航并列）',
          },
          {
            id: 'live',
            title: '直播',
            desc: '按平台接入配置（当前 BiliBili / 抖音：弹幕三窗、气泡合并、分源样式）',
          },
          {
            id: 'pet',
            title: '桌宠连接',
            desc: '连接地址、令牌来源、在线客户端、桌宠通道的搜索/推理默认',
          },
        ]
        const modelTabs = [
          {
            id: 'chat',
            title: '聊天模型',
            desc: '供应商链（链首 = 档未绑定时的回退，从 DSH 已配置的模型里选）+ 视觉模型；搜索/推理旋钮已按通道分散到各功能区',
          },
          {
            id: 'stt',
            title: '语音识别（STT）',
            desc: 'API 地址 → 协议 → Key → 模型；主备链可增删、上下移',
          },
          {
            id: 'tts',
            title: '语音合成（TTS）',
            desc: '供应商列表（添加/删除/上下移；排第一 = 未绑定档的默认）+ 各档语音绑定（D74 起为本页权威编辑面；tts row 已退役）',
          },
          {
            id: 'distill',
            title: '记忆蒸馏',
            desc: 'L2 日摘要 / L3 长期事实的定时提炼（自动触发默认关；手动 /pet 记忆 提炼）',
          },
          {
            id: 'proactive',
            title: '主动唤醒',
            desc: '勾选的对话里隔一阵她主动说一句（桌宠气泡 + 朗读 / QQ 消息；总开关默认关）',
          },
          {
            id: 'slots',
            title: '档与入口',
            desc: '档 = 记忆单位；可编辑档、模型与 TTS 供应商、能力开关（入口绑定在各自功能区；卡库在独立页签）',
          },
          {
            id: 'cards',
            title: '卡库',
            desc: '全局角色卡：新建 / 全字段编辑 / 删除（危险操作走确认码），任意档可引用',
          },
        ]
        const tabButton = (item, isActive, onPick) => h('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          'aria-selected': isActive ? 'true' : 'false',
          title: item.desc,
          onClick: onPick,
          style: {
            cursor: 'pointer', font: 'inherit', fontSize: 12.5, padding: '6px 12px',
            borderRadius: 8,
            border: '1px solid ' + (isActive ? 'var(--border, rgba(127,127,127,.55))' : 'transparent'),
            background: isActive ? 'rgba(127,127,127,.16)' : 'transparent',
            color: 'inherit', fontWeight: isActive ? 600 : 400,
            opacity: isActive ? 1 : 0.75,
          },
        }, item.title)
        const modelPanel = (() => {
          if (modelTab === 'chat') return h(ChatModelFields, { snapshot, mutate })
          if (modelTab === 'stt') return h(SttConfigPage, { view: 'page', form: { state: snapshot, mutate } })
          if (modelTab === 'distill') return h(DistillFields, { snapshot, mutate })
          if (modelTab === 'proactive') return h(ProactiveFields, { snapshot, mutate, overview: overviewOf(), reloadOverview })
          if (modelTab === 'cards') return h(CardsEditor, { reloadOverview })
          if (modelTab === 'slots') {
            return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
                '一个档里有多条对话（桌宠四条、直播三条、每群一条、每个私聊入口一条）。换档 = 人格+记忆整体换，切卡 = 只换说话方式（记忆不动）；全部变更写审计与留痕，/pet 档位 命令仍可用。'),
              h(SlotsEditor, { configSnapshot: snapshot, reloadOverview }))
          }
          return h(TtsFields, { overview: overviewOf(), snapshot, mutate })
        })()
        const panel = (() => {
          if (active === 'core') return h(CoreFields, { snapshot, mutate })
          if (active === 'chat') {
            return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { role: 'tablist', 'aria-label': '聊天配置', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                modelTabs.map((tab) => tabButton(tab, tab.id === modelTab, () => setModelTab(tab.id)))),
              h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.6 } },
                modelTabs.find((tab) => tab.id === modelTab)?.desc || ''),
              modelPanel)
          }
          if (active === 'chat-apps') {
            return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { role: 'tablist', 'aria-label': '聊天软件', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                tabButton({ id: 'qq', title: 'QQ', desc: 'QQ 官方 Bot + OneBot 11 双传输' }, chatAppTab === 'qq', () => setChatAppTab('qq'))),
              h('div', { role: 'tablist', 'aria-label': 'QQ 配置页', style: { display: 'flex', gap: 6, flexWrap: 'wrap', paddingLeft: 10 } },
                tabButton({ id: 'general', title: '通用配置', desc: '全量群消息、入口绑定、通道搜索/推理、群闸门、输出模式' }, qqTab === 'general', () => setQqTab('general')),
                tabButton({ id: 'onebot', title: 'OneBot', desc: 'OneBot 11 传输与管理员 QQ 号' }, qqTab === 'onebot', () => setQqTab('onebot')),
                tabButton({ id: 'official', title: '官方 Bot', desc: 'QQ 开放平台官方 Bot（appid + secret + openid）' }, qqTab === 'official', () => setQqTab('official'))),
              h(QqConfigPage, { view: 'page', tab: qqTab, form: { state: qqSnapshot, mutate: (ops, rev) => qqForm?.mutate(ops, rev) }, overview: overviewOf(), reloadOverview, coreForm }))
          }
          if (active === 'live') {
            return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { role: 'tablist', 'aria-label': '直播', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                tabButton({ id: 'bilibili', title: 'BiliBili', desc: 'B 站弹幕三窗与礼物窗' }, liveTab === 'bilibili', () => setLiveTab('bilibili')),
                tabButton({ id: 'douyin', title: '抖音', desc: '抖音直播弹幕三窗、在线人数/点赞' }, liveTab === 'douyin', () => setLiveTab('douyin'))),
              liveTab === 'douyin'
                ? h(LiveConfigPage, { view: 'page', platform: 'douyin', form: { state: douyinSnapshot, mutate: (ops, rev) => douyinForm?.mutate(ops, rev) }, overview: overviewOf(), reloadOverview, coreForm })
                : h(LiveConfigPage, { view: 'page', platform: 'bilibili', form: { state: liveSnapshot, mutate: (ops, rev) => liveForm?.mutate(ops, rev) }, overview: overviewOf(), reloadOverview, coreForm }))
          }
          return h(PetConnection, { enabled: petEnabled, overview: overviewOf(), reloadOverview, coreForm })
        })()
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 860 } },
          h('h2', { style: { margin: 0, fontSize: 17, fontWeight: 600 } }, '鲸鱼娘'),
          h('p', { style: { margin: 0, fontSize: 12, opacity: 0.7 } },
            '会话 / 人格 / 记忆由 core 必备组件提供；桌宠、QQ、BiliBili 是可选组件（默认未启用，在插件页开启）；TTS 随 core 常驻。'),
          // 顶部按钮导航（2026-11-26 用户口径）：点哪个按钮，下面就是哪一块配置。
          h('div', {
            role: 'tablist',
            style: {
              display: 'flex', gap: 6, flexWrap: 'wrap',
              borderBottom: '1px solid var(--border, rgba(127,127,127,.25))', paddingBottom: 8,
            },
          }, sections.map((section) => tabButton(section, section.id === active, () => setActive(section.id)))),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('p', { style: { margin: 0, fontSize: 11.5, opacity: 0.6 } }, sections.find((s) => s.id === active)?.desc || '')),
          card(null, panel))
      }

      // 分区 id 不能叫 'pet-suite'：宿主按插件名（dsh-pet-suite → pet-suite）
      // 预占同名 section 行且不带组件，撞 id 会让本页渲染成 data-slot-error
      // （2026-11-26 实测，平台事实 #47）。
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'pet-suite-settings',
        order: 30,
        label: '鲸鱼娘',
      }, PetSuiteSettings))
    }

    async function apply(ctx) {
      // WAV 纯函数由插件 host 以固定绝对路径提供（M3.4）：client bundle 是
      // /plugins/??… 虚拟路径，相对 import 会 404（实测），必须走绝对 URL。
      const wav = await import('/pet/v1/client/wav.mjs')
      window.__petSuiteWav = wav
      mount(ctx)
      // Web 朗读按钮（D59 / M4 收尾）：assistant-actions 行的 🔊，走 tts row 的
      // /pet/v1/tts。React 面由本 factory 的 require 提供（webtts 是纯 ES module）；
      // 挂载失败只丢朗读按钮，设置页与语音输入不受影响（显式留痕，红线 7）。
      let webttsCleanup = null
      try {
        const webtts = await import('/pet/v1/client/webtts.mjs')
        const React = require('react')
        webttsCleanup = webtts.mountWebTts(ctx, {
          h: React.createElement,
          useState: React.useState,
          useEffect: React.useEffect,
          useRef: React.useRef,
          useCallback: React.useCallback,
        })
      } catch (error) {
        console.error('[pet-suite] 朗读按钮挂载失败：', error)
      }
      return () => {
        delete window.__petSuiteWav
        if (webttsCleanup) webttsCleanup()
      }
    }

    exports.inject = inject
    exports.apply = apply
    return module.exports
  },
})
