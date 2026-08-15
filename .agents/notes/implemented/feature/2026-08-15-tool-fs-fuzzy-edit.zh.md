# Agent Note: 带自动消歧的模糊编辑回退

Status: implemented

[English](2026-08-15-tool-fs-fuzzy-edit.md) | 中文

> `edit` 工具的默认行为不变：除非设置 `replace_all`，否则仍然要求字面唯一匹配。本说明是在该契约之上的功能扩展，受可选的 `fuzzy` 参数门控。

## Problem

`edit` 工具会对两类常见的模型输入报出模糊的错误：

1. 字面 `old_string` 不存在，因为模型复现目标文本时有细微差异——行首行尾空白、内部空白折叠或展开、缩进不同、转义 `\n` 而非真实换行。提供方抛出 `FS_EDIT_NOT_FOUND`，模型必须重新读取再猜。
2. 字面 `old_string` 在 `replace_all` 未设置时匹配多次。提供方抛出 `FS_AMBIGUOUS_EDIT`（`old_string matched N times`），却不说明匹配在**哪里**，模型难以缩小搜索范围。

这两种失败都会导致低效的 read → retry 循环，而且在歧义场景下无法给出可定位的指引。

## Decision

`applyEditTool` 增加可选参数 `fuzzy: boolean`（默认 `false`）。当字面 `editText` 调用抛出异常且设置了 `fuzzy` 时，工具重新读取文件，运行纯模糊引擎（`fuzzy.ts`），按顺序尝试七种渐进宽松的策略——`line_trimmed`、`whitespace_normalized`、`indentation_flexible`、`escape_normalized`、`trimmed_boundary`、`block_anchor`、`context_aware`。第一个产出恰好一个候选（或 `replace_all` 下任意候选）的策略胜出；工具随后用匹配到的真实字符串重新调用 `editText`。

重试仍走提供方的原子 `editText`，并且在重试前通过同一个 `fs/edit-intent` waterfall 重新解析观察策略槽位，因此 sandbox、approval、observation 保障不变。模糊匹配只是放宽字面搜索；从不绕过安全。

### 多匹配自动消歧

当某策略产出多个匹配时，`autoDisambiguate` 每次向匹配块外（前、后各）扩展一行，直到只剩一处出现，并用这段唯一扩展文本重试。这解决常见的"同一行出现在多个函数里"的情况，而无需猜测。

当无法扩展时——唯一情况是单行内容，其中每个行级匹配都是某行的子串、且没有相邻行可加——工具抛出 `FS_AMBIGUOUS_EDIT`，并把每个匹配位置（行号 + 裁剪后的片段）附加到错误消息里，以便模型提供更具体的 `old_string`。

### 安全控制

- `fuzzy` 默认 `false`；既有调用方的官方行为不变。
- 工具不会在自动扩展路径之外静默选取多个匹配之一；扩展结果是针对整个文件验证过的**唯一**字符串后才重试。
- `replace_all` 与之前完全一致：任意非零数量都被接受并统一替换。

## Alternatives considered

**每次歧义都自动扩展，即使未设置 `fuzzy`** —— 拒绝。这会改变默认契约，并可能掩盖模型真正错误的 `old_string`，此时应当告诉模型去修正。

**消歧失败时选取第一个匹配** —— 拒绝。这不安全：静默替换多个相同出现之一很少是调用方的本意，而且没有可信的排序依据。

**只报告匹配位置，从不自动扩展** —— 折衷方案被采纳为实现的混合体：单行内容没有可扩展的行，退化为位置报告；但多行歧义通常存在可安全解析的唯一邻近块。

## Consequences

`edit` 工具接受 `fuzzy` 标志：遇到字面失败时，可能针对宽松匹配或自动扩展后的字符串重试。额外的 `readText` 与第二次 `editText` 都只在字面失败且 `fuzzy: true` 时发生，因此默认调用方不会看到额外的 I/O。模糊引擎是独立纯模块，自带 39 个单测；`tools.spec.ts` 中的共享假提供方现在模拟真实提供方的 `FS_EDIT_NOT_FOUND` / `FS_AMBIGUOUS_EDIT` 语义，从而端到端单测回退路径。

`fuzzy.ts` 与 `edit.ts` 保持每文件 100% 覆盖率；真正不可达的防御分支按质量门禁规范带有说明理由的 `/* v8 ignore … */` 注释。

## Verification

`fuzzy.spec.ts` 单测套件覆盖每个策略的 happy path 与边界情况（尾换行搜索、文件中段块、全空白搜索、未知转义、相近而不等的行、单行消歧失败），以及 `replace_all`。`tools.spec.ts` 集成测试通过假提供方驱动工具端到端：模糊未命中、成功的宽松重试、以及暴露所有匹配位置的单行歧义失败。`pnpm run test -- packages/fs/tool-fs`、`typecheck`、`lint`、`doc-sync` 全部通过；整个 `fs/tool-fs/src` 包满足每文件 100% 覆盖率门禁。
