-- CreateTable
CREATE TABLE `role_sidebar_menus` (
    `role_id` CHAR(36) NOT NULL,
    `menu_id` CHAR(36) NOT NULL,

    INDEX `role_sidebar_menus_menu_id_idx`(`menu_id`),
    PRIMARY KEY (`role_id`, `menu_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sidebar_menus` (
    `id` CHAR(36) NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `label` VARCHAR(100) NOT NULL,
    `parent_id` CHAR(36) NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `updated_at` TIMESTAMP(0) NULL,

    UNIQUE INDEX `sidebar_menus_key_key`(`key`),
    INDEX `sidebar_menus_parent_id_idx`(`parent_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `role_sidebar_menus` ADD CONSTRAINT `role_sidebar_menus_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `role_sidebar_menus` ADD CONSTRAINT `role_sidebar_menus_menu_id_fkey` FOREIGN KEY (`menu_id`) REFERENCES `sidebar_menus`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sidebar_menus` ADD CONSTRAINT `sidebar_menus_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `sidebar_menus`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
