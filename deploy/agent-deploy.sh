#!/usr/bin/env bash
# ============================================================================
# FamilyTrip 自动发布入口（AI 助手 / GitHub Actions / 人 共用同一个入口）
# ============================================================================
# 设计约束（改之前先读）：
#   · 一个入口做完整条链路：拉代码 → 装依赖 → 构建 →（可选）迁移 → 重启 → 健康检查
#   · 默认不迁移：检测到待执行迁移就拒绝，必须显式 --allow-migration。
#     迁移不可逆（prisma migrate deploy 没有 down），回滚只能回代码、回不了数据。
#   · 构建失败不重启：pm2 跑的是 dist/main.js，构建失败时旧版本还在跑，别把它弄挂。
#   · 过程日志写 deploy/logs/，stdout **最后一行固定是单行 JSON**，供助手解析。
#   · 红线：只操作 pm2 进程 family-trip（:3010）。本脚本不碰 family-space（:3000）、
#     food-api（:5050）、nginx、MySQL 服务本体，也不删除任何 pm2 进程。
#
# 用法：
#   deploy/agent-deploy.sh                   # 只看状态（安全默认，不做任何写操作）
#   deploy/agent-deploy.sh check             # 同上
#   deploy/agent-deploy.sh deploy            # 发布（无待迁移时）
#   deploy/agent-deploy.sh deploy --allow-migration   # 发布，并执行 prisma migrate deploy
#   deploy/agent-deploy.sh deploy --skip-backup       # 迁移前不备份（确认已有快照时才用）
#   deploy/agent-deploy.sh deploy --force             # 提交没变也强制重建重启
#   deploy/agent-deploy.sh rollback [sha]    # 回滚代码到上次成功发布（或指定 sha）
#   deploy/agent-deploy.sh deploy --auto-rollback     # 健康检查失败时自动退回上一版
#   deploy/agent-deploy.sh --skip-selfcheck           # 跳过版本自检（探针路由确实改过时才用）
#
# 通过 SSH 强制入口调用时（authorized_keys 里 command= 指向本脚本），
# ssh 后面的字符串会落在 SSH_ORIGINAL_COMMAND，本脚本只在「一个参数都没有」时解析它。
#
# 可覆盖的环境变量：
#   FT_REPO_DIR / FT_NODE22_BIN / FT_PORT / FT_SELFCHECK_BASE / FT_LOCK_FILE
# ============================================================================

set -Eeuo pipefail

# ── 可覆盖配置 ──────────────────────────────────────────────────────────────
REPO_DIR="${FT_REPO_DIR:-/home/ubuntu/family-trip}"
SERVER_DIR="${REPO_DIR}/apps/server"
NODE22_BIN="${FT_NODE22_BIN:-/home/ubuntu/.local/node22/bin}"
NODE_BIN="${NODE22_BIN}/node"
PM2_NAME="family-trip"
ECO_FILE="${SERVER_DIR}/ecosystem.config.cjs"
PORT="${FT_PORT:-3010}"
HEALTH_URL="http://127.0.0.1:${PORT}/health"
SELFCHECK_BASE="${FT_SELFCHECK_BASE:-https://api.familytripallinone.cn/api}"
LOCK_FILE="${FT_LOCK_FILE:-/tmp/family-trip-deploy.lock}"
STATE_DIR="${REPO_DIR}/deploy/.state"
LOG_DIR="${REPO_DIR}/deploy/logs"
LAST_GOOD_FILE="${STATE_DIR}/last-good-sha"

# ── 运行态 ──────────────────────────────────────────────────────────────────
MODE="check"
ALLOW_MIGRATION=false
SKIP_SELFCHECK=false
SKIP_BACKUP=false
AUTO_ROLLBACK=false
FORCE=false
ROLLBACK_SHA=""
PHASE="init"
CODE="OK"
MESSAGE=""
SHA_BEFORE=""
SHA_AFTER=""
MIGRATIONS="unknown"
HEALTH="unknown"
SELFCHECK="skipped"
LOG_FILE=""
START_TS="$(date +%s)"
FAILED=false
MYCNF=""

usage() {
  cat >&2 <<'EOF'
FamilyTrip 自动发布入口

  deploy/agent-deploy.sh                  只看状态（安全默认，不做写操作）
  deploy/agent-deploy.sh check            同上
  deploy/agent-deploy.sh deploy           发布（无待执行迁移时）
  deploy/agent-deploy.sh deploy --allow-migration   发布并执行 prisma migrate deploy
  deploy/agent-deploy.sh deploy --skip-backup       迁移前不备份（确认已有快照时才用）
  deploy/agent-deploy.sh deploy --force             提交没变也强制重建重启
  deploy/agent-deploy.sh deploy --auto-rollback     健康检查失败自动退回上一版
  deploy/agent-deploy.sh rollback [sha]   回滚代码到上次成功发布（或指定 sha）
  deploy/agent-deploy.sh --skip-selfcheck 跳过版本自检（探针路由确实改过时才用）

stdout 最后一行固定是单行 JSON；过程日志在 deploy/logs/。
EOF
}

# ── 输出：人类看 stderr，机器看 stdout 最后一行 JSON ────────────────────────
log() {
  local line="[$(date '+%Y-%m-%d %H:%M:%S')] $*"
  printf '%s\n' "$line" >&2
  if [[ -n "${LOG_FILE}" ]]; then
    printf '%s\n' "$line" >>"${LOG_FILE}" || true
  fi
}

json_escape() {
  printf '%s' "${1:-}" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\r//g' | tr '\n' ' '
}

emit_json() {
  local ok="$1" duration
  duration=$(( $(date +%s) - START_TS ))
  printf '{"ok":%s,"code":"%s","mode":"%s","phase":"%s","shaBefore":"%s","shaAfter":"%s","migrations":"%s","health":"%s","selfcheck":"%s","durationSec":%s,"log":"%s","message":"%s"}\n' \
    "${ok}" "$(json_escape "${CODE}")" "${MODE}" "${PHASE}" \
    "$(json_escape "${SHA_BEFORE}")" "$(json_escape "${SHA_AFTER}")" \
    "${MIGRATIONS}" "${HEALTH}" "${SELFCHECK}" "${duration}" \
    "$(json_escape "${LOG_FILE}")" "$(json_escape "${MESSAGE}")"
}

fail() {
  CODE="${1}"; MESSAGE="${2:-}"
  FAILED=true
  trap - ERR
  log "✗ ${CODE}：${MESSAGE}"
  emit_json false
  exit 1
}

on_err() {
  local rc=$?
  [[ "${FAILED}" == true ]] && exit "${rc}"
  fail "UNEXPECTED" "阶段 ${PHASE} 执行失败（rc=${rc}），详见日志"
}

cleanup() {
  if [[ -n "${MYCNF}" && -f "${MYCNF}" ]]; then
    rm -f "${MYCNF}"
  fi
  return 0
}

# ── 基础断言 ────────────────────────────────────────────────────────────────
assert_repo() {
  [[ -d "${REPO_DIR}/.git" ]] || fail "REPO_MISSING" "找不到仓库目录：${REPO_DIR}"
  [[ -x "${NODE_BIN}" ]] || fail "NODE22_MISSING" "找不到构建用 Node：${NODE_BIN}"
  command -v git >/dev/null 2>&1 || fail "GIT_MISSING" "服务器上找不到 git"
  command -v pm2 >/dev/null 2>&1 || fail "PM2_MISSING" "服务器上找不到 pm2"
  command -v curl >/dev/null 2>&1 || fail "CURL_MISSING" "服务器上找不到 curl"
}

current_sha() {
  git -C "${REPO_DIR}" rev-parse HEAD
}

short() {
  printf '%s' "${1:0:12}"
}

ensure_clean() {
  local dirty
  dirty="$(git -C "${REPO_DIR}" status --porcelain -uno 2>/dev/null || true)"
  if [[ -n "${dirty}" ]]; then
    fail "DIRTY_TREE" "仓库有未提交的改动，先人工处理：$(printf '%s' "${dirty}" | head -n 3 | tr '\n' ' ')"
  fi
}

# pm2 里叫 family-trip 的进程数；-1 表示输出读不懂。
# 🔴 不能拿 grep 数 `"name":"family-trip"`：jlist 的每个进程对象里 name 会出现两次
#    （根节点 + pm2_env），一个进程会被数成 2，脚本就误报 DUPLICATE_PROCESS
#    （2026-12-04 生产首发实测：只有 1 个进程却报「有 2 个」）。
#    这里交给 node 解析 JSON，进程名走环境变量传，避开嵌套引号。
pm2_count() {
  local out n
  if ! out="$(pm2 jlist 2>/dev/null)" || [[ -z "${out}" ]]; then
    printf '%s' '-1'
    return 0
  fi
  n="$(printf '%s' "${out}" | PM2_NAME="${PM2_NAME}" "${NODE_BIN}" -e '
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => {
      try {
        const list = JSON.parse(s);
        process.stdout.write(String(list.filter((p) => p && p.name === process.env.PM2_NAME).length));
      } catch {
        process.stdout.write("-1");
      }
    });
  ' 2>/dev/null || true)"
  [[ "${n}" =~ ^[0-9]+$ ]] || n="-1"
  printf '%s' "${n}"
}

wait_health() {
  local tries="${1:-30}" i body
  HEALTH="down"
  for i in $(seq 1 "${tries}"); do
    if body="$(curl -fsS --max-time 3 "${HEALTH_URL}" 2>/dev/null)" \
      && printf '%s' "${body}" | grep -q '"status":"up"'; then
      HEALTH="up"
      return 0
    fi
    sleep 2
  done
  return 1
}

# 待执行迁移检测：prisma 的 "not yet been applied" 文案 + 退出码双重判断。
# soft=true 时状态读不出来只记 unknown，不中断（用于 check 模式）。
detect_migrations() {
  local soft="${1:-false}" out rc
  # 光靠 set +e 不够：ERR trap 在 rc!=0 时仍会触发（prisma 有 pending 时正好返回 1），
  # 这里显式摘掉再装回，避免把「有迁移」误报成脚本崩溃。
  trap - ERR
  set +e
  out="$(cd "${SERVER_DIR}" && pnpm exec prisma migrate status 2>&1)"
  rc=$?
  set -e
  trap on_err ERR
  printf '%s\n' "${out}" | tail -n 3 >&2
  if printf '%s' "${out}" | grep -qi 'not yet been applied'; then
    MIGRATIONS="pending"
    return 0
  fi
  if [[ "${rc}" -eq 0 ]]; then
    MIGRATIONS="clean"
    return 0
  fi
  MIGRATIONS="unknown"
  if [[ "${soft}" != true ]]; then
    fail "MIGRATION_STATUS_FAILED" "prisma migrate status 退出码 ${rc}，无法判断迁移状态；先人工看日志再发布"
  fi
}

# ── 数据库备份（只在真的要迁移时做，失败即中止）───────────────────────────
backup_db() {
  local env_file="${SERVER_DIR}/.env" url db dump
  [[ -r "${env_file}" ]] || fail "ENV_MISSING" "读不到 ${env_file}，拒绝在无备份的情况下迁移"
  command -v mysqldump >/dev/null 2>&1 || fail "BACKUP_FAILED" "服务器没有 mysqldump；确认已有快照后可加 --skip-backup"

  url="$(grep -m1 -E '^[[:space:]]*DATABASE_URL=' "${env_file}" \
    | sed -E "s/^[[:space:]]*DATABASE_URL=//; s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/" || true)"
  [[ -n "${url}" ]] || fail "ENV_MISSING" "${env_file} 里没有 DATABASE_URL"

  db="$(DATABASE_URL="${url}" "${NODE_BIN}" -e 'console.log(new URL(process.env.DATABASE_URL).pathname.replace(/^\//,""))')"
  [[ -n "${db}" ]] || fail "ENV_MISSING" "DATABASE_URL 里解析不出库名"

  mkdir -p "${STATE_DIR}"
  MYCNF="${STATE_DIR}/.mysqldump.$$.cnf"
  ( umask 077
    DATABASE_URL="${url}" "${NODE_BIN}" -e '
      const fs = require("fs");
      const u = new URL(process.env.DATABASE_URL);
      const conf = [
        "[client]",
        "user=" + decodeURIComponent(u.username),
        "password=" + decodeURIComponent(u.password),
        "host=" + u.hostname,
        "port=" + (u.port || "3306"),
        "",
      ].join("\n");
      fs.writeFileSync(process.argv[1], conf);
    ' "${MYCNF}"
  )

  dump="${STATE_DIR}/db-before-$(date +%Y%m%d-%H%M%S)-$(short "${SHA_AFTER}").sql.gz"
  log "迁移前备份数据库 → ${dump}"
  if ! mysqldump --defaults-extra-file="${MYCNF}" --single-transaction --quick \
      --no-tablespaces "${db}" 2>/dev/null | gzip -c >"${dump}"; then
    rm -f "${dump}"
    fail "BACKUP_FAILED" "mysqldump 失败，已中止迁移（确认有快照后可加 --skip-backup 跳过）"
  fi
  rm -f "${MYCNF}"; MYCNF=""
  [[ -s "${dump}" ]] || fail "BACKUP_FAILED" "备份文件是空的，已中止迁移"
}

# ── 构建 / 重启 ─────────────────────────────────────────────────────────────
install_deps() {
  export PATH="${NODE22_BIN}:${PATH}"
  command -v pnpm >/dev/null 2>&1 || fail "PNPM_MISSING" "构建用 pnpm 不在 ${NODE22_BIN}"
  log "安装依赖（frozen-lockfile）"
  ( cd "${REPO_DIR}" && pnpm install --frozen-lockfile >&2 )
}

build_server() {
  export PATH="${NODE22_BIN}:${PATH}"
  command -v pnpm >/dev/null 2>&1 || fail "PNPM_MISSING" "构建用 pnpm 不在 ${NODE22_BIN}"
  log "构建后端（build 内置 prisma generate）"
  ( cd "${REPO_DIR}" && pnpm --filter @family-trip/server run build >&2 )
}

restart_pm2() {
  local n
  n="$(pm2_count)"
  case "${n}" in
    -1) fail "PM2_QUERY_FAILED" "读不懂 pm2 jlist 的输出，不敢盲操作" ;;
    0)
      [[ -f "${ECO_FILE}" ]] || fail "ECO_MISSING" "缺 ${ECO_FILE}（生产环境变量在里面），无法首次启动"
      log "pm2 里没有 ${PM2_NAME}，按 ecosystem 启动"
      pm2 start "${ECO_FILE}" --only "${PM2_NAME}" >&2
      pm2 save >&2
      ;;
    1)
      # 故意不带 --update-env：当前 shell 的 PATH 里有构建用 Node 22，
      # 带上会把运行期解释器换掉。.env 由应用启动时自己读，不靠 pm2 注入。
      log "pm2 restart ${PM2_NAME}"
      pm2 restart "${PM2_NAME}" >&2
      ;;
    *)
      fail "DUPLICATE_PROCESS" "pm2 里有 ${n} 个 ${PM2_NAME}（抢 3010 的典型症状）；先人工 pm2 delete 多余的，脚本不删进程"
      ;;
  esac
  n="$(pm2_count)"
  [[ "${n}" == "1" ]] || fail "PROCESS_COUNT" "重启后 ${PM2_NAME} 进程数=${n}，应为 1"
}

run_selfcheck() {
  local out rc
  if [[ "${SKIP_SELFCHECK}" == true ]]; then
    SELFCHECK="skipped"
    log "按参数跳过版本自检"
    return 0
  fi
  set +e
  out="$(cd "${SERVER_DIR}" && BASE="${SELFCHECK_BASE}" "${NODE_BIN}" .verify/prod-selfcheck.mjs 2>&1)"
  rc=$?
  set -e
  printf '%s\n' "${out}" | tail -n 15 >&2
  if [[ "${rc}" -ne 0 ]]; then
    SELFCHECK="fail"
    fail "SELFCHECK_FAILED" "服务 /health 正常，但版本自检未通过（旧版仍在跑或缺路由）；看日志确认，必要时 --skip-selfcheck"
  fi
  SELFCHECK="pass"
}

record_last_good() {
  mkdir -p "${STATE_DIR}"
  printf '%s\n' "${SHA_AFTER}" >"${LAST_GOOD_FILE}"
}

# 上次成功发布并正在跑的提交（不是仓库 HEAD：上一次可能拉到一半失败了）
running_sha() {
  [[ -s "${LAST_GOOD_FILE}" ]] && cat "${LAST_GOOD_FILE}" || true
}

# 回滚只回代码与进程，数据库不动
rollback_to() {
  local target="$1"
  PHASE="rollback"
  git -C "${REPO_DIR}" checkout -q --detach "${target}"
  SHA_AFTER="$(current_sha)"
  install_deps
  build_server
  restart_pm2
  PHASE="health"
  wait_health || fail "HEALTH_FAILED" "回滚到 $(short "${target}") 后 /health 仍未就绪，需人工介入"
}

# ── 三种模式 ────────────────────────────────────────────────────────────────
run_check() {
  PHASE="preflight"
  assert_repo
  PHASE="check"
  SHA_BEFORE="$(current_sha)"
  SHA_AFTER="${SHA_BEFORE}"
  local n health
  detect_migrations soft

  n="$(pm2_count)"
  case "${n}" in
    0) fail "PROCESS_MISSING" "pm2 里没有 ${PM2_NAME}，服务未启动" ;;
    -1) fail "PM2_QUERY_FAILED" "读不懂 pm2 jlist 的输出" ;;
    *)
      if [[ "${n}" -gt 1 ]]; then
        fail "DUPLICATE_PROCESS" "pm2 里有 ${n} 个 ${PM2_NAME}，抢 3010 会让请求随机失败"
      fi
      ;;
  esac

  if wait_health 1; then health="up"; else health="down"; fi
  if [[ "${health}" != "up" ]]; then
    fail "HEALTH_FAILED" "本地 ${HEALTH_URL} 不可用"
  fi

  local run_sha
  run_sha="$(running_sha)"
  if [[ -n "${run_sha}" && "${run_sha}" != "${SHA_AFTER}" ]]; then
    MESSAGE="进程 1 个，迁移 ${MIGRATIONS}，/health 正常；但 HEAD $(short "${SHA_AFTER}") 与上次成功发布的 $(short "${run_sha}") 不一致（上次发布没走完）"
  else
    MESSAGE="进程 1 个，迁移 ${MIGRATIONS}，/health 正常，当前 $(short "${SHA_AFTER}")"
  fi
  emit_json true
}

run_deploy() {
  PHASE="preflight"
  assert_repo
  ensure_clean

  PHASE="update"
  SHA_BEFORE="$(current_sha)"
  git -C "${REPO_DIR}" checkout -q main || fail "UPDATE_FAILED" "git checkout main 失败"
  git -C "${REPO_DIR}" fetch -q origin main || fail "UPDATE_FAILED" "git fetch 失败（网络或部署密钥失效）"
  git -C "${REPO_DIR}" pull -q --ff-only origin main || fail "UPDATE_FAILED" "git pull --ff-only 失败（服务器有本地提交或分叉）"
  SHA_AFTER="$(current_sha)"

  if [[ "${SHA_BEFORE}" == "${SHA_AFTER}" && "${FORCE}" != true ]]; then
    PHASE="probe"
    detect_migrations soft
    local prev_sha
    prev_sha="$(running_sha)"
    if [[ -n "${prev_sha}" && "${SHA_AFTER}" == "${prev_sha}" ]]; then
      PHASE="health"
      wait_health || fail "HEALTH_FAILED" "提交未变化，但服务 /health 不正常"
      CODE="NO_CHANGE"
      MESSAGE="提交未变化（$(short "${SHA_AFTER}")），跳过构建与重启；迁移 ${MIGRATIONS}"
      emit_json true
      return 0
    fi
    log "HEAD 与上次成功发布不一致（${prev_sha:-无记录}），继续走完整发布"
  fi

  PHASE="install"
  install_deps

  PHASE="build"
  build_server

  PHASE="migrate_probe"
  detect_migrations
  if [[ "${MIGRATIONS}" == "pending" && "${ALLOW_MIGRATION}" != true ]]; then
    fail "MIGRATION_PENDING" "有未执行的数据库迁移，已按安全策略拒绝；确认迁移内容后重跑 deploy --allow-migration"
  fi

  PHASE="migrate"
  if [[ "${MIGRATIONS}" == "pending" ]]; then
    if [[ "${SKIP_BACKUP}" == true ]]; then
      log "⚠️ 按参数跳过迁移前备份（--skip-backup），请确认已有快照"
    else
      backup_db
    fi
    log "执行 prisma migrate deploy"
    ( cd "${SERVER_DIR}" && pnpm exec prisma migrate deploy >&2 )
  fi

  PHASE="restart"
  restart_pm2

  PHASE="health"
  if ! wait_health; then
    if [[ "${AUTO_ROLLBACK}" == true && -s "${LAST_GOOD_FILE}" ]]; then
      local prev
      prev="$(cat "${LAST_GOOD_FILE}")"
      if [[ -n "${prev}" && "${prev}" != "${SHA_AFTER}" ]]; then
        log "健康检查失败，自动回滚到 $(short "${prev}")"
        rollback_to "${prev}" \
          || fail "AUTO_ROLLBACK_FAILED" "健康检查失败且自动回滚也失败，需人工介入：pm2 logs ${PM2_NAME} --lines 50 --nostream"
        fail "HEALTH_FAILED" "健康检查失败，已自动回滚到 $(short "${prev}")（数据库未回退）"
      fi
    fi
    fail "HEALTH_FAILED" "重启后 60s 内 /health 未就绪；排查 pm2 logs ${PM2_NAME} --lines 50 --nostream（加 --auto-rollback 可自动退回）"
  fi

  PHASE="selfcheck"
  run_selfcheck

  PHASE="done"
  record_last_good
  MESSAGE="发布完成：$(short "${SHA_BEFORE}") → $(short "${SHA_AFTER}")"
  emit_json true
}

run_rollback() {
  PHASE="preflight"
  assert_repo
  ensure_clean

  if [[ -z "${ROLLBACK_SHA}" ]]; then
    [[ -s "${LAST_GOOD_FILE}" ]] || fail "NO_LAST_GOOD" "没有上次成功发布的记录，也没有指定 sha"
    ROLLBACK_SHA="$(cat "${LAST_GOOD_FILE}")"
  fi
  git -C "${REPO_DIR}" cat-file -e "${ROLLBACK_SHA}^{commit}" 2>/dev/null \
    || fail "SHA_UNKNOWN" "服务器仓库里没有这个提交：${ROLLBACK_SHA}（先 git fetch）"

  SHA_BEFORE="$(current_sha)"
  log "回滚 $(short "${SHA_BEFORE}") → $(short "${ROLLBACK_SHA}")"
  rollback_to "${ROLLBACK_SHA}"
  record_last_good

  PHASE="done"
  MESSAGE="已回滚代码到 $(short "${SHA_AFTER}")；数据库未动，若跨越了迁移，接口可能因 schema 不匹配报错"
  emit_json true
}

# ── 参数 ────────────────────────────────────────────────────────────────────
parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      check) MODE="check" ;;
      deploy) MODE="deploy" ;;
      rollback) MODE="rollback" ;;
      --check) MODE="check" ;;
      --allow-migration) ALLOW_MIGRATION=true ;;
      --skip-selfcheck) SKIP_SELFCHECK=true ;;
      --skip-backup) SKIP_BACKUP=true ;;
      --auto-rollback) AUTO_ROLLBACK=true ;;
      --force) FORCE=true ;;
      -h|--help) usage; exit 0 ;;
      -*)
        fail "BAD_ARGS" "未知参数：$1"
        ;;
      *)
        if [[ "${MODE}" == "rollback" && -z "${ROLLBACK_SHA}" ]]; then
          ROLLBACK_SHA="$1"
        else
          fail "BAD_ARGS" "多余的参数：$1"
        fi
        ;;
    esac
    shift
  done
}

main() {
  if [[ $# -eq 0 && -n "${SSH_ORIGINAL_COMMAND:-}" ]]; then
    # SSH 强制入口：命令串只可能是本脚本认识的动词与参数，解析后仍走同一套校验
    # shellcheck disable=SC2086
    set -- ${SSH_ORIGINAL_COMMAND}
  fi
  parse_args "$@"

  # 构建用的 Node 22 只在发布/检查期间进 PATH，不动系统默认（系统 Node 20 留给 XLFamily）
  if [[ -d "${NODE22_BIN}" ]]; then
    export PATH="${NODE22_BIN}:${PATH}"
  fi

  if [[ "${MODE}" != "check" ]]; then
    if mkdir -p "${LOG_DIR}" 2>/dev/null; then
      LOG_FILE="${LOG_DIR}/$(date +%Y%m%d-%H%M%S)-${MODE}.log"
      : >"${LOG_FILE}" || LOG_FILE=""
    fi
    command -v flock >/dev/null 2>&1 || fail "FLOCK_MISSING" "服务器上没有 flock（util-linux），无法做发布并发保护"
  fi

  trap cleanup EXIT
  trap on_err ERR

  case "${MODE}" in
    check) run_check ;;
    deploy)
      exec 9>"${LOCK_FILE}"
      flock -n 9 || fail "IN_PROGRESS" "另一个发布进程正在运行（${LOCK_FILE}）"
      run_deploy
      ;;
    rollback)
      exec 9>"${LOCK_FILE}"
      flock -n 9 || fail "IN_PROGRESS" "另一个发布进程正在运行（${LOCK_FILE}）"
      run_rollback
      ;;
    *)
      fail "BAD_ARGS" "未知模式：${MODE}"
      ;;
  esac
}

main "$@"
