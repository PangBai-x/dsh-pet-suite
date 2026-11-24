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
