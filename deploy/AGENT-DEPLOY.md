# 自动发布（给 AI 助手的一页说明）

发布这件事只有一个入口：[deploy/agent-deploy.sh](agent-deploy.sh)。助手不解释服务器、不碰密钥、不拼命令，只做两件事：**执行一条命令、读最后一行 JSON**。

## 1. 一条命令（三种模式）

```bash
ssh -i <部署密钥> ubuntu@<服务器> "check"                    # 只看状态，零写操作
ssh -i <部署密钥> ubuntu@<服务器> "deploy"                   # 发布（没有待执行迁移时）
ssh -i <部署密钥> ubuntu@<服务器> "deploy --allow-migration"  # 发布并执行迁移（需人工确认）
ssh -i <部署密钥> ubuntu@<服务器> "rollback"                 # 回滚到上次成功发布
ssh -i <部署密钥> ubuntu@<服务器> "rollback <sha>"           # 回滚到指定提交
```

服务器 `authorized_keys` 里这把 key 配了 `command=`，所以这条 ssh **只能发布，拿不到 shell**；`"deploy"` 这类字符串会以 `SSH_ORIGINAL_COMMAND` 交给脚本解析。在服务器上手工跑也一样：`deploy/agent-deploy.sh deploy`。

## 2. 读最后一行

stdout 只有一行 JSON（过程日志走 stderr 和 `deploy/logs/`），实际输出形如：

```text
{"ok":true,"code":"OK","mode":"deploy","phase":"done","shaBefore":"a1b2c3d4e5f6","shaAfter":"f6e5d4c3b2a1","migrations":"clean","health":"up","selfcheck":"pass","durationSec":94,"log":"/home/ubuntu/family-trip/deploy/logs/20261203-154012-deploy.log","message":"发布完成：a1b2c3d4e5f6 → f6e5d4c3b2a1"}
```

字段含义：

- `ok`：唯一判据。`true` 才能说"发布成功"。
- `code`：见第 3 节；`ok:true` 时正常是 `OK` 或 `NO_CHANGE`，其他值都要看。
- `shaBefore` / `shaAfter`：发布前后提交；两个相同说明本来就没新代码。
- `migrations`：`clean` / `pending` / `unknown`。
- `health`：本机 `:3010/health` 是否 `status:up`。
- `selfcheck`：版本自检结果，`pass` / `fail` / `skipped`。
- `log`：服务器上的完整日志路径，排障先看它。

## 3. 按 code 回话（别自由发挥）

- `OK`：发布成功。报 sha 与耗时；提醒小程序端需要另行上传发版。
- `NO_CHANGE`：当前提交与上次成功发布相同，跳过构建重启。说"已经没有新提交"，不要加 `--force`（上一次发布中途失败时不会误报 NO_CHANGE，会继续走完整发布）。
- `IN_PROGRESS`：已有发布在跑。等一分钟再 `check`，不要重试。
- `MIGRATION_PENDING`：有未执行迁移，被安全策略拒绝。把迁移文件名列给用户，问是否同意；**不要自己加 `--allow-migration`**。
- `DIRTY_TREE`：服务器仓库有未提交改动。停下来报告，让人上去看。
- `BUILD_FAILED` / `UNEXPECTED`：构建或脚本中途失败。报 code 和 log 路径；服务仍是旧版，不用慌。
- `HEALTH_FAILED`：重启后健康检查不过。报 code 和 log；提示可以用 `rollback`。
- `SELFCHECK_FAILED`：服务活着但版本自检不过。报"可能没换成新版或缺路由"，让人看 log。
- `DUPLICATE_PROCESS`：pm2 里有重复进程。停下来报告；**不要 `pm2 delete`**，这是要人确认的。
- `BACKUP_FAILED`：迁移前备份失败，已中止。报"这次没迁移，服务没动"，让人确认快照。
- `REPO_MISSING` / `NODE22_MISSING` / `PM2_MISSING`：服务器基线不对。报环境问题，不重试。

## 4. 助手硬规则

1. 不带 `--allow-migration`，除非用户对**这一次**明确说了同意。
2. 不执行 `pm2 delete`、不重启 `family-space`（:3000）和 `food-api`（:5050）、不动 nginx / MySQL / DNS。
3. 失败最多重跑一次 `check`，不循环 `deploy`。
4. 回滚只回代码：告诉用户"数据库不会跟着回退，跨了迁移可能还要前滚修复"。
5. 不把 `.env`、`~/.ft-db-url`、部署密钥的内容读出来或贴进对话。

## 5. 一次性接线

服务器（ubuntu 用户）：

```bash
chmod +x /home/ubuntu/family-trip/deploy/agent-deploy.sh
# 专用部署公钥写进 authorized_keys（command= 强制入口，禁转发/禁 pty）：
# command="~/family-trip/deploy/agent-deploy.sh",no-agent-forwarding,no-port-forwarding,no-pty,no-X11-forwarding ssh-ed25519 AAAA... deploy@fish
/home/ubuntu/family-trip/deploy/agent-deploy.sh check   # 先跑一次，确认末行是 JSON
```

GitHub Actions（可选，[.github/workflows/deploy.yml](../.github/workflows/deploy.yml)）：

- secrets：`DEPLOY_HOST`、`DEPLOY_USER`（ubuntu）、`DEPLOY_SSH_KEY`（上面那把私钥）、`DEPLOY_KNOWN_HOSTS`（`ssh-keyscan` 的结果）。
- environment：`production`，在仓库 Settings → Environments 里配 Required reviewers，这样"勾了迁移"还要人点一次批准。

## 6. 脚本替你守住的底线

- 先 `git pull --ff-only`；仓库脏或分叉就拒绝。
- 构建失败不重启，旧版本继续服务。
- 迁移前自动 `mysqldump` 到 `deploy/.state/`，备份失败就中止（确认有快照才用 `--skip-backup`）。
- 迁移要显式授权；回滚不碰数据库。
- `flock` 防并发发布；每次成功发布记 `last-good-sha`，`rollback` 不带参数就用它。
- 只认 `family-trip` 一个 pm2 进程，出现重复直接报错，而不是替你删。
