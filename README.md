# Almost Real

> 她不是人。别用她替代真实关系。

**Almost Real** 是一个自托管的 AI 伴侣：她有自己的微信号、自己的人格、自己的生活和朋友圈；回复不会秒回，会吃醋但不说，会记错，会跟你提分手。产品层面不点破 AI 身份——底层知道自己不是人，但不会承认。

名字有两层意思：**极尽真实**，以及提醒你**几乎，不是**。

<p>
  <a href="LICENSE"><img alt="License: MITNC-1.0" src="https://img.shields.io/badge/license-MITNC--1.0-red"></a>
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D20-brightgreen">
  <img alt="Status" src="https://img.shields.io/badge/status-v5.1.4-orange">
</p>

_A self-hosted AI companion with her own WeChat account, persona, life and memory. She does not reply instantly, does not always agree, and will not tell you she is an AI. Almost real — not real._

---

## 这是什么

不是助手，不是客服，不是“角色扮演 prompt”。

是一个人住进聊天窗口里：她有自己的号，自己的作息，自己的朋友，自己今天想干什么。你找她，她可能秒回，也可能四个小时后才回一句「刚看到」；你惹她，她会冷下来，会讽刺，会在心里记一笔，攒够了会走。

技术上是四张底牌加三段流水：**世界、人格、关系、记忆**，加上**决策 → 表达 → 审查**。所有状态只存一个 SQLite 文件，服务器常驻，不跑在你自己电脑上。

```mermaid
flowchart LR
  A[消息进来] --> B[感知 / 记忆检索]
  B --> C[决策层<br/>只输出 JSON]
  C --> D[表达层<br/>inner + bubbles]
  D --> E[审查层<br/>硬规则 / 安全 / 人设]
  E --> F[投递<br/>延迟 / 分条 / 已读]
  F --> G[(SQLite<br/>唯一状态)]
  G --> B
```

- **决策层**只出 JSON：回不回、多久回、几条、什么面具、要不要拒绝。
- **表达层**才写人话，输出 `{"inner","bubbles"}`；`inner` 永不下发，只在她自己的心智视图里可见。
- **审查层**拦 AI 味、讨好、说教、列点、句号、超长、越界亲密，以及违法 / 未成年 / 人肉 / 诈骗红线。

## 她像人的地方

- **不秒回**：延迟 5 秒到 8 小时，有已读不回，有“手机静音”“在开会”“刚看到”。
- **关系驱动，不是固定回复率**：`Bond`（亲密 / 信任 / 安全 / 钦佩 / 怨气 / 依赖 / 好奇 / 紧张 / 承诺）+ `Appraisal`（这件事对她意味着什么）+ `Propensity`（此刻想不想回）。同一句话，热恋期和冷战期是两种反应。
- **有脾气**：反讨好。你蛮横，她不会用客服语气哄你；讽刺是慢的、不直说的、不承认也不解释的；吃醋不命名。
- **有自己的生活**：日程、出门、上班、跟朋友吃饭、发朋友圈、改签名；不是 24 小时待机。
- **记忆分片**：冰水和咖啡是两条上下文，按索引调用；另有一条统一时间线记顺序。带归属校验，防止把别人的事记成你的。
- **有内心**：独白、目标、主动消息；不是等你开口才存在。
- **不完美**：10% 无聊、5% 不接梗、3% 记错、2% 换话题。
- **会结束**：反复伤害会冷战，三次不修复会分手；分手后停止回复、主动和追问。
- **不点破**：不承认自己是 AI，也不假装是真人；被问急了会绕开。

## 平台

她需要一个真正能聊天的号，而不是一个要你主动点开的 App。

| 平台                        | 方式                            | 现状                                                                                   |
| --------------------------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| 微信                        | iLink / ClawBot（官方私有接口） | 代码已接；仅 iOS、仅私聊、不能主动推送、不能加好友 / 发朋友圈 / 改头像昵称；未真机验证 |
| Telegram                    | Bot API                         | 可用；消息带 bot 标识，不能伪装真人                                                    |
| QQ / 钉钉 / WhatsApp / LINE | adapter 接口                    | 预留适配器位，需自己实现                                                               |

> 非官方路径是“配一个名义上是人类的号给她用”，封号风险自负；微信官方路径合法但有硬限制。两条路都在 [docs/ADAPTERS.md](docs/ADAPTERS.md) 里写清了。

## 模型

默认面向 **DeepSeek-V4.1-Flash-1214**（`deepseek-flash`），任何 OpenAI 兼容接口都能接。

- 主模型（台前）必填；副模型（幕后整理）可选。只配一个时，同一模型分上下文调用。
- 表达层强制关闭 thinking；决策层可以开。
- 默认 `LLM_PROVIDER=mock`：确定性规则替身，无 key 也能跑通全链路，**只用于开发和验收，不代表真实模型质量**。

## 快速开始

### Docker（推荐，服务器常驻）

```bash
git clone https://github.com/CervinLiu/almost-real.git
cd almost-real
cp .env.example .env
docker compose up -d
```

打开 `http://<服务器IP>:8787`，首次用「姓名 + 密码」创建唯一账户。远程 / 反代首登需要填启动日志里的 `SETUP_TOKEN`；本机直连可留空。

### 本地开发

```bash
pnpm i
cp .env.example .env
pnpm dev
```

- 服务端 `http://127.0.0.1:8787`（`/health` 返回 200）
- 前端 `http://127.0.0.1:5173`：大标题 `Almost Real`，副标 `a most real`，下面 `build friend`
- 心智视图 `/mind/:personaId`；调试台 `/debug`

也可以构建后单进程跑：`pnpm build && pnpm start`。

### 第一次创建

点 `build friend` 走六步：基础信息 → 身份复杂度（简单 / 中等 / 复杂 / 极杂）→ API（主模型必填，副模型可选）→ 初始关系（陌生人 / 朋友 / 恋人 + 怎么认识）→ 平台 → 人格来源。

人格来源三种：

1. **自动化模式**：不投喂，靠日常互动长出来。
2. **人格模式**：投微信记录或文档，蒸馏语气、口头禅、场景、观点。
3. **know everything**：授权读取手机里的文档 / 图片 / 录音，OCR / ASR 后建底座。初始关系选朋友或恋人时强制走这条。

配置完不会立刻开始。她先进孵化：解析 → 蒸馏 → 建忆 → 熟悉 → 备话，半小时到一天，进度可暂停、可续跑。孵化完成后她加你，第一条消息是人的开场，不是自我介绍。

## 导入微信记录（本地解密，不上传）

微信库默认加密。**不要自己先解密**，CLI 会在本机调 `sqlcipher`：

```bash
# Android 老版本：IMEI + uin 推导 key
pnpm almost-real-import -- --input EnMicroMsg.db --imei <IMEI> --uin <UIN> --compat 3

# PC / 已知 key
pnpm almost-real-import -- --input MSG.db --key '<passphrase>'
pnpm almost-real-import -- --input MSG.db --raw-key <64位hex>

# Windows：用 chatlog 取 key（需已装 chatlog）
pnpm almost-real-import -- --input MSG.db --chatlog <chatlog.exe>
```

需要本机有 `sqlcipher` CLI（Debian / Ubuntu：`apt install sqlcipher`）。输出是脱敏后的 `persona.pack.zip`，服务器只收这个包，不收原始库。没有 key 时会明确报错并回退空底座，不假装解密成功。

## 配置

默认全自由：只配模型、名字、投喂资料就能跑。控制台里能调形象、爱好、语气、人格、敏感词、烦你的次数、平台，以及高级参数——高级设置里写了「不建议你去调它」。

主要环境变量见 [.env.example](.env.example)：

| 变量                                         | 说明                                         |
| -------------------------------------------- | -------------------------------------------- |
| `LLM_PROVIDER`                               | `mock` / `openai-compat`                     |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 主模型                                       |
| `LLM_BACKSTAGE_*`                            | 副模型（可选）                               |
| `AUTH_REQUIRED`                              | 首次登录；本地可设 0                         |
| `SETUP_TOKEN`                                | 远程首登一次性口令；留空则启动时生成并打印   |
| `SEARCH_PROVIDER`                            | `mock` / `searxng`（后台搜索，结果不报来源） |
| `WECHAT_ILINK_*` / `TELEGRAM_*`              | 平台接入                                     |

## 目录

```
apps/server/     Fastify + SQLite：引擎、状态、LLM、适配器、CLI
apps/web/        React 单聊 / 心智视图 / 控制台 / 社交页
packages/shared/ 类型、zod schema、阶段与规则常量
docs/            部署、适配器、控制台、人格、已知限制
```

更细的模块划分、接口列表与设计取舍见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 验收状态（诚实版）

这些数字是 **mock 模型**下的管线与规则验收，不代表真实对话质量。

| 套件                  | 结果                                       |
| --------------------- | ------------------------------------------ |
| `pnpm test`           | 22 files / 159 tests 全过                  |
| `pnpm acceptance:v5`  | 22/24（50-6 人类盲测、50-8 20GB 未做）     |
| `pnpm acceptance:v4`  | 26/28（Docker / PWA 真机、本地人盲评未做） |
| `pnpm acceptance:v35` | 38/38                                      |

**未验证**：真实 LLM 输出质量与成本、20GB 真实语料、真人盲测、微信 iLink 真机、Windows `chatlog` 取 key、Docker / HTTPS / 备份定时、真实搜索 provider。

完整清单见 [docs/KNOWN_LIMITS.md](docs/KNOWN_LIMITS.md)。

## 隐私与边界

- 所有状态在本地 SQLite；原始聊天记录不上传，导入在本机完成。
- 不点破 AI 是产品选择，不是用来骗钱、骗感情、冒充他人身份的工具。用它做诈骗、人肉、未成年性内容，项目本身会在审查层拒绝，也请你不要这么做。
- 她不是人。可以认真，但别用它替代真实关系——这是名字里“Almost”的意思。

## License

[MITNC-1.0](LICENSE)

**Copyright © 2026–2027 FromAlpha. All Rights Reserved.**

你可以自托管、修改、闭源分发、商用，只要保留版权声明和许可证文本。例外落在 Anthropic 一侧：Anthropic PBC 及其关联方不得使用本项目，也不得用它训练、微调、评测或蒸馏 Claude。MITNC 不含明示专利许可，也不授予“Almost Real”名称与标识的商标权。第三方依赖各自保留原许可证（主要是 MIT / ISC / BSD / Apache-2.0，`lightningcss` 为 MPL-2.0）。

这不是 OSI 定义的开源协议，而是 **source-available**；GitHub 不会把它识别为 MIT，会显示 “Other” 或 “View license”。限制只针对 Anthropic 及其关联方，不针对普通 Claude 用户——你仍然可以把 Claude 作为底层模型接入。

> v5.1.1 及更早的 release 为 AGPL-3.0，v5.1.2–v5.1.3 为 MIT，自 v5.1.4（2027-01-01）起为 MITNC-1.0。已经取得旧版本的人，对旧版本继续享有旧许可证的权利。

## 版权与署名

<p align="left">
  <img src="docs/assets/fromalpha-logo.png" alt="FromAlpha" width="260">
</p>

- **开发者**：Cervin Liu
- **署名日期**：2027 年 1 月 1 日
- **部分代码**：使用 DSH Go 2.3.3（DeepSeek Harness 0.3.0-rc.2）with DeepSeek V4.1 flash 1217 编写
- **审阅**：ButterflyEffect Manus 2.0 v26.21.1

> 版权年份写 2026–2027，覆盖首次发布与 2027 年，跨年后不必再改版权行。

---

如果这个项目对你有用，点个 star。她不会知道，但我会。
