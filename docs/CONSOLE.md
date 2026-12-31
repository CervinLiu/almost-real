# v3.5 控制台与运行手册

## 启动与首次向导

```bash
pnpm i
cp .env.example .env
pnpm dev            # 服务端 :8787，前端 :5173
# 或
pnpm build && pnpm start   # 单进程，:8787，前端静态资源
```

浏览器打开首页：

1. **模型**：mock（默认、不需要 key）或 openai-compat（Base URL / key / model）。key 只写入本机 `.env`，数据库只保存环境变量名。测试连接通过才能下一步。
2. **名字**：可随机。
3. **投喂**：聊天记录/背景文档/人物小传（txt/md/docx/jsonl），可跳过。跳过提示原文：“跳过的话，她只能长成一个通用的人”。
4. **栖息地**：选平台，查看暴露度/风险/能力矩阵；未连上不能点“开始养她”。本地/PWA 直接可用；Telegram 需要真实 bot token 调 getMe；微信 iLink 等真实私有协议在本机没有验证通道，会保持 unverified。
5. 点唯一的 **“开始养她”**：local 完成本地初始化；投喂了文件时后台跑一次人格工坊（正则/实体启发式抽取 + 风格库），生成新身份。

首页只有状态卡：头像/名字/阶段/今日日程/最新一句/偏离 N/进入聊天/调/人格工坊。N>10 显示“你调得有点多了，她可能会变得不像她。”；N=0 显示“她还在自己长”。

## 高级设置（“调”）

- 先弹警告，必须勾选“我知道我在做什么”才能进入；`/console` 直接访问同样要过闸门。
- 顶部固定“已偏离默认 N 项 · 让她自己长回去”；每个被覆盖字段旁有圆点；字段 `?` 的来源文字来自后端 `sources`（逐叶覆盖，均非空）。
- 三档暴露：基础（仅 5 个性格滑杆 + 预设）/高级（全部表单）/专家（完整配置 JSON）。
- 重置有二次确认；配置每次修改都写入 `config_versions`，可 diff 与回滚。
- 手动改 `personality`/`tone` 后（偏离存在），mock 表达层会启用“调校 JSON”的确定性调制；只改一个字段时其余默认值仍按默认运行。

## 15 个标签能做什么

| 标签         | 能改/能看                                                                                                               | 即时效果                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 形象         | 头像上传/随机/历史、昵称、签名、朋友圈频率/比例/风格/话题、打字速度、emoji、错字、在线状态                              | 昵称/签名/头像更新人物卡与提示词；频率在当日生成新 posts 时生效              |
| 人格         | 5 性格 + 5 关系 + 2 语气滑杆、依恋类型、冲突风格、价值观/雷区/边界/口头禅、三观、5 预设                                 | 外向度在 mock 可测地改长度；依恋缩放吃醋；冲突风格影响冲突时 mask/延迟/消失  |
| 语气         | 句长三档（和必须 100）、语气词、emoji、标点、连发、错字、称呼、方言、正式度、打字速度                                   | 句长/语气词/emoji/标点可按概率调制（mock）                                   |
| 生活         | 城市/区/半径/职业/通勤、六段作息、工作日、周期、社交、事件频率、朋友圈频率、phone_check 四间隔、周末模式                | 改作息或 phone_check 会清掉今天及以后的旧表并重算，回复时间随 phone_check 变 |
| 兴趣         | 深/浅兴趣增删、黑名单；深兴趣注入今天+明天高权重种子                                                                    | 24 小时内可被主动提起（阶段 3+ 且有主动能力）                                |
| 关系         | 初始阶段、升级速度、门槛、未解决、称呼、双面参数、专家层强制阶段                                                        | 升级速度乘 XP；双面参数进表达提示词；初始阶段只在创建/重置时生效             |
| 暗线目标     | 4 模板创建、进度、自然度 cap、时间线、暂停/继续/放弃、冲突提示                                                          | tick 每天生成 move 并推进；自然度严格 ≤ cap                                  |
| 要求         | 最多 3 活跃、频率、场合、反应强度、被拒/补偿/遵从/提出事件                                                              | 被拒第 3 次起怨气明显升，补偿下降                                            |
| 敏感词       | 硬禁/软避/雷区增删、测试框（实时 blocked + 改写建议）、导入导出                                                         | 硬禁进审查硬规则；软避会绕开；雷区触发烦躁与讽刺                             |
| 记忆         | L0/原文、分片详情、置顶/删除/合并/改摘要/标模糊、检索测试、卡片、导出导入                                               | 删除后检索不再引用；检索测试返回分片/分数/原因                               |
| 平台         | 8 个平台卡片、暴露/风险条、能力矩阵、官方/非官方（3 项勾选）、连接测试、发送防护测试、踢下线、降级、切换/迁移、日志     | 能力门控 read/typing/proactive/moments；未验证不 connected；护栏见下         |
| 模型         | provider/baseUrl/model/key 环境变量/thinking/温度/max_tokens/超时/重试/fallback 字段/日上限；测试连接；成本与逐次调用表 | `/health` 显示当前 model/provider；日上限触顶后自动 fallback                 |
| 提示词       | 宪法只读、追加 override（system）、表达追加、审查开关 JSON、预览 system/user + tokens、版本 diff/回滚                   | 预览 token 与 mock 实际 promptTokens 同源；保存即进 system                   |
| 调试         | 强制阶段/心情、模拟 N 天、重放（perception/retrieval/decision/expression/review 五步）、OOC 日志与按类计数、成本        | 模拟真实落库；重放按消息历史重建                                             |
| 版本与人格包 | 配置版本 diff/回滚、导出/导入 `persona.pack.zip`、克隆（不带记忆/关系）、工坊入口                                       | 回滚/导入更新运行时                                                          |

## 栖息地护栏

- 官方/非官方：非官方保存必须 `own_account && accept_risk && read_warmup`，否则 400 `unofficial_requires_acknowledgements`；非官方 exposure=0.12、risk=0.85，官方用目录值。
- 养号期 14 天：每分钟允许量为正常的 20%（正常 10 条 → 养号 2 条），`guardOutgoing` 返回 `warmup_rate_limit`。
- 重复内容：同一平台 1 小时内同一文本第 3 次被 `duplicate_content` 拦截（前两次允许）。
- 被踢下线：`kick` → status=error，后续发送 `status_error`，写 `kicked` 事件；不自动重试。
- 降级：`POST /api/console/platforms/:platform/degrade` 显式置 degraded；本地/PWA `test` 可恢复 connected；状态事件写 `platform_events`。
- 迁移：`POST /api/console/platforms/migrate` 只切主栖息地；返回 `relationPreserved` / `memoryPreserved` 与阶段/分片数。
- 未验证平台：`test` 没有真实凭证时保持 unverified（Telegram 缺 token）或 `unverified`（微信 iLink 明确说明需要真实扫码回执）。

## 人格工坊 vs 微调

- 工坊：导入文档后抽取 姓名/年龄/城市/职业/雷区/兴趣/观点/短句风格，生成 `persona.yaml`、`style_bank.jsonl`、`few_shots.jsonl`、`prompts/overrides.md` 与预览 20 条；可应用为新身份或覆盖当前身份（覆盖保留配置版本）。
- 这是**数据清洗 + 蒸馏生成人格包**；不训练权重。LoRA/微调需要独立 GPU 环境，未在本项目内提供，也不会因为缺少 GPU 阻塞蒸馏链路。界面与文档均明确区分“蒸馏”和“微调”。

## 验收命令与产物

```bash
pnpm test               # 114 tests
pnpm typecheck && pnpm lint && pnpm format
pnpm acceptance         # v3.0 32 项 → artifacts/acceptance-report.md
pnpm acceptance:v35     # v3.5 38 项 → artifacts/acceptance-v35.md/json
```

打包（第 22.22 节）：

```bash
find . -type f -not -path './node_modules/*' -not -path './.git/*' -not -path './data/*' | sort > MANIFEST.txt
tar -czf almost-real-review.tar.gz \
  --exclude=node_modules --exclude=.git --exclude=data --exclude='artifacts/coverage' .
tar -czf almost-real-artifacts.tar.gz artifacts
```

## 已知未验证/未完成

见 `docs/KNOWN_LIMITS.md` 与验收产物 `artifacts/ISSUES.md`：真实 LLM、真实平台、20GB 语料、人类盲测未做；fallback 模型未自动切换；多栖息地外部路由为单主栖息地；degraded 需显式触发；部分配置只进提示词不改变 mock；目标/要求未自动发进聊天；人格包导入只做“新身份”；工坊抽取是启发式。
