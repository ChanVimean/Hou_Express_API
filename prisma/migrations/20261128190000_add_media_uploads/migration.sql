CREATE TABLE `media_uploads` (
  `id` VARCHAR(191) NOT NULL,
  `uploadId` VARCHAR(128) NOT NULL,
  `clientMessageId` VARCHAR(128) NULL,
  `conversationId` VARCHAR(191) NOT NULL,
  `agentId` CHAR(36) NOT NULL,
  `status` ENUM('UPLOADING','READY','CANCEL_REQUESTED','CANCELLED','SENDING','SENT','PARTIAL_SUCCESS','UNCERTAIN','FAILED','EXPIRED') NOT NULL DEFAULT 'UPLOADING',
  `result` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `cancellationRequestedAt` DATETIME(3) NULL,
  UNIQUE INDEX `media_uploads_uploadId_key` (`uploadId`),
  UNIQUE INDEX `media_uploads_clientMessageId_key` (`clientMessageId`),
  INDEX `media_uploads_conversationId_status_idx` (`conversationId`,`status`),
  INDEX `media_uploads_expiresAt_status_idx` (`expiresAt`,`status`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `temporary_attachments` (
  `id` VARCHAR(191) NOT NULL,
  `mediaUploadId` VARCHAR(191) NOT NULL,
  `storageKey` VARCHAR(255) NOT NULL,
  `originalName` VARCHAR(255) NOT NULL,
  `mimeType` VARCHAR(150) NOT NULL,
  `size` INT NOT NULL,
  `type` VARCHAR(20) NOT NULL,
  `deliveryStatus` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  `confirmedMessageId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `temporary_attachments_mediaUploadId_idx` (`mediaUploadId`),
  PRIMARY KEY (`id`),
  CONSTRAINT `temporary_attachments_mediaUploadId_fkey` FOREIGN KEY (`mediaUploadId`) REFERENCES `media_uploads` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
