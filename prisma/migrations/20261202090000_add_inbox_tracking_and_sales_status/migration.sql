-- AlterTable
ALTER TABLE `conversations`
    ADD COLUMN `assigned_agent_id` CHAR(36) NULL,
    ADD COLUMN `sales_status` ENUM('CLOSE_WIN', 'CLOSE_LOST', 'PENDING', 'NOT_QUALIFIED') NOT NULL DEFAULT 'PENDING',
    ADD COLUMN `sales_status_changed_by_id` CHAR(36) NULL,
    ADD COLUMN `sales_status_changed_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `messages` ADD COLUMN `first_seen_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `message_seen_receipts` (
    `id` VARCHAR(191) NOT NULL,
    `message_id` VARCHAR(191) NOT NULL,
    `agent_id` CHAR(36) NOT NULL,
    `opened_at` DATETIME(3) NOT NULL,
    `media_played_at` DATETIME(3) NULL,
    `seen_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `message_seen_receipts_message_id_agent_id_key`(`message_id`, `agent_id`),
    INDEX `message_seen_receipts_message_id_seen_at_idx`(`message_id`, `seen_at`),
    INDEX `message_seen_receipts_agent_id_seen_at_idx`(`agent_id`, `seen_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `conversations_pageId_assigned_agent_id_idx` ON `conversations`(`pageId`, `assigned_agent_id`);
CREATE INDEX `conversations_pageId_sales_status_idx` ON `conversations`(`pageId`, `sales_status`);

-- AddForeignKey
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_assigned_agent_id_fkey` FOREIGN KEY (`assigned_agent_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `conversations` ADD CONSTRAINT `conversations_sales_status_changed_by_id_fkey` FOREIGN KEY (`sales_status_changed_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `message_seen_receipts` ADD CONSTRAINT `message_seen_receipts_message_id_fkey` FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `message_seen_receipts` ADD CONSTRAINT `message_seen_receipts_agent_id_fkey` FOREIGN KEY (`agent_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
