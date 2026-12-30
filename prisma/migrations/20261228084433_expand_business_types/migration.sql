-- AlterTable
ALTER TABLE `merchant_profiles`
ADD COLUMN `business_type_id` INTEGER NULL,
ADD COLUMN `other_business_type` VARCHAR(500) NULL;

-- CreateTable
CREATE TABLE
    `business_types` (
        `id` INTEGER NOT NULL AUTO_INCREMENT,
        `name` VARCHAR(100) NOT NULL,
        `is_active` BOOLEAN NOT NULL DEFAULT true,
        `is_other` BOOLEAN NOT NULL DEFAULT false,
        `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
        `updated_at` TIMESTAMP(0) NULL,
        UNIQUE INDEX `business_types_name_key` (`name`),
        PRIMARY KEY (`id`)
    ) DEFAULT CHARACTER
SET
    utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `merchant_profiles_business_type_id_idx` ON `merchant_profiles` (`business_type_id`);

-- AddForeignKey
ALTER TABLE `merchant_profiles` ADD CONSTRAINT `merchant_profiles_business_type_id_fkey` FOREIGN KEY (`business_type_id`) REFERENCES `business_types` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;