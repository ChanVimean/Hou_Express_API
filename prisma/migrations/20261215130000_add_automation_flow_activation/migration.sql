ALTER TABLE `automation_flows`
  ADD COLUMN `isActive` BOOLEAN NOT NULL DEFAULT false,
  ADD INDEX `automation_flows_pageId_isActive_archivedAt_idx` (`pageId`, `isActive`, `archivedAt`);

CREATE TRIGGER automation_flow_active_bi BEFORE INSERT ON automation_flows FOR EACH ROW
BEGIN
  IF NEW.isActive AND (NEW.archivedAt IS NOT NULL OR NEW.publishedVersionNo IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An active flow must be published and unarchived';
  END IF;
END;

CREATE TRIGGER automation_flow_active_bu BEFORE UPDATE ON automation_flows FOR EACH ROW
BEGIN
  IF NEW.isActive AND (NEW.archivedAt IS NOT NULL OR NEW.publishedVersionNo IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An active flow must be published and unarchived';
  END IF;
END;

UPDATE `automation_settings` SET `enabled` = false WHERE `enabled` = true;
UPDATE `automation_settings` SET `defaultFlowId` = NULL WHERE `defaultFlowId` IS NOT NULL;
