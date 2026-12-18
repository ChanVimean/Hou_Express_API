/*
  Warnings:

  - The values [INTERESTED,NEGOTIATION] on the enum `customer_leads_status` will be removed. If these variants are still used in the database, this will fail.

*/
-- AlterTable
ALTER TABLE `customer_leads` MODIFY `status` ENUM('NEW', 'FOLLOW_UP', 'CLOSE_SUCCESS', 'REJECT', 'PENDING') NOT NULL DEFAULT 'NEW';
