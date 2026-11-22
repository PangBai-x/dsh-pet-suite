/**
 * dsh-pet-suite attachments 单测（M3.1，设计稿 §5 附件行 2026-11-23 修订）：
 * 图片魔数嗅探、上传体校验、prompt 引用块校验与组装、/attachments 路径匹配。
 * 协议依据 M3.1 平台探针实证（DEVELOPMENT.md 事实 38）：
 *   ctx.attachments.saveImage({data, mediaType, name?}) → ImageAttachmentRef
 *   ctx.attachments.saveFile({data, name?})            → FileAttachmentRef
 *   引用 = user content 块 {type:'image'|'file', attachment: ref}，直通 prompt。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_NAME,
  sniffImageMediaType,
  validateAttachmentUpload,
  validateAttachmentRefs,
  buildPromptContent,
} from '../package/dist/model.js'
import { matchAttachmentsPath } from '../package/dist/wire.js'

// ── 魔数嗅探 ────────────────────────────────────────────────────────────────

test('sniffImageMediaType：PNG 魔数', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  assert.equal(sniffImageMediaType(png), 'image/png')
})

test('sniffImageMediaType：JPEG 魔数', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  assert.equal(sniffImageMediaType(jpeg), 'image/jpeg')
})

test('sniffImageMediaType：GIF87a / GIF89a', () => {
  const gif87 = new Uint8Array([...new TextEncoder().encode('GIF87a'), 1, 2])
  const gif89 = new Uint8Array([...new TextEncoder().encode('GIF89a'), 1, 2])
  assert.equal(sniffImageMediaType(gif87), 'image/gif')
  assert.equal(sniffImageMediaType(gif89), 'image/gif')
})

test('sniffImageMediaType：WEBP（RIFF 容器 + 偏移 8 处 WEBP）', () => {
  const webp = new Uint8Array([
    ...new TextEncoder().encode('RIFF'),
    0x24, 0x00, 0x00, 0x00,
    ...new TextEncoder().encode('WEBP'),
    1, 2,
  ])
  assert.equal(sniffImageMediaType(webp), 'image/webp')
})

test('sniffImageMediaType：非图片字节与空输入返回 null', () => {
  assert.equal(sniffImageMediaType(new TextEncoder().encode('hello world')), null)
  assert.equal(sniffImageMediaType(new Uint8Array(0)), null)
  assert.equal(sniffImageMediaType(new Uint8Array([0x89])), null) // 头不完整
})

// ── 上传体校验 ──────────────────────────────────────────────────────────────

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')

test('validateAttachmentUpload：ok（image，带 name）', () => {
  const r = validateAttachmentUpload({ kind: 'image', data: PNG_B64, name: '截图.png' })
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.kind, 'image')
    assert.equal(r.name, '截图.png')
    assert.ok(r.data instanceof Uint8Array)
    assert.equal(r.data.length, 8)
  }
})

test('validateAttachmentUpload：ok（file，无 name）', () => {
  const r = validateAttachmentUpload({ kind: 'file', data: Buffer.from('txt').toString('base64') })
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.kind, 'file')
    assert.equal(r.name, undefined)
  }
})

test('validateAttachmentUpload：缺 kind / 非法 kind', () => {
  assert.equal(validateAttachmentUpload({ data: PNG_B64 }).ok, false)
  const bad = validateAttachmentUpload({ kind: 'video', data: PNG_B64 })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.code, 'invalid-kind')
})

test('validateAttachmentUpload：缺 data / 非法 base64', () => {
  const missing = validateAttachmentUpload({ kind: 'image' })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.code, 'invalid-data')
  const garbage = validateAttachmentUpload({ kind: 'image', data: '!!!not-base64!!!' })
  assert.equal(garbage.ok, false)
  if (!garbage.ok) assert.equal(garbage.code, 'invalid-data')
})

test('validateAttachmentUpload：超过字节上限拒绝', () => {
  // 11MB 的 'A' base64 → 解码后 ~8.25MB？不够 —— 直接构造超过 MAX_ATTACHMENT_BYTES 的串
  const oversize = 'A'.repeat(Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4)
  const r = validateAttachmentUpload({ kind: 'file', data: oversize })
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.code, 'attachment-too-large')
})

test('validateAttachmentUpload：name 过长拒绝', () => {
  const r = validateAttachmentUpload({ kind: 'file', data: PNG_B64, name: 'x'.repeat(MAX_ATTACHMENT_NAME + 1) })
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.code, 'invalid-name')
})

// ── prompt 引用块 ───────────────────────────────────────────────────────────

const IMG_REF = {
  attachmentId: 'sha256:c414cd0e204de974f73753c7e28d7638e7b3691bb8b1a2bab6b25bb7fed7ce77',
  mediaType: 'image/png',
  bytes: 70,
  width: 1,
  height: 1,
  name: 'probe-1x1.png',
}
const FILE_REF = { attachmentId: 'sha256:abc', name: 'notes.txt', bytes: 12 }

test('validateAttachmentRefs：缺省/空数组 = ok（无附件）', () => {
  assert.deepEqual(validateAttachmentRefs(undefined), { ok: true, refs: [] })
  assert.deepEqual(validateAttachmentRefs([]), { ok: true, refs: [] })
})

test('validateAttachmentRefs：image / file 引用映射为 prompt 块', () => {
  const r = validateAttachmentRefs([
    { kind: 'image', attachment: IMG_REF },
    { kind: 'file', attachment: FILE_REF },
  ])
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.deepEqual(r.refs[0], { type: 'image', attachment: IMG_REF })
    assert.deepEqual(r.refs[1], { type: 'file', attachment: FILE_REF })
  }
})

test('validateAttachmentRefs：非数组 / 超量 / 引用形状非法', () => {
  assert.equal(validateAttachmentRefs('x').ok, false)
  const many = validateAttachmentRefs(
    Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, () => ({ kind: 'image', attachment: IMG_REF })),
  )
  assert.equal(many.ok, false)
  if (!many.ok) assert.equal(many.code, 'too-many-attachments')
  const noId = validateAttachmentRefs([{ kind: 'image', attachment: { mediaType: 'image/png' } }])
  assert.equal(noId.ok, false)
  if (!noId.ok) assert.equal(noId.code, 'invalid-attachment-ref')
  const badKind = validateAttachmentRefs([{ kind: 'video', attachment: FILE_REF }])
  assert.equal(badKind.ok, false)
  if (!badKind.ok) assert.equal(badKind.code, 'invalid-attachment-ref')
})

// ── content 组装 ────────────────────────────────────────────────────────────

test('buildPromptContent：纯文本', () => {
  assert.deepEqual(buildPromptContent('你好', []), [{ type: 'text', text: '你好' }])
})

test('buildPromptContent：文本在前，附件块按序追加', () => {
  const blocks = buildPromptContent('看看这个', [
    { type: 'image', attachment: IMG_REF },
    { type: 'file', attachment: FILE_REF },
  ])
  assert.equal(blocks.length, 3)
  assert.deepEqual(blocks[0], { type: 'text', text: '看看这个' })
  assert.equal(blocks[1].type, 'image')
  assert.equal(blocks[2].type, 'file')
})

// ── 路径匹配 ────────────────────────────────────────────────────────────────

test('matchAttachmentsPath：匹配 /pet/v1/sessions/{id}/attachments 并解码', () => {
  assert.equal(matchAttachmentsPath('/pet/v1/sessions/session-1/attachments'), 'session-1')
  assert.equal(matchAttachmentsPath('/pet/v1/sessions/a%2Fb/attachments'), 'a/b')
})

test('matchAttachmentsPath：messages 路径与其它路径不误配', () => {
  assert.equal(matchAttachmentsPath('/pet/v1/sessions/session-1/messages'), null)
  assert.equal(matchAttachmentsPath('/pet/v1/sessions/session-1/attachments/extra'), null)
  assert.equal(matchAttachmentsPath('/pet/v1/health'), null)
})
