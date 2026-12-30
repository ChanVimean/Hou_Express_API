/*
  Warnings:

  - You are about to drop the column `business_email` on the `merchant_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `business_phone` on the `merchant_profiles` table. All the data in the column will be lost.
  - You are about to drop the column `business_type` on the `merchant_profiles` table. All the data in the column will be lost.
  - Made the column `business_type_id` on table `merchant_profiles` required. This step will fail if there are existing NULL values in that column.

*/
-- DropForeignKey
ALTER TABLE `merchant_profiles` DROP FOREIGN KEY `merchant_profiles_business_type_id_fkey`;

-- AlterTable
ALTER TABLE `merchant_profiles` DROP COLUMN `business_email`,
    DROP COLUMN `business_phone`,
    DROP COLUMN `business_type`,
    MODIFY `business_type_id` INTEGER NOT NULL;

-- AddForeignKey
ALTER TABLE `merchant_profiles` ADD CONSTRAINT `merchant_profiles_business_type_id_fkey` FOREIGN KEY (`business_type_id`) REFERENCES `business_types`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
