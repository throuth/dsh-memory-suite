# dsh-memory-reflection

记忆**信号采集**插件。只采集事实，不判断、不写入。

## 做什么

1. `turn/end`（completed）时把疑似偏好 / 边界 / 风格反馈 / 纠正的候选追加到 `candidates*.jsonl`。
2. `memory_pending` 回看最近的信号（默认 7 天、最多 10 条），只呈现原文与上下文。
3. 同一模式（同 kind + 归一化后精确相同）30 天内出现 ≥2 次时，在系统提示里放一行事实：
   `30 天内你第 N 次提到类似的话：「……」`
   - 出现一次即消费；同一模式 7 天内不再重复；
   - 每次展示追加一行到 `signals-shown.jsonl`，供度量触发命中率；
   - 本轮已经写过记忆（印象条目 `id:updatedAt` 清单或成长层文本与轮开始时的快照不同）就不再提。用内容快照而不是文件 mtime，避免设置页改名字/原则时误抑制提示。

## 不做什么

- 不写印象/人设：写入只走 `user_impression observe` / `persona_grow`。
- 不审批、不排队、不自动写入：没有 `memory_approve` / `memory_reject`。
- 不回写会话。

## 未接线模块（代码保留，未注册、未调用）

| 模块 | 状态 | 原因 |
|---|---|---|
| `lib/approve.js` | 未接线 | 审批队列已拆，写入判断回到模型 |
| `index.js` 里的 paused 读取 | 已删除 | paused 依附的 fingerprint 插件已从 profile 移除 |
| `memory-fingerprint` 插件 | 从 profile 移除 | 服务对象（自动写入）不存在了；代码与数据保留 |
| `user-impression` 的 `provide('userImpression')` | 未接线 | 只被 `approve.js` 使用，现无消费者 |

## 数据文件（`~/.dsh/memory-reflection/`）

| 文件 | 说明 |
|---|---|
| `candidates.jsonl`（按 1MB 分片） | 候选，只 append |
| `decisions.jsonl` | 历史审批记录，只 append（重置前产生，保留作审计） |
| `signals-shown.jsonl` | 信号展示记录，只 append |
| `state.json` | 重置前 fingerprint 联动用的 paused 状态，现已不读 |

## 测试

```powershell
npm test   # capture / signals / apply
```

## 安装

需要 DSH `0.2.1-rc.3` 或更高。

```powershell
git clone https://github.com/throuth/dsh-memory-suite.git
```

然后在 DSH 里安装，`target` 指向克隆目录下的 `dsh-memory-reflection`：

```text
plugin_manager install_bundle
  target: <克隆目录>\dsh-memory-reflection
```

数据写在 `~/.dsh/memory-reflection/`（可用 `DSH_MEMORY_REFLECTION_DIR` 覆盖），不在仓库里。
