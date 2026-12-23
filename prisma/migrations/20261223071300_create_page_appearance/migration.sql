-- CreateTable
CREATE TABLE `page_appearances` (
    `id` CHAR(36) NOT NULL,
    `page` ENUM('LOGIN', 'REGISTER') NOT NULL,
    `area` ENUM('LEFT_BANNER') NOT NULL,
    `mediaType` ENUM('IMAGE', 'VIDEO') NOT NULL,
    `mediaUrl` VARCHAR(2048) NOT NULL,
    `redirectUrl` VARCHAR(2048) NULL,
    `displayMode` ENUM('COVER', 'CONTAIN') NOT NULL DEFAULT 'COVER',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `page_appearances_page_area_key`(`page`, `area`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
