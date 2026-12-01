-- ============================================================================
-- 2026-11-19 · 心愿 ↔ 行程 多对多关联（新增 wish_trip）
-- ============================================================================
-- 需求来源：用户反馈（2026-11-19）
--   1. 关联的行程被删除后，心愿池仍显示「已成行」并指向已删行程；
--   2. 一个心愿需可同时关联多个行程（例：「赶海」今年青岛、明年厦门）。
--
-- 本迁移为**纯加法**：
--   · 新建 `wish_trip`（软删 + deleted_token 唯一键，与 wish_vote 同约定）；
--   · `wish.trip_id` 列**保留**（兼容旧客户端），语义降级为「最近一次关联的行程」，
--     由应用写路径同步维护；
--   · 从 `wish.trip_id` 回填有效关联（心愿未删 且 行程存在且未删）。
--     回填 id 直接复用 `wish.id`：改造前一个心愿至多一条关联，不会主键冲突，
--     且雪花 id 与 wish 同源，不会与后续 nextId() 撞号。
--   · 存量脏数据修复：`wish.trip_id` 指向已删/不存在行程的心愿，
--     清空 trip_id；其中 PLANNED 的退回 WANT（即本次缺陷的历史残留）。
--
-- 建表 / 外键 SQL 由 `prisma migrate diff --from-schema-datamodel <旧> \
--   --to-schema-datamodel <新> --script` 生成。唯一索引按项目 `uk_*` 约定
--   显式命名为 `uk_wish_trip`，与 schema.prisma 的 `@@unique(name)` 对齐
--   （b1_drift_fix 起的约定），避免下次 diff 报漂移。
--
-- ⚠️ 上线顺序：先 `prisma migrate deploy` 再发新代码。反过来新代码读写
--    `wish_trip` 会报表不存在（1146），表现为心愿池 / 删行程 500。
--    旧代码在新表存在时可正常运行（只是不维护 wish_trip），故先迁移后发版安全。
-- ============================================================================

-- CreateTable
CREATE TABLE `wish_trip` (
    `id` BIGINT NOT NULL,
    `wish_id` BIGINT NOT NULL,
    `trip_id` BIGINT NOT NULL,
    `created_by` BIGINT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deleted_at` DATETIME(3) NULL,
    `deleted_token` CHAR(36) NOT NULL DEFAULT '',

    INDEX `idx_wish_trip_trip`(`trip_id`, `deleted_at`),
    UNIQUE INDEX `uk_wish_trip`(`wish_id`, `trip_id`, `deleted_token`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `wish_trip` ADD CONSTRAINT `wish_trip_wish_id_fkey` FOREIGN KEY (`wish_id`) REFERENCES `wish`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wish_trip` ADD CONSTRAINT `wish_trip_trip_id_fkey` FOREIGN KEY (`trip_id`) REFERENCES `trip`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill：旧单关联 → wish_trip（仅有效关联）
INSERT INTO `wish_trip` (`id`, `wish_id`, `trip_id`, `created_by`, `created_at`, `updated_at`, `deleted_at`, `deleted_token`)
SELECT w.`id`, w.`id`, w.`trip_id`, w.`created_by`, NOW(3), NOW(3), NULL, ''
FROM `wish` w
INNER JOIN `trip` t ON t.`id` = w.`trip_id` AND t.`deleted_at` IS NULL
WHERE w.`trip_id` IS NOT NULL AND w.`deleted_at` IS NULL;

-- 存量修复：trip_id 指向已删 / 不存在的行程 → 清空；PLANNED 退回 WANT
UPDATE `wish` w
LEFT JOIN `trip` t ON t.`id` = w.`trip_id` AND t.`deleted_at` IS NULL
SET w.`status` = IF(w.`status` = 'PLANNED', 'WANT', w.`status`),
    w.`trip_id` = NULL,
    w.`updated_at` = NOW(3)
WHERE w.`trip_id` IS NOT NULL AND w.`deleted_at` IS NULL AND t.`id` IS NULL;
