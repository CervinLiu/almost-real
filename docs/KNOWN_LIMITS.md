# 已知限制

这份清单按“会不会影响你对项目的判断”排序。没验证的事写“未验证”，不写“已完成”。

## 没有验证的

1. **真实 LLM**：所有对话类验收都在 `LLM_PROVIDER=mock` 下完成。真实 DeepSeek 的输出质量、延迟、成本、审查遵循度未测；`pnpm acceptance:real` 已提供，但没有 key 时是 `NOT RUN`。
2. **20GB 语料**：本机只有约 16GB 磁盘，没造 20GB。1GB 流式 worker 跑过（峰值 RSS 331MB、暂停/续跑通过），`almost-real-import` 是流式实现，但 20GB 真实文件未跑。
3. **真人盲评**：v3.0 的 40 条盲测、v4 的本地人盲评、v5 的底座盲测都没做；套件已生成，不伪造结果。
4. **微信真机**：iLink / ClawBot 未用真实账号验证；仅 iOS、仅私聊、不能主动推送等限制写在 `docs/ADAPTERS.md`。Telegram Bot 带 bot 标识，不能伪装真人。
5. **Windows 取 key**：`--chatlog <chatlog.exe>` 的代码路径在，但没在 Windows 上跑过；PC 内存取 key 不内置；iOS 取 key 不内置。
6. **Docker / PWA / HTTPS / 备份定时**：Dockerfile 和 compose 已提供，本机没有 Docker，未真机启动；PWA 产物存在，未装到桌面验证。
7. **真实搜索 provider**：默认 `SEARCH_PROVIDER=mock`，可离线复现；`searxng` 需要外部 `SEARCH_BASE_URL`，未真实联网验证。

## 功能缺口

- **社交**：联系人聊天已走表达层，有独立 Bond 和面具；但其他 agent 之间的互动、真实 human adapter、完整时间分配没做。
- **claims / 撒谎**：是启发式，只在“昨晚/昨天/去哪/跟谁/为什么没回”等问句里生成小谎；真实模型自由撒谎、圆谎未验证。
- **分手**：会自动改签名、发一条难过朋友圈；不拉黑，修复后不自动恢复签名，`breakup` 不是时间可逆状态。
- **偏见**：`source=bias` 的观点是固定两条（男人 / 外地人），事件只微调 Bond，审查层不纠正偏见。
- **控制台**：v5 的 Bond / Appraisal / Propensity / Goals / inner chain / Claims / Crisis / Flaws 在 MindPage 和 `/social` 可见；旧 V4Home / ConsolePage 没加专门的 v5 面板。控制台 goals 只列 `source='console'`，v5 自主目标不能在那里改。
- **昵称**：能自己改签名，不能自己改昵称；`deviceAgent.updateProfile` 是 mock。
- **旧身份**：v3 身份不启用 v5 行为；事件内心只在开启 v4 的身份上跑。分手状态机已不依赖 v4 开关。
- **延迟上限**：非 v4 路径仍被 6 小时钳制，和“5 秒–8 小时”不完全一致。
- **倾向敏感度**：高 Bond 下正向 0.97、被羞辱 0.949，差 0.021，对事件的敏感度偏小。

## 工程与合规

- 认证只有“姓名 + 密码 + 首登 SETUP_TOKEN”，没有内置 HTTPS；远程部署请放反向代理后面。
- 单机 SQLite（WAL），不支持多实例；所有时间按 `Asia/Shanghai`。
- 多用户隔离没做：`base_style` 是全局 prior，适合单用户本地部署。
- 旧 v3 创建入口默认 410（`ALLOW_LEGACY_CREATE=1` 才开）；`/api/onboarding/complete` 是强制 v4 桥接，不是 404。
- 新增表没有 `ON DELETE CASCADE`，删除 persona 的级联清理没做。

## 产品边界

- 不点破 AI 是产品选择，不是技术欺骗。不要用它冒充真实的人、骗钱、骗感情。
- 违法 / 未成年 / 人肉 / 诈骗 / 暴力内容会在审查层被拒绝；这条对主人和联系人都生效。
- 她不是人。可以认真，但别用它替代真实关系。
