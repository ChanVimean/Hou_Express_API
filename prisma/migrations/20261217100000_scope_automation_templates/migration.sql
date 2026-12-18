ALTER TABLE `automation_templates` ADD COLUMN `ownerKey` VARCHAR(45) NULL;

-- Only an existing source Page is authoritative. Keep unscoped records for
-- flow provenance without exposing them in any template library.
UPDATE `automation_templates` AS t
JOIN `facebook_pages` AS p ON p.`id` = t.`sourcePageId`
SET t.`ownerKey` = CASE WHEN p.`merchantId` IS NULL THEN 'company'
  ELSE CONCAT('merchant:', p.`merchantId`) END;

ALTER TABLE `automation_templates`
  DROP INDEX `automation_templates_key_key`,
  DROP INDEX `automation_templates_archivedAt_name_idx`,
  ADD UNIQUE INDEX `automation_templates_ownerKey_key_key` (`ownerKey`, `key`),
  ADD INDEX `automation_templates_ownerKey_archivedAt_name_idx` (`ownerKey`, `archivedAt`, `name`);
