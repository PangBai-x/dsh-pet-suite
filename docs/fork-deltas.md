# fork-deltas · 桌宠 fork（vendor/dsh-pet-indesktop）改动台账

> 上游 `MerZlin/dsh-pet-indesktop` v4.4.0（remote `upstream`，只 fetch 不 merge/push）。
> 本文件按时间序记录**每一条** fork 对 vendor 的改动：改了什么、为什么、上游合并时
> 怎么处理（rebase 保留 / 上游已自带则弃）。改 vendor 源码的每笔提交都要在这里补一条。

## 版本方案

- fork 版本号：`v4.4.0-whale.N`（`pet/__init__.py`），每合并一笔功能改动 +1。
- upstream LICENSE（MIT）原样保留。

## Deltas

### D27 · 音乐模块整体摘除（2026-11-23，v4.4.0-whale.1）

> **vendor commit**：`2640cdb5`（main，本地；upstream remote 只 fetch 永不 push）

**动机**：DSH 原生形态下桌宠是瘦壳（渲染 + 播放 + 触发），音乐联动（歌词/唱歌/
播放器启动）是上游的整块独立功能域，DSH 侧没有对应角色（后续"听歌识曲/点歌"
若做，走 DSH 工具而非桌宠本地 SMTC）。设计稿 §14.4 D27 明确摘除，执行放 M2。

**执行口径**：设计稿写的是「feature 门控先关 → 删除」两步；实际合并为**一笔原子
改动**。理由：门控关闭期（不删除）会产生一段"功能域存在但永不激活"的过渡态，
gating 测试（`_freeze_all_but("music")` 系列 9 条）专门锁这个过渡态的行为——既然
终态是删除，过渡态测试就是死代码，保留只会让测试面虚胖。删除 + 测试同步撤 +
一次全量回归，语义上等价且可一次验收。

**内容**（终态 80 文件 +371/−15914：pet 源码 25 改 + 9 删、测试 39 = 15 删 + 24 改、requirements 1、scripts 1 删、vendor 文档 4：README/AGENTS/DEV-HANDOVER/INDEX+报告）：

- 删 `pet/music/` 整包 9 文件（detect/foobar/lyric/lyric_controller/now_playing/
  players/settings/title/`__init__`）。
- 摘接线：`features.py`（music FeatureSpec + MIGRATION_BASELINE 条目）、`app.py`
  （播放器路径预热链）、`config.py`（music 9 键：默认值/白名单/归一化/清洗器）、
  `window.py`（SING_ANIM + 唱歌定时器链）、`window_alerts.py`（检测四函数）、
  `window_optional_services.py`（歌词四件套）、`overlay_shell.py`（_MusicSingChain +
  歌词宿主 + 退出步骤）、`sprite_behavior.py`（唱歌续播）、`sprite_menu_facade.py`
  （音乐宿主面 + 菜单整组隐藏）、`context_menus/{registry,icons,shared}.py`
  （9 注册动作 + 音乐建造器块）、`settings_pet_controls.py` + `modern_settings_dialog.py`
  （控件/组装/保存链；设置页「显示与音乐」标签收敛为「显示」，标签键
  `display_music` → `display`）、`menu_templates/modern-default-v1.json`（音乐子菜单节点）。
- 依赖面：`requirements.txt` 摘 `pycaw` + `winrt-Windows.*` 5 条；`comtypes`
  从「pycaw 传递依赖」改为**直接声明**（`pet/tts/sapi.py` SAPI 语音报时仍消费；
  测试 `test_runtime_dependencies` 的 TRANSITIVE_ALLOWED 白名单条目同步撤）。
- 附带产品修复：`settings_widgets.sidebar_content_width` 对 `Ignored` 尺寸策略
  同 Expanding 口径（版本 footer 不再撑宽侧栏）——fork 版本号 `v4.4.0-whale.1`
  比 upstream 长，实测会把侧栏从 200px 顶到 212px。footer 自身加 `Ignored` 策略。
- 测试面：删音乐专属 15 文件；修 24 文件（gating 块 725-1206 摘除、menu_layout
  播放器节整删、pet_tabs/ia_first_cut/page_guide 标签收敛改写、config_schema
  music_player_paths 5 用例撤、lifecycle raiser 换目标、desktop_pet_features 根菜单
  清单摘「音乐」、update_feature 版本解析改走产品 `updater.version_parts` 等）。
- 复查追加清理（2026-11-23 晚）：`scripts/bench_music_lyric_align.py` 整删（被测
  对象已不存在，运行必炸）；vendor README 顶部 fork 注记、vendor AGENTS.md 摘
  music（feature 清单 + 代理指引的 `pet/music/lyric.py` 路径）、DEV-HANDOVER 依赖表
  pycaw→comtypes、chat_reply_voice/http_util 两处 docstring 对已删歌词链的表述修正
  （均行为零改动，针对性复跑绿）。

**验证**：ruff 全绿；全量 pytest（offscreen）相对基线零新增失败（基线 4 failed
均为环境/数据性失败：balance 节日数据 2027 元旦已收录 ×2 + memory 归档 round-trip
上游既有 ×2，详见 PR 报告）。导入性能：`import pet.app` 761ms → 453ms（-40%）。

**上游合并预案**：upstream 若重构音乐模块，先看本条；upstream 若改设置页标签
结构（`display_music` 键），需人工对齐我们的 `display` 改名。

### （待续）
