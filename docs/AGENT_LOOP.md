# FamilyTrip Agent Loop 执行协议

修改完一个版本后，由主 Agent 按以下闭环自动调度 Subagent 完成「测试 → 修复（含优化） → 复测 → 自动上传」，无需人工中途接力（除非命中下方人工确认红线）。

## 1. 角色与边界

- **主 Agent（总控）**：负责版本构建、派发测试与开发 Subagent、汇总结果、控制循环次数、执行最终上传与发布。
- **测试 Subagent（`qa`）**：只读业务代码，执行自动化验收与巡检，返回结构化的 `bug + optimization` 清单与截图证据，绝不修改业务代码。
- **前端 Subagent（`dev` / `frontend-dev`）**：只改 `apps/client/**`，修复前端 Bug 与体验优化项，并在改动后自测通过。
- **后端 Subagent（`dev` / `backend-dev`）**：只改 `apps/server/**`，修复接口/数据 Bug 与性能优化项，并在改动后自测通过。

## 2. 闭环流程（最大循环上限：3 轮）

1. **构建与基础校验**
   - 执行 `pnpm run verify` 与 `pnpm run build:client`。
2. **派发测试 Subagent**
   - 执行小程序自动化冒烟：`pnpm run qa:weapp`（`qa/weapp/smoke.cjs`，基于 `miniprogram-automator` 驱动微信开发者工具模拟器）。
   - 如本轮改动涉及特定业务链路，同时运行对应的 H5 探针（`qa/probes/*.cjs`）并检查截图。
   - 测试 Subagent 必须返回统一清单：
     - `bugs[]`：`{ severity, owner: "frontend"|"backend", pageOrApi, summary, repro, evidence }`
     - `optimizations[]`：`{ priority, owner: "frontend"|"backend", pageOrApi, summary, suggestion }`
3. **分派修复与优化**
   - 当 `bugs` 或 `optimizations` 非空且当前轮次 < 3 时：
     - 主 Agent 按 `owner` 拆分任务，并行派发前端 Subagent 与后端 Subagent 同时修改（两者分别只改 `apps/client` 与 `apps/server`，天然无文件冲突）。
     - 修复完成后主 Agent 跑 `pnpm run verify` + 重新构建，进入下一轮测试 Subagent 复测。
   - 当 `bugs` 与待落地 `optimizations` 全部清零，跳出循环进入发布阶段。
   - 若第 3 轮仍有未解决的阻塞项，停止循环并向用户汇报残留项、截图与根因，不强行上传。
4. **自动上传与发布**
   - **小程序前端**：执行 `pnpm run deploy:weapp -- --build`（基于 `miniprogram-ci` 自动上传至微信公众平台开发版/体验版）。
   - **后端（若本轮改动涉及 `apps/server`）**：通过 `deploy/agent-deploy.sh deploy` 或 GitHub Actions `deploy` 发布并确认健康检查与版本自检通过。

## 3. 远程异步入口（手机提需求 → 自动上传体验版）

当不在电脑前时，可复用同一条发布底座，无需人工回到本机再点上传：

1. 手机打开 GitHub App，选择「派给 superagent 的任务」模板（`.github/ISSUE_TEMPLATE/task.md`）提 Issue。
2. `superagent` 在独立分支改代码、提 PR，由 `.github/workflows/ci.yml` 自动完成校验、测试与构建。
3. PR 合并进 `main` 且涉及小程序文件时，`.github/workflows/weapp-upload.yml` 自动调用 `deploy/weapp-upload.cjs --build`（`robot=2`，与本机 `robot=1` 区分）上传体验版。
   - 前置一次性配置：在 GitHub 仓库 Secrets 中添加 `WEAPP_UPLOAD_KEY`（内容为本机 `deploy/.secrets/private.wx3567e523d83206e4.key`），并在微信公众平台关闭上传 IP 白名单（GitHub Actions 出口 IP 不固定）。
   - 云端工作流不运行本机微信开发者工具冒烟（`qa:weapp`），如需模拟器/真机深度验收，回家后在本地补跑一次即可。

## 4. 硬性红线（必须停下先问用户）

- 涉及不可逆数据库迁移（`prisma migrate deploy`）、停库、删数据。
- 缺少小程序上传私钥（`deploy/.secrets/private.wx3567e523d83206e4.key`）或微信开发者工具未开启服务端口。
- 涉及大方向产品改动或付费/对外发消息操作。
