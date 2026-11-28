-- Additive index for agent-sent message history and reporting.
CREATE INDEX `messages_agent_id_sentAt_idx` ON `messages`(`agent_id`, `sentAt`);
