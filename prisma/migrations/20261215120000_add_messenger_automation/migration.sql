-- AlterTable
ALTER TABLE `conversations` ADD COLUMN `automationEpoch` BIGINT UNSIGNED NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `automation_executions` (
    `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    `pageId` VARCHAR(191) NOT NULL,
    `conversationId` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(191) NULL,
    `flowId` VARCHAR(191) NULL,
    `versionNo` INTEGER UNSIGNED NULL,
    `source` ENUM('MESSENGER_MESSAGE', 'MESSENGER_POSTBACK') NOT NULL,
    `eventKey` CHAR(64) NOT NULL,
    `inboundMessageId` VARCHAR(191) NULL,
    `actionPayload` VARCHAR(1000) NULL,
    `sourceTimestamp` DATETIME(3) NOT NULL,
    `pageEpoch` BIGINT UNSIGNED NOT NULL,
    `conversationEpoch` BIGINT UNSIGNED NOT NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'RETRY_WAIT', 'SUCCEEDED', 'SKIPPED', 'FAILED', 'NEEDS_REVIEW') NOT NULL DEFAULT 'QUEUED',
    `outcomeCode` VARCHAR(64) NULL,
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `availableAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `leaseToken` CHAR(36) NULL,
    `leaseExpiresAt` DATETIME(3) NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `automation_executions_pageId_conversationId_id_idx`(`pageId`, `conversationId`, `id`),
    INDEX `automation_executions_pageId_conversationId_sessionId_idx`(`pageId`, `conversationId`, `sessionId`),
    INDEX `automation_executions_pageId_flowId_versionNo_idx`(`pageId`, `flowId`, `versionNo`),
    INDEX `automation_executions_conversationId_inboundMessageId_idx`(`conversationId`, `inboundMessageId`),
    INDEX `automation_executions_status_availableAt_id_idx`(`status`, `availableAt`, `id`),
    INDEX `automation_executions_status_leaseExpiresAt_idx`(`status`, `leaseExpiresAt`),
    UNIQUE INDEX `automation_executions_pageId_id_key`(`pageId`, `id`),
    UNIQUE INDEX `automation_executions_pageId_source_eventKey_key`(`pageId`, `source`, `eventKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_flow_versions` (
    `pageId` VARCHAR(191) NOT NULL,
    `flowId` VARCHAR(191) NOT NULL,
    `number` INTEGER UNSIGNED NOT NULL,
    `graph` JSON NOT NULL,
    `formatVersion` SMALLINT UNSIGNED NOT NULL,
    `sealedAt` DATETIME(3) NULL,
    `publishedById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `automation_flow_versions_publishedById_idx`(`publishedById`),
    PRIMARY KEY (`pageId`, `flowId`, `number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_flows` (
    `id` VARCHAR(191) NOT NULL,
    `pageId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `draftGraph` JSON NOT NULL,
    `draftTriggers` JSON NOT NULL,
    `draftFormatVersion` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    `draftRevision` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `publishedVersionNo` INTEGER UNSIGNED NULL,
    `archivedAt` DATETIME(3) NULL,
    `sourceTemplateId` VARCHAR(191) NULL,
    `sourceTemplateRevision` INTEGER UNSIGNED NULL,
    `createdById` CHAR(36) NULL,
    `updatedById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `automation_flows_pageId_archivedAt_updatedAt_idx`(`pageId`, `archivedAt`, `updatedAt`),
    INDEX `automation_flows_sourceTemplateId_idx`(`sourceTemplateId`),
    INDEX `automation_flows_createdById_idx`(`createdById`),
    INDEX `automation_flows_updatedById_idx`(`updatedById`),
    UNIQUE INDEX `automation_flows_pageId_id_key`(`pageId`, `id`),
    UNIQUE INDEX `automation_flows_pageId_id_publishedVersionNo_key`(`pageId`, `id`, `publishedVersionNo`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_jobs` (
    `id` VARCHAR(191) NOT NULL,
    `pageId` VARCHAR(191) NOT NULL,
    `executionId` BIGINT UNSIGNED NOT NULL,
    `stepKey` VARCHAR(100) NOT NULL,
    `kind` ENUM('CONTINUE_FLOW', 'SEND_MESSENGER_REPLY') NOT NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'DISPATCHING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW') NOT NULL DEFAULT 'QUEUED',
    `payload` JSON NULL,
    `attemptCount` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `maxAttempts` SMALLINT UNSIGNED NOT NULL DEFAULT 3,
    `attemptHistory` JSON NULL,
    `availableAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastAttemptAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `lastErrorCode` VARCHAR(64) NULL,
    `dispatchToken` CHAR(36) NULL,
    `dispatchOutcome` ENUM('CONFIRMED_SENT', 'CONFIRMED_NOT_SENT', 'UNKNOWN') NULL,
    `dispatchSlot` TINYINT UNSIGNED NULL,
    `reconciliationRef` VARCHAR(191) NULL,
    `providerMessageId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `automation_jobs_pageId_executionId_status_availableAt_idx`(`pageId`, `executionId`, `status`, `availableAt`),
    UNIQUE INDEX `automation_jobs_pageId_executionId_stepKey_key`(`pageId`, `executionId`, `stepKey`),
    UNIQUE INDEX `automation_jobs_pageId_executionId_dispatchSlot_key`(`pageId`, `executionId`, `dispatchSlot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `pageId` VARCHAR(191) NOT NULL,
    `conversationId` VARCHAR(191) NOT NULL,
    `flowId` VARCHAR(191) NULL,
    `versionNo` INTEGER UNSIGNED NULL,
    `status` ENUM('RUNNING', 'PAUSED', 'HUMAN_HANDOVER', 'COMPLETED', 'CANCELLED', 'EXPIRED') NOT NULL,
    `activeSlot` TINYINT UNSIGNED NULL,
    `currentNodeId` VARCHAR(100) NULL,
    `variables` JSON NULL,
    `pausedAt` DATETIME(3) NULL,
    `pausedById` CHAR(36) NULL,
    `expiresAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `automation_sessions_pageId_flowId_versionNo_idx`(`pageId`, `flowId`, `versionNo`),
    INDEX `automation_sessions_status_expiresAt_idx`(`status`, `expiresAt`),
    INDEX `automation_sessions_pausedById_idx`(`pausedById`),
    UNIQUE INDEX `automation_sessions_pageId_conversationId_activeSlot_key`(`pageId`, `conversationId`, `activeSlot`),
    UNIQUE INDEX `automation_sessions_pageId_conversationId_id_key`(`pageId`, `conversationId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_settings` (
    `pageId` VARCHAR(191) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `runEpoch` BIGINT UNSIGNED NOT NULL DEFAULT 0,
    `pausedAt` DATETIME(3) NULL,
    `defaultFlowId` VARCHAR(191) NULL,
    `updatedById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `automation_settings_updatedById_idx`(`updatedById`),
    UNIQUE INDEX `automation_settings_pageId_defaultFlowId_key`(`pageId`, `defaultFlowId`),
    PRIMARY KEY (`pageId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_templates` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(120) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `description` VARCHAR(500) NULL,
    `graph` JSON NOT NULL,
    `triggers` JSON NOT NULL,
    `formatVersion` SMALLINT UNSIGNED NOT NULL DEFAULT 1,
    `revision` INTEGER UNSIGNED NOT NULL DEFAULT 1,
    `archivedAt` DATETIME(3) NULL,
    `createdById` CHAR(36) NULL,
    `updatedById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `automation_templates_key_key`(`key`),
    INDEX `automation_templates_archivedAt_name_idx`(`archivedAt`, `name`),
    INDEX `automation_templates_createdById_idx`(`createdById`),
    INDEX `automation_templates_updatedById_idx`(`updatedById`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `automation_triggers` (
    `id` VARCHAR(191) NOT NULL,
    `pageId` VARCHAR(191) NOT NULL,
    `flowId` VARCHAR(191) NOT NULL,
    `versionNo` INTEGER UNSIGNED NOT NULL,
    `kind` ENUM('KEYWORD', 'DEFAULT_REPLY') NOT NULL,
    `matchMode` ENUM('EXACT', 'CONTAINS') NULL,
    `keyword` VARCHAR(191) NULL,
    `matchKey` VARCHAR(64) NOT NULL,
    `priority` INTEGER NOT NULL DEFAULT 0,
    `entryNodeId` VARCHAR(100) NOT NULL,

    INDEX `automation_triggers_pageId_kind_matchKey_idx`(`pageId`, `kind`, `matchKey`),
    UNIQUE INDEX `automation_triggers_pageId_flowId_versionNo_matchKey_key`(`pageId`, `flowId`, `versionNo`, `matchKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `conversations_pageId_id_key` ON `conversations`(`pageId`, `id`);

-- CreateIndex
CREATE UNIQUE INDEX `messages_conversationId_id_key` ON `messages`(`conversationId`, `id`);

-- AddForeignKey
ALTER TABLE `automation_executions` ADD CONSTRAINT `automation_executions_pageId_conversationId_fkey` FOREIGN KEY (`pageId`, `conversationId`) REFERENCES `conversations`(`pageId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_executions` ADD CONSTRAINT `automation_executions_pageId_conversationId_sessionId_fkey` FOREIGN KEY (`pageId`, `conversationId`, `sessionId`) REFERENCES `automation_sessions`(`pageId`, `conversationId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_executions` ADD CONSTRAINT `automation_executions_pageId_flowId_versionNo_fkey` FOREIGN KEY (`pageId`, `flowId`, `versionNo`) REFERENCES `automation_flow_versions`(`pageId`, `flowId`, `number`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `automation_executions` ADD CONSTRAINT `automation_executions_conversationId_inboundMessageId_fkey` FOREIGN KEY (`conversationId`, `inboundMessageId`) REFERENCES `messages`(`conversationId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_flow_versions` ADD CONSTRAINT `automation_flow_versions_pageId_flowId_fkey` FOREIGN KEY (`pageId`, `flowId`) REFERENCES `automation_flows`(`pageId`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `automation_flow_versions` ADD CONSTRAINT `automation_flow_versions_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_flows` ADD CONSTRAINT `automation_flows_pageId_fkey` FOREIGN KEY (`pageId`) REFERENCES `facebook_pages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_flows` ADD CONSTRAINT `automation_flows_pageId_id_publishedVersionNo_fkey` FOREIGN KEY (`pageId`, `id`, `publishedVersionNo`) REFERENCES `automation_flow_versions`(`pageId`, `flowId`, `number`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `automation_flows` ADD CONSTRAINT `automation_flows_sourceTemplateId_fkey` FOREIGN KEY (`sourceTemplateId`) REFERENCES `automation_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_flows` ADD CONSTRAINT `automation_flows_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_flows` ADD CONSTRAINT `automation_flows_updatedById_fkey` FOREIGN KEY (`updatedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_jobs` ADD CONSTRAINT `automation_jobs_pageId_executionId_fkey` FOREIGN KEY (`pageId`, `executionId`) REFERENCES `automation_executions`(`pageId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_sessions` ADD CONSTRAINT `automation_sessions_pageId_conversationId_fkey` FOREIGN KEY (`pageId`, `conversationId`) REFERENCES `conversations`(`pageId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_sessions` ADD CONSTRAINT `automation_sessions_pageId_flowId_versionNo_fkey` FOREIGN KEY (`pageId`, `flowId`, `versionNo`) REFERENCES `automation_flow_versions`(`pageId`, `flowId`, `number`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `automation_sessions` ADD CONSTRAINT `automation_sessions_pausedById_fkey` FOREIGN KEY (`pausedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_settings` ADD CONSTRAINT `automation_settings_pageId_fkey` FOREIGN KEY (`pageId`) REFERENCES `facebook_pages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_settings` ADD CONSTRAINT `automation_settings_pageId_defaultFlowId_fkey` FOREIGN KEY (`pageId`, `defaultFlowId`) REFERENCES `automation_flows`(`pageId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_settings` ADD CONSTRAINT `automation_settings_updatedById_fkey` FOREIGN KEY (`updatedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_templates` ADD CONSTRAINT `automation_templates_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_templates` ADD CONSTRAINT `automation_templates_updatedById_fkey` FOREIGN KEY (`updatedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `automation_triggers` ADD CONSTRAINT `automation_triggers_pageId_flowId_versionNo_fkey` FOREIGN KEY (`pageId`, `flowId`, `versionNo`) REFERENCES `automation_flow_versions`(`pageId`, `flowId`, `number`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Local row invariants and guards requiring the MySQL engine.
ALTER TABLE automation_sessions ADD CONSTRAINT automation_session_active_slot_chk CHECK (
  (status IN ('RUNNING', 'PAUSED', 'HUMAN_HANDOVER') AND (activeSlot <=> 1) AND endedAt IS NULL)
  OR (status IN ('COMPLETED', 'CANCELLED', 'EXPIRED') AND activeSlot IS NULL AND endedAt IS NOT NULL)
);
ALTER TABLE automation_executions
  ADD CONSTRAINT automation_execution_event_shape_chk CHECK (
    eventKey REGEXP BINARY '^[0-9a-f]{64}$'
    AND (actionPayload IS NULL OR CHAR_LENGTH(actionPayload) > 0)
    AND (source <> 'MESSENGER_POSTBACK' OR actionPayload IS NOT NULL)
  ),
  ADD CONSTRAINT automation_execution_lease_chk CHECK (
    (status = 'RUNNING' AND leaseToken IS NOT NULL AND leaseExpiresAt IS NOT NULL)
    OR (status <> 'RUNNING' AND leaseToken IS NULL AND leaseExpiresAt IS NULL)
  );
ALTER TABLE automation_triggers ADD CONSTRAINT automation_trigger_shape_chk CHECK (
  (kind = 'DEFAULT_REPLY' AND matchMode IS NULL AND keyword IS NULL AND BINARY matchKey = 'default')
  OR (kind = 'KEYWORD' AND matchMode IS NOT NULL AND keyword IS NOT NULL
      AND CHAR_LENGTH(keyword) > 0 AND matchKey  REGEXP BINARY '^[0-9a-f]{64}$')
);
ALTER TABLE automation_jobs
  ADD CONSTRAINT automation_job_attempts_chk CHECK (maxAttempts >= 1 AND attemptCount <= maxAttempts),
  ADD CONSTRAINT automation_job_dispatch_shape_chk CHECK (
    (status <> 'DISPATCHING' OR
      (kind = 'SEND_MESSENGER_REPLY' AND dispatchToken IS NOT NULL AND dispatchOutcome IS NULL))
    AND (kind <> 'SEND_MESSENGER_REPLY' OR status <> 'SUCCEEDED' OR
      ((dispatchOutcome <=> 'CONFIRMED_SENT') AND providerMessageId IS NOT NULL))
    AND (kind <> 'SEND_MESSENGER_REPLY' OR status <> 'NEEDS_REVIEW' OR
      ((dispatchOutcome <=> 'UNKNOWN') AND dispatchToken IS NOT NULL))
    AND (kind = 'SEND_MESSENGER_REPLY' OR
      (dispatchToken IS NULL AND dispatchOutcome IS NULL AND providerMessageId IS NULL))
  );

CREATE TRIGGER automation_settings_bu BEFORE UPDATE ON automation_settings FOR EACH ROW
BEGIN
  IF NEW.pageId <> OLD.pageId THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation settings Page cannot change';
  END IF;
  IF NOT (NEW.enabled <=> OLD.enabled) OR NOT (NEW.pausedAt <=> OLD.pausedAt) THEN
    SET NEW.runEpoch = OLD.runEpoch + 1;
  ELSEIF NEW.runEpoch < OLD.runEpoch THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation Page epoch cannot decrease';
  END IF;
END;

CREATE TRIGGER automation_page_au AFTER UPDATE ON facebook_pages FOR EACH ROW
BEGIN
  IF NEW.isActive <> OLD.isActive OR NEW.connectionStatus <> OLD.connectionStatus
     OR NOT (NEW.merchantId <=> OLD.merchantId) THEN
    UPDATE automation_settings SET runEpoch = runEpoch + 1 WHERE pageId = NEW.id;
  END IF;
END;

CREATE TRIGGER automation_conversation_bu BEFORE UPDATE ON conversations FOR EACH ROW
BEGIN
  IF NEW.status <> OLD.status THEN
    SET NEW.automationEpoch = OLD.automationEpoch + 1;
  ELSEIF NEW.automationEpoch < OLD.automationEpoch THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation conversation epoch cannot decrease';
  END IF;
END;

CREATE TRIGGER automation_version_bi BEFORE INSERT ON automation_flow_versions FOR EACH ROW
BEGIN
  IF NEW.sealedAt IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Insert the version before sealing';
  END IF;
END;

CREATE TRIGGER automation_version_bu BEFORE UPDATE ON automation_flow_versions FOR EACH ROW
BEGIN
  IF OLD.sealedAt IS NOT NULL OR NEW.sealedAt IS NULL
     OR NOT (NEW.graph <=> OLD.graph)
     OR NEW.pageId <> OLD.pageId OR NEW.flowId <> OLD.flowId OR NEW.number <> OLD.number
     OR NEW.formatVersion <> OLD.formatVersion OR NOT (NEW.publishedById <=> OLD.publishedById)
     OR NEW.createdAt <> OLD.createdAt THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Version update only permits sealing without content changes';
  END IF;
END;

CREATE TRIGGER automation_version_bd BEFORE DELETE ON automation_flow_versions FOR EACH ROW
BEGIN
  IF OLD.sealedAt IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published version cannot be deleted';
  END IF;
END;

CREATE TRIGGER automation_trigger_bi BEFORE INSERT ON automation_triggers FOR EACH ROW
BEGIN
  DECLARE sealed DATETIME(3);
  SELECT v.sealedAt INTO sealed FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.flowId AND v.number = NEW.versionNo LOCK IN SHARE MODE;
  IF sealed IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published trigger cannot be changed';
  END IF;
END;

CREATE TRIGGER automation_trigger_bu BEFORE UPDATE ON automation_triggers FOR EACH ROW
BEGIN
  DECLARE sealed DATETIME(3);
  IF NEW.pageId <> OLD.pageId OR NEW.flowId <> OLD.flowId OR NEW.versionNo <> OLD.versionNo THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Trigger version cannot change';
  END IF;
  SELECT v.sealedAt INTO sealed FROM automation_flow_versions v
    WHERE v.pageId = OLD.pageId AND v.flowId = OLD.flowId AND v.number = OLD.versionNo LOCK IN SHARE MODE;
  IF sealed IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published trigger cannot be changed';
  END IF;
END;

CREATE TRIGGER automation_trigger_bd BEFORE DELETE ON automation_triggers FOR EACH ROW
BEGIN
  DECLARE sealed DATETIME(3);
  SELECT v.sealedAt INTO sealed FROM automation_flow_versions v
    WHERE v.pageId = OLD.pageId AND v.flowId = OLD.flowId AND v.number = OLD.versionNo LOCK IN SHARE MODE;
  IF sealed IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Published trigger cannot be changed';
  END IF;
END;

CREATE TRIGGER automation_flow_bi BEFORE INSERT ON automation_flows FOR EACH ROW
BEGIN
  IF (NEW.sourceTemplateId IS NULL) <> (NEW.sourceTemplateRevision IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Template provenance requires both fields';
  END IF;
  IF NEW.publishedVersionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.id AND v.number = NEW.publishedVersionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Current automation version must be sealed';
  END IF;
END;

CREATE TRIGGER automation_session_bi BEFORE INSERT ON automation_sessions FOR EACH ROW
BEGIN
  IF (NEW.flowId IS NULL) <> (NEW.versionNo IS NULL) OR (NEW.status = 'RUNNING' AND NEW.versionNo IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid automation session version';
  END IF;
  IF NEW.versionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.flowId AND v.number = NEW.versionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Session requires a sealed version';
  END IF;
END;

CREATE TRIGGER automation_flow_bu BEFORE UPDATE ON automation_flows FOR EACH ROW
BEGIN
  IF (NEW.sourceTemplateId IS NULL) <> (NEW.sourceTemplateRevision IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Template provenance requires both fields';
  END IF;
  IF NEW.publishedVersionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.id AND v.number = NEW.publishedVersionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Current automation version must be sealed';
  END IF;
END;

CREATE TRIGGER automation_session_bu BEFORE UPDATE ON automation_sessions FOR EACH ROW
BEGIN
  IF OLD.activeSlot IS NULL AND NEW.activeSlot IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Terminal automation session cannot be reopened';
  END IF;
  IF (NEW.flowId IS NULL) <> (NEW.versionNo IS NULL) OR (NEW.status = 'RUNNING' AND NEW.versionNo IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid automation session version';
  END IF;
  IF NEW.versionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.flowId AND v.number = NEW.versionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Session requires a sealed version';
  END IF;
  IF NEW.pageId <> OLD.pageId OR NEW.conversationId <> OLD.conversationId
     OR (OLD.versionNo IS NOT NULL AND (NOT (OLD.flowId <=> NEW.flowId) OR NOT (OLD.versionNo <=> NEW.versionNo))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation session scope or pinned version cannot change';
  END IF;
END;

CREATE TRIGGER automation_session_ai AFTER INSERT ON automation_sessions FOR EACH ROW
BEGIN
  IF NEW.status IN ('PAUSED', 'HUMAN_HANDOVER') THEN
    UPDATE conversations SET automationEpoch = automationEpoch + 1 WHERE id = NEW.conversationId;
  END IF;
END;

CREATE TRIGGER automation_session_au AFTER UPDATE ON automation_sessions FOR EACH ROW
BEGIN
  IF NEW.status <> OLD.status AND (NEW.status IN ('PAUSED', 'HUMAN_HANDOVER')
       OR OLD.status IN ('PAUSED', 'HUMAN_HANDOVER')) THEN
    UPDATE conversations SET automationEpoch = automationEpoch + 1 WHERE id = NEW.conversationId;
  END IF;
END;

CREATE TRIGGER automation_session_bd BEFORE DELETE ON automation_sessions FOR EACH ROW
BEGIN
  IF OLD.activeSlot IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Close the automation session before deletion';
  END IF;
END;

CREATE TRIGGER automation_settings_bd BEFORE DELETE ON automation_settings FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM automation_executions e WHERE e.pageId = OLD.pageId
    AND e.status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'NEEDS_REVIEW') LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Settle pending automation before deleting settings';
  END IF;
END;

CREATE TRIGGER automation_execution_bi BEFORE INSERT ON automation_executions FOR EACH ROW
BEGIN
  IF (NEW.flowId IS NULL) <> (NEW.versionNo IS NULL)
     OR (NEW.source = 'MESSENGER_MESSAGE' AND NEW.inboundMessageId IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid automation event references';
  END IF;
  IF NEW.source = 'MESSENGER_MESSAGE' AND NOT EXISTS (
    SELECT 1 FROM messages m WHERE m.id = NEW.inboundMessageId AND m.conversationId = NEW.conversationId
      AND m.senderType = 'CUSTOMER' AND BINARY SHA2(m.metaMessageId, 256) = BINARY NEW.eventKey
    LOCK IN SHARE MODE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Messenger receipt must reference the matching inbound message';
  END IF;
  IF NEW.versionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.flowId AND v.number = NEW.versionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Execution requires a sealed version';
  END IF;
  IF NEW.sessionId IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM automation_sessions h WHERE h.id = NEW.sessionId AND h.pageId = NEW.pageId
      AND h.conversationId = NEW.conversationId AND h.flowId <=> NEW.flowId AND h.versionNo <=> NEW.versionNo
    LOCK IN SHARE MODE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Execution version does not match its session';
  END IF;
  IF NEW.status NOT IN ('QUEUED', 'SKIPPED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'New execution must be queued or skipped';
  END IF;
  IF NEW.status = 'QUEUED' AND NOT EXISTS (
    SELECT 1 FROM facebook_pages p
    JOIN automation_settings a ON a.pageId = p.id
    JOIN conversations c ON c.pageId = p.id
    WHERE p.id = NEW.pageId AND c.id = NEW.conversationId
      AND p.isActive = true AND p.connectionStatus = 'APPROVED' AND c.status = 'OPEN'
      AND a.enabled = true AND a.pausedAt IS NULL
      AND a.runEpoch = NEW.pageEpoch AND c.automationEpoch = NEW.conversationEpoch
      AND NOT EXISTS (SELECT 1 FROM automation_sessions h
        WHERE h.pageId = p.id AND h.conversationId = c.id AND h.activeSlot = 1
          AND h.status IN ('PAUSED', 'HUMAN_HANDOVER') LOCK IN SHARE MODE)
    LOCK IN SHARE MODE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation intake is disabled or stale';
  END IF;
END;

CREATE TRIGGER automation_execution_bu BEFORE UPDATE ON automation_executions FOR EACH ROW
BEGIN
  IF (NEW.flowId IS NULL) <> (NEW.versionNo IS NULL)
     OR (NEW.source = 'MESSENGER_MESSAGE' AND NEW.inboundMessageId IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid automation event references';
  END IF;
  IF NEW.versionNo IS NOT NULL AND NOT EXISTS (SELECT 1 FROM automation_flow_versions v
    WHERE v.pageId = NEW.pageId AND v.flowId = NEW.flowId AND v.number = NEW.versionNo
      AND v.sealedAt IS NOT NULL LOCK IN SHARE MODE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Execution requires a sealed version';
  END IF;
  IF NEW.sessionId IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM automation_sessions h WHERE h.id = NEW.sessionId AND h.pageId = NEW.pageId
      AND h.conversationId = NEW.conversationId AND h.flowId <=> NEW.flowId AND h.versionNo <=> NEW.versionNo
    LOCK IN SHARE MODE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Execution version does not match its session';
  END IF;
  IF NEW.pageId <> OLD.pageId OR NEW.conversationId <> OLD.conversationId
     OR NEW.source <> OLD.source OR BINARY NEW.eventKey <> BINARY OLD.eventKey
     OR NOT (NEW.inboundMessageId <=> OLD.inboundMessageId)
     OR NEW.sourceTimestamp <> OLD.sourceTimestamp OR NOT (BINARY NEW.actionPayload <=> BINARY OLD.actionPayload)
     OR NEW.pageEpoch <> OLD.pageEpoch OR NEW.conversationEpoch <> OLD.conversationEpoch THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation receipt identity and intake epochs are immutable';
  END IF;
  IF OLD.status IN ('SUCCEEDED', 'SKIPPED', 'FAILED') AND NEW.status <> OLD.status THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Terminal automation execution cannot be reopened';
  END IF;
  IF NEW.status = 'RUNNING' AND (OLD.status <> 'RUNNING' OR NOT (NEW.leaseToken <=> OLD.leaseToken)
       OR NOT (NEW.leaseExpiresAt <=> OLD.leaseExpiresAt)) THEN
    IF OLD.status = 'NEEDS_REVIEW' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reconcile automation execution before it can run';
    END IF;
    IF (OLD.status = 'RUNNING' AND NOT (NEW.leaseToken <=> OLD.leaseToken)
         AND OLD.leaseExpiresAt > UTC_TIMESTAMP(3)) OR NEW.leaseExpiresAt <= UTC_TIMESTAMP(3) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation lease conflict or invalid expiry';
    END IF;
    IF OLD.status = 'RUNNING' AND NEW.leaseToken <=> OLD.leaseToken
       AND OLD.leaseExpiresAt <= UTC_TIMESTAMP(3) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Expired automation lease cannot be renewed';
    END IF;
    IF NOT (NEW.leaseToken <=> OLD.leaseToken) AND EXISTS (
      SELECT 1 FROM automation_jobs j WHERE j.pageId = NEW.pageId AND j.executionId = NEW.id
        AND j.status IN ('DISPATCHING', 'NEEDS_REVIEW') LOCK IN SHARE MODE
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Reconcile the interrupted outbound dispatch before claiming';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM facebook_pages p
      JOIN automation_settings a ON a.pageId = p.id
      JOIN conversations c ON c.pageId = p.id
      WHERE p.id = NEW.pageId AND c.id = NEW.conversationId
        AND p.isActive = true AND p.connectionStatus = 'APPROVED' AND c.status = 'OPEN'
        AND a.enabled = true AND a.pausedAt IS NULL
        AND a.runEpoch = NEW.pageEpoch AND c.automationEpoch = NEW.conversationEpoch
        AND NOT EXISTS (SELECT 1 FROM automation_sessions h
          WHERE h.pageId = p.id AND h.conversationId = c.id AND h.activeSlot = 1
            AND h.status IN ('PAUSED', 'HUMAN_HANDOVER') LOCK IN SHARE MODE)
      LOCK IN SHARE MODE
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Queued automation cannot run after a pause or handover';
    END IF;
    IF EXISTS (SELECT 1 FROM automation_executions earlier WHERE earlier.pageId = NEW.pageId
      AND earlier.conversationId = NEW.conversationId AND earlier.id < NEW.id
      AND earlier.status IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'NEEDS_REVIEW')) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Earlier conversation execution must settle first';
    END IF;
  END IF;
  IF NEW.status IN ('SUCCEEDED', 'SKIPPED', 'FAILED', 'RETRY_WAIT')
     AND NEW.status <> OLD.status AND EXISTS (
       SELECT 1 FROM automation_jobs j WHERE j.pageId = NEW.pageId AND j.executionId = NEW.id
         AND j.status IN ('DISPATCHING', 'NEEDS_REVIEW') LOCK IN SHARE MODE
     ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Settle unresolved outbound dispatch first';
  END IF;
END;

CREATE TRIGGER automation_job_bi BEFORE INSERT ON automation_jobs FOR EACH ROW
BEGIN
  IF NEW.status <> 'QUEUED' OR NEW.attemptCount <> 0 OR NEW.dispatchToken IS NOT NULL
     OR NEW.dispatchOutcome IS NOT NULL OR NEW.providerMessageId IS NOT NULL
     OR NEW.dispatchSlot IS NOT NULL OR NEW.reconciliationRef IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation jobs must start queued';
  END IF;
END;

CREATE TRIGGER automation_job_bu BEFORE UPDATE ON automation_jobs FOR EACH ROW
BEGIN
  SET NEW.dispatchSlot = IF(NEW.kind = 'SEND_MESSENGER_REPLY'
    AND NEW.status IN ('DISPATCHING', 'NEEDS_REVIEW'), 1, NULL);
  IF NEW.pageId <> OLD.pageId OR NEW.executionId <> OLD.executionId OR NEW.kind <> OLD.kind
     OR BINARY NEW.stepKey <> BINARY OLD.stepKey OR NOT (NEW.payload <=> OLD.payload)
     OR NEW.attemptCount < OLD.attemptCount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Automation job identity and action are immutable';
  END IF;
  IF OLD.kind = 'SEND_MESSENGER_REPLY' THEN
    IF NEW.status = 'RUNNING' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Outbound jobs require a durable dispatch reservation';
    END IF;
    IF OLD.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND (
        NEW.status <> OLD.status OR NOT (NEW.dispatchToken <=> OLD.dispatchToken)
        OR NOT (NEW.dispatchOutcome <=> OLD.dispatchOutcome)
        OR NOT (NEW.providerMessageId <=> OLD.providerMessageId)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Terminal outbound job cannot be reopened';
    END IF;
    IF NEW.status = 'DISPATCHING' AND OLD.status <> 'DISPATCHING' THEN
      IF OLD.status NOT IN ('QUEUED', 'RETRY_WAIT') OR NEW.attemptCount <> OLD.attemptCount + 1
         OR (OLD.dispatchToken IS NOT NULL AND NEW.dispatchToken <=> OLD.dispatchToken)
         OR NEW.providerMessageId IS NOT NULL OR OLD.availableAt > UTC_TIMESTAMP(3)
         OR NOT EXISTS (
           SELECT 1 FROM automation_executions e
           WHERE e.id = NEW.executionId AND e.pageId = NEW.pageId AND e.status = 'RUNNING'
             AND e.leaseExpiresAt > UTC_TIMESTAMP(3) AND e.leaseToken = NEW.dispatchToken
             AND EXISTS (
               SELECT 1 FROM facebook_pages p
               JOIN automation_settings a ON a.pageId = p.id
               JOIN conversations c ON c.pageId = p.id
               WHERE p.id = e.pageId AND c.id = e.conversationId
                 AND p.isActive = true AND p.connectionStatus = 'APPROVED' AND c.status = 'OPEN'
                 AND a.enabled = true AND a.pausedAt IS NULL
                 AND a.runEpoch = e.pageEpoch AND c.automationEpoch = e.conversationEpoch
                 AND NOT EXISTS (SELECT 1 FROM automation_sessions h
                   WHERE h.pageId = p.id AND h.conversationId = c.id AND h.activeSlot = 1
                     AND h.status IN ('PAUSED', 'HUMAN_HANDOVER') LOCK IN SHARE MODE)
               LOCK IN SHARE MODE
             )
           LOCK IN SHARE MODE
         ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Outbound dispatch requires a fresh valid lease and due job';
      END IF;
    ELSEIF NOT (NEW.dispatchToken <=> OLD.dispatchToken) OR NEW.attemptCount <> OLD.attemptCount THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only a new dispatch may change the outbound token or attempts';
    END IF;
    IF OLD.status = 'NEEDS_REVIEW' AND NEW.status <> OLD.status THEN
      IF NEW.reconciliationRef IS NULL OR CHAR_LENGTH(TRIM(NEW.reconciliationRef)) = 0
         OR (BINARY NEW.reconciliationRef <=> BINARY OLD.reconciliationRef) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Resolving unknown outbound results requires a new evidence reference';
      END IF;
    ELSEIF NOT (BINARY NEW.reconciliationRef <=> BINARY OLD.reconciliationRef) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Evidence reference can only change during reconciliation';
    END IF;
    IF OLD.status IN ('DISPATCHING', 'NEEDS_REVIEW') AND NEW.status <> OLD.status THEN
      IF NOT (
        (OLD.status = 'DISPATCHING' AND NEW.status = 'NEEDS_REVIEW' AND (NEW.dispatchOutcome <=> 'UNKNOWN'))
        OR (NEW.status = 'SUCCEEDED' AND (NEW.dispatchOutcome <=> 'CONFIRMED_SENT')
            AND NEW.providerMessageId IS NOT NULL AND CHAR_LENGTH(NEW.providerMessageId) > 0)
        OR (NEW.status IN ('RETRY_WAIT', 'FAILED', 'CANCELLED')
            AND (NEW.dispatchOutcome <=> 'CONFIRMED_NOT_SENT') AND NEW.providerMessageId IS NULL)
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Resolve unknown outbound result before retrying';
      END IF;
    ELSEIF OLD.status IN ('QUEUED', 'RETRY_WAIT') AND NEW.status NOT IN ('QUEUED', 'RETRY_WAIT', 'DISPATCHING', 'FAILED', 'CANCELLED') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid outbound transition';
    END IF;
  END IF;
END;

CREATE TRIGGER automation_job_bd BEFORE DELETE ON automation_jobs FOR EACH ROW
BEGIN
  IF OLD.status NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Settle the automation job before deletion';
  END IF;
END;

