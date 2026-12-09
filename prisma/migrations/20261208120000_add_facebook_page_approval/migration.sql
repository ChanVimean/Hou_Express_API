ALTER TABLE `facebook_pages`
    ADD COLUMN `merchantId` CHAR(36) NULL,
    ADD COLUMN `reviewedById` CHAR(36) NULL,
    ADD COLUMN `reviewedAt` DATETIME(3) NULL,
    ADD COLUMN `reviewNote` VARCHAR(500) NULL,
    ADD COLUMN `connectionStatus` ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    ALTER COLUMN `isActive` SET DEFAULT false;

UPDATE `facebook_pages` SET `connectionStatus` = 'APPROVED' WHERE `isActive` = true;

ALTER TABLE `facebook_pages`
    ADD INDEX `facebook_pages_merchantId_connectionStatus_isActive_idx` (`merchantId`, `connectionStatus`, `isActive`),
    ADD INDEX `facebook_pages_reviewedById_idx` (`reviewedById`),
    ADD CONSTRAINT `facebook_pages_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `facebook_pages_reviewedById_fkey` FOREIGN KEY (`reviewedById`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
