-- CreateTable
CREATE TABLE `customer_lead_activities` (
    `id` CHAR(36) NOT NULL,
    `customer_lead_id` CHAR(36) NOT NULL,
    `description` VARCHAR(500) NOT NULL,
    `type` VARCHAR(30) NOT NULL DEFAULT 'NOTE',
    `created_by_id` CHAR(36) NOT NULL,
    `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    INDEX `customer_lead_activities_customer_lead_id_created_at_idx`(`customer_lead_id`, `created_at`),
    INDEX `customer_lead_activities_created_by_id_idx`(`created_by_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customer_leads` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `shop_name` VARCHAR(150) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `area` VARCHAR(100) NOT NULL,
    `product_type` VARCHAR(100) NOT NULL,
    `estimated_daily_parcels` INTEGER NOT NULL,
    `current_courier` VARCHAR(100) NULL,
    `status` ENUM('NEW', 'FOLLOW_UP', 'INTERESTED', 'NEGOTIATION', 'CLOSE_SUCCESS', 'REJECT', 'PENDING') NOT NULL DEFAULT 'NEW',
    `responsible_salesperson_id` CHAR(36) NOT NULL,
    `created_by_id` CHAR(36) NOT NULL,
    `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` TIMESTAMP(0) NULL,

    UNIQUE INDEX `customer_leads_code_key`(`code`),
    INDEX `customer_leads_responsible_salesperson_id_idx`(`responsible_salesperson_id`),
    INDEX `customer_leads_created_by_id_idx`(`created_by_id`),
    INDEX `customer_leads_status_idx`(`status`),
    INDEX `customer_leads_shop_name_idx`(`shop_name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `customer_lead_activities` ADD CONSTRAINT `customer_lead_activities_customer_lead_id_fkey` FOREIGN KEY (`customer_lead_id`) REFERENCES `customer_leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_lead_activities` ADD CONSTRAINT `customer_lead_activities_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_leads` ADD CONSTRAINT `customer_leads_responsible_salesperson_id_fkey` FOREIGN KEY (`responsible_salesperson_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_leads` ADD CONSTRAINT `customer_leads_created_by_id_fkey` FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
