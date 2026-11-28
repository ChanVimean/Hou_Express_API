CREATE TABLE `refresh_sessions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `expires_at` TIMESTAMP(0) NOT NULL,
  `revoked_at` TIMESTAMP(0) NULL,
  `created_at` TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE INDEX `refresh_sessions_token_hash_key` (`token_hash`),
  INDEX `refresh_sessions_user_id_revoked_at_idx` (`user_id`, `revoked_at`),
  INDEX `refresh_sessions_expires_at_idx` (`expires_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `refresh_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
