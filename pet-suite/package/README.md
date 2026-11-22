# dsh-pet-suite（core row，M1）

鲸鱼娘 × DSH 多通道组合包。本包 M1 交付 **core row**（根行）：会话映射、人格档（D22）、
档级模型绑定（D20）、记忆分区、管理员命令、`/pet/v1` API。tts/qq/live 子行随 M4/M5/M6
以子路径导出（`./tts` `./qq` `./live`，当前为显式"未实现"桩）。

设计权威：[docs/DSH原生人格与多通道-设计稿-v1.0.md](../../docs/DSH原生人格与多通道-设计稿-v1.0.md)；
开发入口：[docs/DEVELOPMENT.md](../../docs/DEVELOPMENT.md)（§8 有 M1 平台事实 10 条，改代码前必读）。

## 数据面（单一真源）

| 文件 | 内容 |
|---|---|
| `$DSH_HOME/pet-suite/pet-data.json` | 档/卡/入口绑定/会话映射/频次/审计（单文档 JSON，原子写，version=1） |
| `$DSH_HOME/pet-suite/memory/slot-<id>.mem.json` | L2 日摘要 / L3 长期事实（按档分区；M1.5 蒸馏 job 才写入） |

入口绑定/档/卡**不进 config**——config（设置卡）只有链与白名单等部署面键。

## 配置（设置卡 schema，src/config.ts）

`workspacePath`（会话归属+沙箱边界，空 = 拒绝建会话）、`agentPreset`、`toolWhitelist`
（出厂 memory/attachment/todo，红线 5）、`chatChain`（D20 链首 = 回退默认）、`sttChain`（M3）、
`channelDefaults`（§9.4 矩阵，M5 消费）、`localToken`（D14 token 门，空 = 同机开放）。

## 管理命令（DSH 命令名只收小写 ASCII，中文 UX 走子命令——设计稿 §9.3 修订）

```
/pet 角色 [列表|卡名]        同档轻切换人设（记忆不动）
/pet 档位 [列表|档名|临时 <名>|回|新建 <名>|删除 <名>]
/pet 记忆 [状态|清空]        清空需二次确认（确认码 60s）
/pet 状态                    当前档/人设/模型/能力开关
（ASCII 快捷：/pet-role /pet-slot /pet-memory /pet-status）
```

## /pet/v1 API（契约见设计稿 §5）

M1 已交付：`GET health`（免鉴权）、`GET card`、`POST sessions`（(入口,档)→持久会话，
未绑定档 = 409 SLOT_NOT_CONFIGURED）、`GET sessions/{id}/messages`（倒序游标分页）、
`GET sessions`（映射总览）。调试面（非契约）：`GET debug/bindings`、`POST debug/model`。
鉴权：`config.localToken` 非空时校验 `authorization: Bearer`。

## M1 实测记录（2026-11-23，standalone 宿主 + Web GUI）

- 建会话 201 + 幂等复用；未绑定入口 409；health `coreReady:true`
- 人格注入：提示词内 `【当前人格】` 原文实证（会话日志 SEQ12），回复入戏
- 粘性换档：切换卡留痕 + 状态卡跟随；删档级联（会话映射/频次/绑定）+ 确认码流程
- D20：档绑模型 → `model/selection` 事件 + 下一轮 request header 换模型（SEQ146）；
  档无绑定 → 链首回退（SEQ159 selection，SEQ172 header 回 glm）
- 单测 33/33：`node --test pet-suite/test/`（model/store/slots/memory/wire/commands）

## 已知限制（M1）

- L2/L3 记忆只读（蒸馏写入 = M1.5）；设置页 UI 未做（M1.5，当前命令 + debug API 可配）
- TTS 绑定（D20 数据面已就位）live 验测随 M4（tts row 落地才有真实链路）
- 删档清映射/频次/绑定/档记忆；**DSH 会话日志暂保留在工作区**（会话清理随 M2 接入）
- `tools.restrict` 的 allowlist 需工具真实存在于 agent（未知名会 throw，已显式日志）
- 模型绑定切换下一轮生效（宿主语义：本轮 header 在 pre-step 前已定）
- provider 侧模型不存在时上游 404（如 apiling key 组无 deepseek-v4.1-flash-1017），显式报错卡
