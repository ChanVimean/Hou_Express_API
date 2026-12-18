-- CreateTable
CREATE TABLE `customer_lead_sequences` (
    `key` VARCHAR(50) NOT NULL,
    `value` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
