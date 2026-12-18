CREATE TABLE `automation_media` (
    `id` VARCHAR(191) NOT NULL,
    `pageId` VARCHAR(191) NULL,
    `storageId` CHAR(36) NOT NULL,
    `mediaType` VARCHAR(8) NOT NULL,
    `mimeType` VARCHAR(100) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `size` INTEGER UNSIGNED NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `automation_media_pageId_idx`(`pageId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `automation_media_pageId_fkey`
        FOREIGN KEY (`pageId`) REFERENCES `facebook_pages`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
