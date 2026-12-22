/*
  Warnings:

  - A unique constraint covering the columns `[username]` on the table `users` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `username` to the `users` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
-- Add username temporarily as nullable
ALTER TABLE `users`
ADD COLUMN `username` VARCHAR(50) NULL;

-- Backfill existing users
UPDATE `users`
SET `username` = CONCAT('user_', REPLACE(`id`, '-', ''))
WHERE `username` IS NULL;

-- Make username required
ALTER TABLE `users`
MODIFY COLUMN `username` VARCHAR(50) NOT NULL;

-- CreateTable
CREATE TABLE `merchant_profiles` (
    `id` CHAR(36) NOT NULL,
    `user_id` CHAR(36) NOT NULL,
    `business_name` VARCHAR(150) NOT NULL,
    `business_type` VARCHAR(100) NOT NULL,
    `business_phone` VARCHAR(20) NOT NULL,
    `business_email` VARCHAR(100) NOT NULL,
    `business_location` VARCHAR(255) NOT NULL,
    `approval_status` ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    `reviewed_by_id` CHAR(36) NULL,
    `reviewed_at` TIMESTAMP(0) NULL,
    `review_note` VARCHAR(500) NULL,
    `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` TIMESTAMP(0) NULL,

    UNIQUE INDEX `merchant_profiles_user_id_key`(`user_id`),
    INDEX `merchant_profiles_approval_status_idx`(`approval_status`),
    INDEX `merchant_profiles_reviewed_by_id_idx`(`reviewed_by_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `users_username_key` ON `users`(`username`);

-- AddForeignKey
ALTER TABLE `merchant_profiles` ADD CONSTRAINT `merchant_profiles_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `merchant_profiles` ADD CONSTRAINT `merchant_profiles_reviewed_by_id_fkey` FOREIGN KEY (`reviewed_by_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
