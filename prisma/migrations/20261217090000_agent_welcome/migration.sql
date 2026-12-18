ALTER TABLE `automation_settings`
  ADD COLUMN `agentWelcomeEnabled` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `agentWelcomeMessageTemplate` VARCHAR(2000) NULL;

CREATE TABLE `agent_claims` (
  `id` VARCHAR(191) NOT NULL PRIMARY KEY,
  `pageId` VARCHAR(191) NOT NULL,
  `conversationId` VARCHAR(191) NOT NULL,
  `agentId` CHAR(36) NOT NULL,
  `activeSlot` TINYINT UNSIGNED NULL DEFAULT 1,
  `welcomeStatus` ENUM('SKIPPED','PENDING','DISPATCHING','SENT','FAILED','NEEDS_REVIEW') NOT NULL,
  `providerMessageId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  UNIQUE INDEX `agent_claims_providerMessageId_key` (`providerMessageId`),
  UNIQUE INDEX `agent_claims_pageId_conversationId_activeSlot_key` (`pageId`, `conversationId`, `activeSlot`),
  CHECK (`activeSlot` IS NULL OR `activeSlot` = 1),
  CONSTRAINT `agent_claims_pageId_conversationId_fkey` FOREIGN KEY (`pageId`, `conversationId`)
    REFERENCES `conversations` (`pageId`, `id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
