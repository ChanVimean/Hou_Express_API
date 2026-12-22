-- CreateTable
CREATE TABLE
    `company_information` (
        `id` TINYINT UNSIGNED NOT NULL DEFAULT 1,
        `logo_path` VARCHAR(255) NULL,
        `name_km` VARCHAR(150) NOT NULL,
        `name_en` VARCHAR(150) NOT NULL,
        `email` VARCHAR(150) NOT NULL,
        `phone` VARCHAR(20) NOT NULL,
        `contact_person_name` VARCHAR(100) NULL,
        `contact_person_phone` VARCHAR(20) NULL,
        `address_km` TEXT NOT NULL,
        `address_latin` TEXT NOT NULL,
        `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
        `updated_at` TIMESTAMP(0) NULL,
        PRIMARY KEY (`id`),
        CONSTRAINT `chk_company_information_singleton` CHECK (`id` = 1)
    ) DEFAULT CHARACTER
SET
    utf8mb4 COLLATE utf8mb4_unicode_ci;