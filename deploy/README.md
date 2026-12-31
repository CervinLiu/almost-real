# Almost Real 自托管

## 常驻服务器（推荐）

```bash
git clone <repo> almost-real
cd almost-real
cp .env.example .env
# 编辑 .env：至少设置主模型；登录口令首次打开网站时创建
docker compose up -d
```

- 访问 `http://服务器IP:8787`，首次打开用姓名 + 密码创建唯一账户。**她不是人，别把她当成真实的人。**
- 数据卷：`almost-real-data`（SQLite）与 `almost-real-assets`（头像等）；重启/升级后保留。
- HTTPS：用 Caddy/Nginx 反向代理到 8787；HTTPS 下设置 `COOKIE_SECURE=1`。PWA 添加到桌面需要 HTTPS（localhost 除外）。
- Web Push：骨架提供了 `/sw.js` 与推送订阅入口，但本机没有 VAPID 密钥与真实推送验证；需要额外配置 VAPID 并接入发送端（见 ISSUES）。
- 升级：拉取镜像/代码 → 启动时自动跑数据库迁移；回滚镜像并恢复备份。迁移没有自动降级。
- 备份：数据库单文件在 `/data/almost-real.sqlite`；可用 `pnpm backup` 生成一致性备份（见根 README）。
- 安全：密钥只在 `.env`；不写数据库；无遥测、无外部上报。DB 加密是可选运维能力（本版本未启用）。

## 本地开发

```bash
pnpm i
cp .env.example .env
AUTH_REQUIRED=0 pnpm dev     # 或保留登录：pnpm dev，先在页面创建账户
```

## 已知未验证

Docker 构建、镜像发布、HTTPS 反代、PWA 添加到桌面、Web Push 在本机环境未实际验证；依赖本机是否有 Docker/浏览器。
