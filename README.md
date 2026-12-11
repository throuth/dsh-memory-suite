# DSH 记忆系统

给 DSH（DeepSeek Harness）用的记忆插件集合。三个插件各管一层，一份 skill 说明怎么用。

## 三层

| 层 | 插件 | 回答的问题 | 数据 |
|---|---|---|---|
| 稳定自我 | [persona-card](dsh-persona-card/) | “我是谁、怎么说话、守住什么” | `~/.dsh/persona-card/persona.json` |
| 对象认知 | [user-impression](dsh-user-impression/) | “眼前这个人是什么样的” | `~/.dsh/user-impression/impression.json` |
| 信号采集 | [memory-reflection](dsh-memory-reflection/) | “哪些话反复出现、值得记” | `~/.dsh/memory-reflection/` |

过往记忆（日记/周记）由另一个插件负责，不在本仓库。

## 每轮发生什么

```
turn/start
  └─ reflection 拍记忆快照（印象条目 id:updatedAt、成长层文本）

系统提示组装
  ├─ persona-card（order=5）      稳定人设 + 成长层
  ├─ user-impression（order=65）  有效置信 ≥0.5 的印象
  └─ memory-reflection（order=66）有模式 30 天内 ≥2 次时，放一行事实

模型回复（可能写记忆）
  └─ user_impression / persona_grow

turn/end（completed）
  └─ reflection 粗筛用户消息，疑似偏好/边界落盘为候选（只落盘，不写记忆）
```

## 设计约束

这几条是刻意的，不是没做完：

1. **判断归模型，机器只做机械的事**。机器负责计数、预算、备份、回读、日志；写不写、写什么、合并哪几条，都由模型当场判断。
2. **不设审批队列，不自动写入**。曾经有过 `memory_approve` / `memory_reject` 和自动再确认，2026-12-11 全部拆除——真实数据显示它们的判据（逐字相等）在自然语言上几乎不会命中。
3. **写满就报错，不自动删**。成长层 700 / 1000 三段式，印象 30 条封顶；满了给错误和下一步，不静默挤掉最老的条目。
4. **信号只给事实，不给结论**。提示行是“30 天内你第 3 次提到类似的话”，不是“建议记录”。
5. **可回滚**。每次写入前备份、写入后回读比对，日志留来源。

## 安装

需要 DSH `0.2.1-rc.3` 或更高。

```powershell
git clone https://github.com/throuth/dsh-memory-suite.git
```

对每个插件目录执行一次：

```text
plugin_manager install_bundle
  target: <克隆目录>/dsh-persona-card
```

三个都装完后确认 profile 的 `dsh.profile.bundles` 里都有，再重启。

## 测试

各插件独立：

```powershell
cd dsh-persona-card;      npm test
cd dsh-user-impression;   npm test
cd dsh-memory-reflection; npm test
```

全部是离线自测，不联网、不读写真实数据目录。

## 配套 skill

[memory-hygiene](https://github.com/throuth/memory-hygiene) — 什么时候写、写到哪里、写满了怎么办。装到 `~/.dsh/skills/memory-hygiene`，跨这三个插件通用。
