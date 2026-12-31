# 适配器说明

适配器只负责收发（`send` / `typing` / `markRead`），**不写人格、不改 engine**。engine/state/persona/llm 中没有任何具体 adapter 的 import（`pnpm acceptance` 与 `test/adapters.test.ts` 会检查）。

## 接口

```ts
interface Adapter {
  name: string;
  send(bubble: { messageId; index; total; text; at; role }): Promise<void> | void;
  typing?(on: boolean): Promise<void> | void;
  markRead?(messageId: string, readAt: number): Promise<void> | void;
  start?(): Promise<void> | void;
  stop?(): Promise<void> | void;
}
```

本地 Web 通过 `EventBus` 推 SSE（`engine/events.ts`），不依赖任何 adapter；外部通道用 `CompositeAdapter` 组合，入口在 `src/index.ts` 按环境变量启用。

## Telegram Bot

- 配置：`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`。
- `getUpdates` 长轮询收消息，`sendMessage` 发送，`sendChatAction(typing)` 输入中。
- **限制**：Bot 消息带 bot 标识，Telegram 不允许伪装真人；userbot 违反 ToS 会封号。Bot API 没有已读回执，`markRead` 为空操作。
- 适合验证管线，不适合作为“分不出是 AI”的入口。

## 微信 iLink（ClawBot）

- 配置：`WECHAT_ILINK_BASE_URL` + `WECHAT_ILINK_TOKEN`。
- 形状：`POST /qr`（登录二维码，由外部展示）、`POST /getupdates`（长轮询，返回 from/context_token/text）、`POST /send`（必须带 `context_token`）、`POST /sendtyping`（status 1/0）。
- 代码只按这些动作封装，具体字段可能随 iLink 版本/账号变化；**未经真实账号验证**，不要直接宣称可用。
- 约束（产品与合同均要求）：仅 iOS；仅私聊；不能主动推送（没有他先发来的 `context_token` 时拒绝发送）；不能加好友/发朋友圈/改头像昵称；一个微信一个实例；没有已读回执。
- 若真实接口返回不同字段，只需改 `adapters/wechat.ts`，engine 不需改动。

## 新增适配器

实现 `Adapter` 接口，在 `src/index.ts` 创建并加入 `CompositeAdapter` 即可；入站消息调用 `runtime.sendUserMessage(text, Date.now())`。不要把阶段、情绪、语料、审查逻辑写进 adapter。
