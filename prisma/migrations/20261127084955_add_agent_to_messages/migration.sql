-- AlterTable
ALTER TABLE `messages` ADD COLUMN `agent_id` CHAR(36) NULL;

-- AddForeignKey
ALTER TABLE `messages` ADD CONSTRAINT `messages_agent_id_fkey` FOREIGN KEY (`agent_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

