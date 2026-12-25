# FamilyTrip

- 改完必跑 `pnpm run verify`。
- 客户端默认连线上后端，本地联调需显式设置 `API_BASE_URL=http://127.0.0.1:3000/api`。
- 用户文案面向家庭长辈与孩子：简体中文口语、无技术词、不堆 emoji。
- 生产严禁触碰同机其他服务（:3000/:5050）；数据库迁移、停库、删数据前必须人工确认。
- 版本修改完成后按 `docs/AGENT_LOOP.md` 走闭环：自动调用测试 Subagent 跑 `pnpm run qa:weapp`（及对应 H5 探针），把 Bug 与优化清单分派前端/后端 Subagent 修复并回归（最多 3 轮），全部通过后执行 `pnpm run deploy:weapp -- --build` 自动上传小程序版本（涉及后端且无迁移时同步发布后端）。
