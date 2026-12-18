ALTER TABLE `automation_templates`
    ADD COLUMN `sourcePageId` VARCHAR(191) NULL,
    ADD INDEX `automation_templates_sourcePageId_idx`(`sourcePageId`),
    ADD CONSTRAINT `automation_templates_sourcePageId_fkey`
        FOREIGN KEY (`sourcePageId`) REFERENCES `facebook_pages`(`id`)
        ON DELETE SET NULL ON UPDATE CASCADE;
