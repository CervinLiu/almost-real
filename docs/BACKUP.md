# 备份、恢复与升级

- 数据文件：`DATABASE_PATH`（默认 `./data/almost-real.sqlite`），SQLite WAL；容器里在 `/data` 持久卷。
- 一键备份（含 WAL checkpoint）：`pnpm backup`，输出到 `data/backups/almost-real-<时间>.sqlite`。
- 恢复：先停服务，`pnpm restore -- ./data/backups/<file>.sqlite`，再启动；会删除旧 `-wal/-shm`。
- 定时：在宿主机 cron 每天执行 `docker compose exec almost-real pnpm backup`，并把 `data/backups` 同步到异地。
- 升级：拉新镜像/代码 → 启动自动执行数据库迁移；回滚镜像前先恢复同版本备份。迁移没有自动降级。
- 可移植：人格包 `persona.pack.zip` 可在控制台“版本与人格包”导出/导入（记忆包单独导出）。
- DB 加密是可选运维能力，本版本未启用；请至少保护服务器磁盘与备份文件权限。
