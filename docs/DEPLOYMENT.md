# 部署说明

## 1. 环境

- Node.js ≥ 20（已在 Node 24 上验证），pnpm 11。
- 单机、单用户；SQLite WAL，无 Redis/Postgres/向量库。
- 时区固定 `Asia/Shanghai`（代码用固定 +08:00 计算，避免环境时区漂移）。

## 2. 安装与启动

```bash
pnpm i
cp .env.example .env
# 开发：server:8787 + web:5173
pnpm dev
# 或生产：构建后由 Fastify 单进程托管
pnpm build && pnpm start
```

- 首次启动自动建库（`data/companion.sqlite`）、跑幂等迁移、seed 林晚。
- 数据目录：`data/`（SQLite + `logs/server.log` JSON lines）。
- 日志只包含 HTTP 方法/路径/状态/耗时、启动/错误、蒸馏进度；**不记录 system prompt、inner、消息正文、密钥**。

## 3. 配置

见 `.env.example`。要点：

- `HOST=127.0.0.1`：只本机监听；对外开放请加反向代理（并自行加认证/HTTPS）。
- `LLM_PROVIDER=mock` 仅开发/验收；生产必须 `openai-compat` + `LLM_API_KEY`。
- `DATABASE_PATH`、`ARTIFACTS_DIR` 可改；备份直接复制 SQLite 文件（WAL 模式建议停机或 `sqlite3 .backup`）。
- 成本单价 `LLM_INPUT_PRICE_CNY_PER_M` / `LLM_OUTPUT_PRICE_CNY_PER_M` 用于 `llm_calls.cost_cny` 与 `/api/debug/cost`，请按实际合同调整。

## 4. systemd 示例（可选）

```ini
[Unit]
Description=AI Companion v3
After=network.target

[Service]
WorkingDirectory=/opt/almost-real
EnvironmentFile=/opt/almost-real/.env
ExecStart=/usr/local/bin/pnpm start
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`pnpm start` 会通过 `tsx` 直接运行 TypeScript（构建仅类型检查 + 构建前端）。

## 5. 反向代理与 SSE

- `/api/chat/stream` 是 SSE：关闭响应缓冲（Nginx `proxy_buffering off;`），保持长连接。
- 若加认证，请保护 `/api/*`（尤其 `/api/admin/distill`、`/api/debug/*`），`/health` 可公开。
- 时区无需额外设置。

## 6. 20GB 聊天记录蒸馏

1. 直接导入，不要自己先解密。`almost-real-import` 会在本机调 `sqlcipher` 解密，原始库不出本机：
   - Android 老版本：`pnpm almost-real-import -- --input EnMicroMsg.db --imei <IMEI> --uin <UIN> --compat 3`
   - PC / 已知 key：`--key <passphrase>` 或 `--raw-key <64位hex>`；Windows 可 `--chatlog <chatlog.exe>` 取 key
   - 已解密的 SQLite（MSG.db）或 JSONL/CSV 也可直接导入
     需要本机安装 `sqlcipher` CLI（Debian/Ubuntu：`apt install sqlcipher`）。没有 key 时会明确报错并回退空底座，不假装解密成功。
2. 建议先 `--names` 提供真名清单；程序另做号码/地址/单位/账号/链接脱敏。
3. 运行 `pnpm distill ...`；数据全程本地，不上传。
4. 需要删除原始库时显式加 `--purge-input`（成功后删除输入文件）。
5. 质量评估需要生成样本：`--eval-samples <file.jsonl>` 可计算分布误差与 8 字复述率；人工/LLM 抽检 100 条需另行执行。
6. 内存：流式读取 + 临时 SQLite + 每 10 万条进度；实测 100k 条峰值约 380 MB。20GB 需预留临时盘（约与输入同量级）与足够时间。

## 7. 上线检查

- `pnpm test` 全部通过；`pnpm test:cov` lines ≥ 70。
- 真实 LLM 下跑 `pnpm acceptance`，重点复测：50 轮硬伤/软伤、南山、记忆、吃醋、主动消息、盲测。
- 检查 `/api/debug/cost`：200 条/天成本阈值。
- 确认 `inner`/system prompt 不出现在任何前端、日志与代理日志中（注意代理不要记录 body）。
- 备份 `data/companion.sqlite` 与蒸馏产物（`persona.yaml` 等）。

## 8. 已知问题

见 `artifacts/ISSUES.md`（每次 `pnpm acceptance` 重写）。核心：真实模型质量/延迟/成本未验证、20GB 语料未提供、真人盲测未执行、iLink 未真机验证。
