# 架构

单实例、单用户、服务器常驻。一个 SQLite 文件是唯一状态；进程重启不丢关系、记忆和未投递的消息。

## 三段流水

```
消息进来
  → 感知（perceive）：问题/兴趣/地域/纠正/禁忌/敏感词
  → 记忆检索（retrieval）：L0 最近 40 条 + L1 分片 top 3 + L2 卡片
  → 决策（decide）：只输出 JSON（回不回、延迟、条数、面具、意图、是否拒绝）
  → 表达（express）：写人话，输出 {"inner","bubbles"}；关闭 thinking
  → 审查（review）：硬规则 + 软规则 + 可选模型审查
  → 投递（deliver）：延迟、分条、已读、SSE
```

关键约束：

- 决策层看不到表达层的措辞，表达层看不到决策层的推理；`inner` 永不下发。
- 审查命中硬规则会重写一次；仍失败发最短安全句。安全红线直接替换为固定拒绝句，不重试后照发。
- 所有状态读写同一份 SQLite；没有内存里的“会话状态”。

## 模块

```
apps/server/src/
  engine/    tick perceive decide express review deliver runtime
  state/     life mood relation memory interest(growth) retrieval
  persona/   card region lexicon mask stage
  v5/        context store model inner social baseStyle deviceAgent search
  distill/   parse anonymize classify pipeline（流式人格蒸馏）
  llm/       client（OpenAI 兼容 + 记账） mock prompts
  adapters/  telegram wechat(local/composite)
  debug/     inspector replay ooc
  db/        schema migrate seed
  cli/       seed distill acceptance acceptanceV5 importWechat
  routes/    chat console v5 debug
apps/web/src/  单聊 / 心智视图 / 控制台 / 社交页
packages/shared/src/  types schemas constants
```

## 上下文分层

宪法 → 紧凑人物卡 → 阶段/双面参数 → 存在（她此刻在干什么）→ 关系 → 地域 → 兴趣 → L0 最近 40 条 → L1 分片 top 3 → 风格库 3–5 条 few-shot → 调校。

- 预览里的 token 按实际 system/user 计数。
- 长会话按预算裁剪 L0；L1 只给标题和摘要，不整段灌。
- `inner`、system prompt、决策 JSON 都不进前端 / SSE / DB / 日志。

## 关系动力学

`Bond { intimacy, trust, security, admiration, resentment, dependence, curiosity, tension, commitment }`

`Appraisal { desirability, fairness, agency, certainty, urgency, relevance }` → 事件类型与 Bond 增量。

`Propensity` = 此刻想不想回，由 Bond + Appraisal + 目标 + 情绪算出来。没有固定 replyRate / replyCycle；阶段 0–5 只作 UI 和冷启动 prior（前 3 天或 <50 条）。

延迟 5 秒–8 小时；睡眠窗顺延到醒来后的 `phone_check`；已读发生在下一次 `phone_check`。

## 记忆

- **L0**：统一时间线，最近 6 小时 / 40 轮，带情绪和话题。
- **L1**：主题分片。冰水和咖啡是两片，按实体 + FTS5（bigram/trigram）+ 时间衰减检索 top 3；封片六信号；一天最多 8 片。
- **L2**：长期卡，importance < 0.3 七天后 fuzzy。
- **归属校验**：三道，防止把别人的事记成你的。

## 审查

硬规则：自曝、命名情绪、助手腔、科普腔、长度（单条 >40 字 / 总条数 >5）、句号/分号/括号动作、装饰、客服尾、软化、越界亲密、列点、Markdown、安全红线。

软规则：25 字软目标、语气词堆叠、过度安慰等，用于统计和第二轮改写。

安全红线：配方 / 操作步骤 / 地址 / 金额 / 未成年性内容 / 暴力 / 诈骗；主人通道和联系人通道都过同一层。

## 适配器

`Adapter` 只负责收发，不写人格、不碰状态机。

- `telegram`：Bot API，带 bot 标识，不能伪装真人。
- `wechat`：iLink / ClawBot，仅 iOS、仅私聊、不能主动推送；Device Agent 只做单次动作，拒绝批量，封号停发不重试。
- `local`：本地调试。

平台能力矩阵与风险见 [ADAPTERS.md](ADAPTERS.md)。

## 命令

```bash
pnpm dev                 # server :8787 + web :5173
pnpm build && pnpm start # 单进程
pnpm test                # 159 tests
pnpm acceptance:v5       # 22/24（50-6 盲测、50-8 20GB 未做）
pnpm acceptance:v4       # 26/28（Docker、盲评未做）
pnpm acceptance:v35      # 38/38
pnpm almost-real-import -- --input <db> --imei <IMEI> --uin <UIN>
pnpm distill --input <MSG.db> --me <id> --her <id> --out ./data/distill
pnpm load:20gb           # LOAD_GB=1 可冒烟
```

## 接口

`POST /api/chat/send` · `GET /api/chat/stream`（SSE）· `GET /api/state` · `POST /api/debug/tick` · `GET/POST /api/debug/ooc` · `POST /api/debug/replay` · `GET /api/debug/cost` · `GET /api/debug/persona` · `POST /api/debug/stage` · `POST /api/admin/distill` · `GET /api/posts` · `GET /health`。

v5 另有一组 `/api/v5/*`：contacts、posts、profile、device-agent、base-style/import、claims、crisis、mind。

## 数据库

SQLite（WAL）。迁移在 `db/migrate.ts`，可重跑。核心表：personas、messages、deliveries、relations、bonds、appraisals、topic_shards、memory_cards、inner_monologue、goals、opinions、claims、red_lines、wounds、relationship_crisis、contacts、contact_messages、contact_masks、base_style、llm_calls、config_versions、prompt_versions。

备份：`pnpm backup`；恢复：先停服务，`pnpm restore -- ./data/backups/<file>.sqlite`。
