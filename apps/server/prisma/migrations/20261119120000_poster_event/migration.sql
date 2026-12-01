-- ============================================================================
-- 2026-11-19 · P2-2 长图分享埋点（新增 poster_event）
-- ============================================================================
-- 需求来源：派发单 D-2026-11-19-01 §3（P2-2 分享埋点，数据侧建议）
--
-- 设计要点：
--   · 隐私：只存 trip_id / user_id / 长度分档 / 平台渠道枚举，**无封面标题正文列**；
--   · 幂等：唯一键 (scope, request_id) —— 同一次点击重复上报只落一行；
--   · request_id 可空：前端未带 X-Request-Id 时不启用幂等（与 idempotency.ts 语义一致）。
--     ⚠️ MySQL 唯一索引允许多个 NULL，故「无 requestId」的请求不会被误判为重复。
--   · 不写 change_log：埋点非客户端可见业务变更，避免同步游标假信号
--     （与邀请码懒生成同口径）。
--
-- ⚠️ 上线顺序：先 migrate deploy 再发新代码。埋点失败静默，缺表只丢埋点不影响分享功能，
--    但会持续报 1054，故仍应先迁移。
--
-- 回滚（DOWN）：
--   DROP TABLE `poster_event`;
--   ⚠️ 回滚丢失全部埋点历史；埋点为可丢数据，回滚影响可接受。
-- ============================================================================

-- CreateTable
CREATE TABLE `poster_event` (
    `id` BIGINT NOT NULL,
    `event_type` VARCHAR(32) NOT NULL,
    `user_id` BIGINT NOT NULL,
    `trip_id` BIGINT NOT NULL,
    `platform` VARCHAR(16) NULL,
    `channel` VARCHAR(16) NULL,
    `item_count_bucket` VARCHAR(16) NULL,
    `title_length_bucket` VARCHAR(16) NULL,
    `scope` VARCHAR(191) NOT NULL,
    `request_id` VARCHAR(64) NULL,

    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `uk_poster_event_scope_request`(`scope`, `request_id`),
    INDEX `idx_poster_event_type_time`(`event_type`, `created_at`),
    INDEX `idx_poster_event_trip`(`trip_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
