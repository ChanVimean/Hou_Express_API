# Task 05A · Messenger Automation Database Design

Status: proposal for review. No repository schema, migration or database has been changed.

## 1. Existing schema and access rules

- `FacebookPage` owns the local Page ID and has a unique `metaPageId`, nullable merchant owner, Page approval status, active flag and encrypted credential. Automation uses the local ID throughout and never copies credentials.
- `Conversation` belongs to a Page and is unique by `[pageId, customerPsid]`. It is the ordering and handover boundary. `Message` already deduplicates Meta messages by unique `metaMessageId` and links to the existing conversation. Automation reuses the persisted inbound message instead of duplicating its text, attachments or sender data.
- `User` uses `CHAR(36)` IDs for audit relationships. The existing role and permission models remain authoritative. Existing Inbox access grants the CEO visibility across Pages, scopes merchants to their own Pages and scopes company Inbox roles to company Pages. Automation management and template export must enforce the applicable existing authorizations and Page ownership on every operation. Inbox visibility alone does not grant automation editing. Keep the existing approval and authentication behavior.
- Inactive or unapproved Pages cannot run automation. An absent settings row and a settings row with `enabled = false` both mean disabled. Apply existing Messenger send eligibility and thread-control policy before outbound actions.

## 2. Proposed Prisma schema

Use one model file per model under `prisma/schema/models/` and one enum file per enum under `prisma/schema/enums/`. Use the existing MySQL datasource and `prisma7.config.ts`. The combined schema is shown below for review.

```prisma
enum AutomationTriggerKind {
  KEYWORD
  DEFAULT_REPLY
}

enum AutomationKeywordMatch {
  EXACT
  CONTAINS
}

enum AutomationSessionStatus {
  RUNNING
  PAUSED
  HUMAN_HANDOVER
  COMPLETED
  CANCELLED
  EXPIRED
}

enum AutomationEventSource {
  MESSENGER_MESSAGE
}

enum AutomationExecutionStatus {
  QUEUED
  RUNNING
  RETRY_WAIT
  SUCCEEDED
  SKIPPED
  FAILED
  NEEDS_REVIEW
}

enum AutomationJobStatus {
  QUEUED
  RUNNING
  RETRY_WAIT
  SUCCEEDED
  FAILED
  CANCELLED
  NEEDS_REVIEW
}

enum AutomationJobKind {
  CONTINUE_FLOW
  SEND_MESSENGER_REPLY
}

model AutomationSettings {
  pageId        String   @id
  enabled       Boolean  @default(false)
  pausedAt      DateTime? @db.DateTime(3)
  defaultFlowId String?
  updatedById   String?  @db.Char(36)
  createdAt     DateTime @default(now()) @db.DateTime(3)
  updatedAt     DateTime @updatedAt @db.DateTime(3)

  page        FacebookPage    @relation(fields: [pageId], references: [id], onDelete: Restrict)
  defaultFlow AutomationFlow? @relation("AutomationDefaultFlow", fields: [pageId, defaultFlowId], references: [pageId, id], onDelete: Restrict)
  updatedBy   User?           @relation("AutomationSettingsEditor", fields: [updatedById], references: [id], onDelete: SetNull)

  @@unique([pageId, defaultFlowId])
  @@index([updatedById])
  @@map("automation_settings")
}

model AutomationFlow {
  id                   String   @id @default(cuid())
  pageId               String
  name                 String   @db.VarChar(150)
  draftGraph           Json
  draftTriggers        Json
  draftFormatVersion   Int      @default(1) @db.UnsignedSmallInt
  draftRevision        Int      @default(1) @db.UnsignedInt
  publishedVersionNo   Int?     @db.UnsignedInt
  archivedAt           DateTime? @db.DateTime(3)
  sourceTemplateId     String?
  sourceTemplateRevision Int?   @db.UnsignedInt
  createdById          String?  @db.Char(36)
  updatedById          String?  @db.Char(36)
  createdAt            DateTime @default(now()) @db.DateTime(3)
  updatedAt            DateTime @updatedAt @db.DateTime(3)

  page             FacebookPage           @relation(fields: [pageId], references: [id], onDelete: Restrict)
  versions         AutomationFlowVersion[] @relation("AutomationVersions")
  publishedVersion AutomationFlowVersion?  @relation("AutomationCurrentVersion", fields: [pageId, id, publishedVersionNo], references: [pageId, flowId, number], onDelete: Restrict, onUpdate: Restrict)
  defaultFor       AutomationSettings?     @relation("AutomationDefaultFlow")
  sourceTemplate   AutomationTemplate?     @relation(fields: [sourceTemplateId], references: [id], onDelete: Restrict)
  createdBy        User?                   @relation("AutomationFlowCreator", fields: [createdById], references: [id], onDelete: SetNull)
  updatedBy        User?                   @relation("AutomationFlowEditor", fields: [updatedById], references: [id], onDelete: SetNull)

  @@unique([pageId, id])
  @@unique([pageId, id, publishedVersionNo])
  @@index([pageId, archivedAt, updatedAt])
  @@index([sourceTemplateId])
  @@index([createdById])
  @@index([updatedById])
  @@map("automation_flows")
}

model AutomationFlowVersion {
  pageId        String
  flowId        String
  number        Int      @db.UnsignedInt
  graph         Json
  formatVersion Int      @db.UnsignedSmallInt
  sealedAt      DateTime? @db.DateTime(3)
  publishedById String?  @db.Char(36)
  createdAt     DateTime @default(now()) @db.DateTime(3)

  flow        AutomationFlow        @relation("AutomationVersions", fields: [pageId, flowId], references: [pageId, id], onDelete: Restrict, onUpdate: Restrict)
  currentFor  AutomationFlow?       @relation("AutomationCurrentVersion")
  publishedBy User?                 @relation("AutomationPublisher", fields: [publishedById], references: [id], onDelete: SetNull)
  triggers    AutomationTrigger[]
  sessions    AutomationSession[]
  executions  AutomationExecution[]

  @@id([pageId, flowId, number])
  @@index([publishedById])
  @@map("automation_flow_versions")
}

model AutomationTrigger {
  id            String                  @id @default(cuid())
  pageId        String
  flowId        String
  versionNo     Int                     @db.UnsignedInt
  kind          AutomationTriggerKind
  matchMode     AutomationKeywordMatch?
  keyword       String?                 @db.VarChar(191)
  matchKey      String                  @db.VarChar(64)
  priority      Int                     @default(0)
  entryNodeId   String                  @db.VarChar(100)

  version AutomationFlowVersion @relation(fields: [pageId, flowId, versionNo], references: [pageId, flowId, number], onDelete: Restrict, onUpdate: Restrict)

  @@unique([pageId, flowId, versionNo, matchKey])
  @@index([pageId, kind, matchKey])
  @@map("automation_triggers")
}

model AutomationSession {
  id             String                  @id @default(cuid())
  pageId         String
  conversationId String
  flowId         String?
  versionNo      Int?                    @db.UnsignedInt
  status         AutomationSessionStatus
  activeSlot     Int?                    @db.UnsignedTinyInt
  currentNodeId  String?                 @db.VarChar(100)
  variables      Json?
  pausedAt       DateTime?               @db.DateTime(3)
  pausedById     String?                 @db.Char(36)
  expiresAt      DateTime?               @db.DateTime(3)
  endedAt        DateTime?               @db.DateTime(3)
  createdAt      DateTime                @default(now()) @db.DateTime(3)
  updatedAt      DateTime                @updatedAt @db.DateTime(3)

  conversation Conversation           @relation(fields: [pageId, conversationId], references: [pageId, id], onDelete: Restrict)
  version      AutomationFlowVersion? @relation(fields: [pageId, flowId, versionNo], references: [pageId, flowId, number], onDelete: Restrict, onUpdate: Restrict)
  pausedBy     User?                  @relation("AutomationSessionPauser", fields: [pausedById], references: [id], onDelete: SetNull)
  executions   AutomationExecution[]

  @@unique([pageId, conversationId, activeSlot])
  @@unique([pageId, conversationId, id])
  @@index([pageId, flowId, versionNo])
  @@index([status, expiresAt])
  @@index([pausedById])
  @@map("automation_sessions")
}

model AutomationExecution {
  id                BigInt                    @id @default(autoincrement()) @db.UnsignedBigInt
  pageId            String
  conversationId    String
  sessionId         String?
  flowId            String?
  versionNo         Int?                      @db.UnsignedInt
  source            AutomationEventSource
  eventKey          String                    @db.Char(64)
  inboundMessageId  String?
  status            AutomationExecutionStatus @default(QUEUED)
  outcomeCode       String?                   @db.VarChar(64)
  receivedAt        DateTime                  @default(now()) @db.DateTime(3)
  availableAt       DateTime                  @default(now()) @db.DateTime(3)
  startedAt         DateTime?                 @db.DateTime(3)
  finishedAt        DateTime?                 @db.DateTime(3)
  leaseToken        String?                   @db.Char(36)
  leaseExpiresAt    DateTime?                 @db.DateTime(3)
  updatedAt         DateTime                  @updatedAt @db.DateTime(3)

  conversation   Conversation           @relation(fields: [pageId, conversationId], references: [pageId, id], onDelete: Restrict)
  session        AutomationSession?     @relation(fields: [pageId, conversationId, sessionId], references: [pageId, conversationId, id], onDelete: Restrict)
  version        AutomationFlowVersion? @relation(fields: [pageId, flowId, versionNo], references: [pageId, flowId, number], onDelete: Restrict, onUpdate: Restrict)
  inboundMessage Message?               @relation(fields: [conversationId, inboundMessageId], references: [conversationId, id], onDelete: Restrict)
  jobs           AutomationJob[]

  @@unique([pageId, id])
  @@unique([pageId, source, eventKey])
  @@index([pageId, conversationId, id])
  @@index([pageId, conversationId, sessionId])
  @@index([pageId, flowId, versionNo])
  @@index([conversationId, inboundMessageId])
  @@index([status, availableAt, id])
  @@index([status, leaseExpiresAt])
  @@map("automation_executions")
}

model AutomationJob {
  id                String              @id @default(cuid())
  pageId            String
  executionId       BigInt              @db.UnsignedBigInt
  stepKey           String              @db.VarChar(100)
  kind              AutomationJobKind
  status            AutomationJobStatus @default(QUEUED)
  payload           Json?
  attemptCount      Int                 @default(0) @db.UnsignedSmallInt
  maxAttempts       Int                 @default(3) @db.UnsignedSmallInt
  attemptHistory    Json?
  availableAt       DateTime            @default(now()) @db.DateTime(3)
  lastAttemptAt     DateTime?           @db.DateTime(3)
  finishedAt        DateTime?           @db.DateTime(3)
  lastErrorCode     String?             @db.VarChar(64)
  providerMessageId String?             @db.VarChar(191)
  createdAt         DateTime            @default(now()) @db.DateTime(3)
  updatedAt         DateTime            @updatedAt @db.DateTime(3)

  execution AutomationExecution @relation(fields: [pageId, executionId], references: [pageId, id], onDelete: Restrict)

  @@unique([pageId, executionId, stepKey])
  @@index([pageId, executionId, status, availableAt])
  @@map("automation_jobs")
}

model AutomationTemplate {
  id            String   @id @default(cuid())
  key           String   @unique @db.VarChar(120)
  name          String   @db.VarChar(150)
  description   String?  @db.VarChar(500)
  graph         Json
  triggers      Json
  formatVersion Int      @default(1) @db.UnsignedSmallInt
  revision      Int      @default(1) @db.UnsignedInt
  archivedAt    DateTime? @db.DateTime(3)
  createdById   String?  @db.Char(36)
  updatedById   String?  @db.Char(36)
  createdAt     DateTime @default(now()) @db.DateTime(3)
  updatedAt     DateTime @updatedAt @db.DateTime(3)

  flows     AutomationFlow[]
  createdBy User? @relation("AutomationTemplateCreator", fields: [createdById], references: [id], onDelete: SetNull)
  updatedBy User? @relation("AutomationTemplateEditor", fields: [updatedById], references: [id], onDelete: SetNull)

  @@index([archivedAt, name])
  @@index([createdById])
  @@index([updatedById])
  @@map("automation_templates")
}
```

### Additions to existing models

Add these fields and candidate keys inside the indicated model. The composite keys on `Conversation` and `Message` allow new foreign keys to verify ownership alongside identity. Existing unique keys and foreign keys stay in place.

**`prisma/schema/models/facebook-page.prisma`**

```prisma
  automationSettings AutomationSettings?
  automationFlows    AutomationFlow[]
```

**`prisma/schema/models/conversation.prisma`**

```prisma
  automationSessions   AutomationSession[]
  automationExecutions AutomationExecution[]

  @@unique([pageId, id])
```

**`prisma/schema/models/message.prisma`**

```prisma
  automationExecutions AutomationExecution[]

  @@unique([conversationId, id])
```

**`prisma/schema/models/user.prisma`**

```prisma
  editedAutomationSettings  AutomationSettings[]    @relation("AutomationSettingsEditor")
  createdAutomationFlows    AutomationFlow[]        @relation("AutomationFlowCreator")
  editedAutomationFlows     AutomationFlow[]        @relation("AutomationFlowEditor")
  publishedAutomationFlows  AutomationFlowVersion[] @relation("AutomationPublisher")
  pausedAutomationSessions  AutomationSession[]     @relation("AutomationSessionPauser")
  createdAutomationTemplates AutomationTemplate[]   @relation("AutomationTemplateCreator")
  editedAutomationTemplates  AutomationTemplate[]   @relation("AutomationTemplateEditor")
```

## 3. Relationships, indexes and behavior

| Entity | Scope and purpose | Main keys and lookup paths |
|---|---|---|
| Settings | One row per Page. Stores opt-in, global pause and the selected default flow. | PK `pageId`. The composite FK verifies that the selected default flow belongs to that Page. |
| Flow | Page-owned editor draft and current published pointer. | `[pageId, id]` identifies a Page's flow. `[pageId, archivedAt, updatedAt]` supports listing. Pointer can only reference a version of this same flow. |
| Flow version | A numbered graph snapshot. The graph contains node and edge IDs, configuration and graph format version. | PK `[pageId, flowId, number]`. Existing sessions remain pinned to this identity across publishes. |
| Trigger | Immutable definition within a published snapshot. One row per normalized keyword/match mode or default trigger. | `[pageId, flowId, versionNo, matchKey]` prevents duplicate rules in a version. `[pageId, kind, matchKey]` supports exact matching. |
| Session | Runtime cursor and pause/handover for one conversation. | `[pageId, conversationId, activeSlot]` ensures one open session. `[pageId, conversationId, id]` is the execution FK target. `[status, expiresAt]` supports expiry scans. |
| Execution | One durable receipt and outcome per inbound event, including skips. | `[pageId, source, eventKey]` deduplicates inputs. `[pageId, conversationId, id]` orders and lists executions. status indexes support scheduled work and lease recovery. |
| Job | Durable action and retry record belonging to one execution on the same Page. | `[pageId, executionId, stepKey]` deduplicates a logical action. execution/status/due-time index supports job lookup after acquiring the execution. |
| Template | Shared library for authorized copying. No credentials, sessions, Page-specific IDs or customer data. | Unique catalog key. archive/name index for browsing. Editing access to the shared catalog needs an explicit authorization policy at implementation time. |

### Drafts, publishing and templates

- Autosave changes only `draftGraph`, `draftTriggers` and their metadata, using a conditional update against the caller's expected `draftRevision` and incrementing it. Explicit publish locks the flow, checks the expected draft revision and validates the graph and trigger references before allocating the next version number. In a single transaction, insert the snapshot and trigger rows, set `sealedAt`, then point the flow to the sealed version. No unsealed row should be committed by the publishing path. Failed validation or a competing publish leaves the current version intact.
- JSON graph validation belongs in the application. Require supported format and node types, unique IDs, existing edge endpoints and entry nodes, valid action shapes, and bounded execution of cycles. Snapshot runtime uses the version, never the draft. New sessions can use the new version immediately after publication. Active sessions keep their pinned nodes, edges and rules. Archive a flow to stop new entry. handle existing sessions through explicit drain or cancellation.
- Copy from a consistent snapshot of the template in a transaction after checking access to the target Page and the source template. Deep-copy graph and trigger definitions into a new draft, record source ID and revision for provenance, and leave `publishedVersionNo` unset. Subsequent template edits change only the library row and increment its revision. Copied flows never consult the library at runtime.
- Normalize keywords using a documented Unicode normalization, case-folding and whitespace policy. Store a lowercase SHA-256 digest of the match mode and canonical keyword as `matchKey`. Use the literal `default` for the single default trigger per version. The Page settings select at most one default flow, and its current sealed version must contain a default trigger. Validate this when choosing the flow and when republishing or archiving that default flow. Serialize changes to the Page default and changes to its selected flow using the same Page-level lock order. Clear or replace the setting in the same transaction if necessary.
- Route only through current sealed versions of unarchived flows when starting a session. For eligible inbound text, search exact rules and evaluate contains rules over that Page's current candidates. Sort by descending priority, exact before contains at equal priority, then stable trigger ID. Use the Page's default reply only if no keyword matches and there is no continuing session or human hold. No general-purpose index is expected to accelerate arbitrary substring matching.

### Session boundaries, handover and queue ordering

- Set `activeSlot = 1` for `RUNNING`, `PAUSED` and `HUMAN_HANDOVER`. set it to `NULL` for terminal statuses. The unique index permits multiple historical rows but only one open slot. A conversation may be paused or handed over before any flow begins, so a hold-only row can have no version. resuming such a hold closes it and releases the slot. A running session requires a pinned version. Resuming an existing flow keeps its version.
- `AutomationSettings.pausedAt` pauses a Page. session status pauses one conversation or records human handover. Use the existing authorization and Messenger policy for handover and resume. Automatic sending stays blocked while paused or handed over, even if an earlier execution has jobs queued. Recheck Page, conversation and handover state at the send boundary. An already dispatched call cannot be recalled.
- Use the Meta `mid` as the incoming identifier on both messaging and standby deliveries. Compute a SHA-256 digest of the exact identifier as `eventKey` and use the same `MESSENGER_MESSAGE` source for both. Persist the execution with its dedup key before acknowledging automation intake. duplicate-key conflict means retrieve the existing row and avoid new jobs. For the Messenger source, record a reference to its persisted inbound Message. Dispatch only customer messages. exclude echoes and agent sends. A future event kind will get its own source namespace.
- Intake and claim transactions acquire a row lock on the existing `Conversation` before inserting a receipt or claiming its head. Within one conversation, process the lowest execution ID that is not terminal. IDs give arrival order among committed receipts for that conversation under the lock. Delivery timestamps can be late or out of order. An execution waiting for backoff or operator reconciliation blocks later execution claims. Select candidate work via the due index, then verify the head under lock. Never skip to a later execution just because it is due. Different conversations can proceed independently.
- Claim the head with an expiring execution lease and unique lease token. Fence job/state writes and lease renewals with the claimant token. Release the transaction before making a network call. The owner runs only one job at a time for that execution. A stable `stepKey` identifies the specific logical action occurrence, including repeated visits to the same node. Claim a retry using the same job row, increment attempts and record a bounded, sanitized attempt history. Keep retries within one execution and use bounded backoff for known retryable failures.
- Give newly received events while disabled, paused, in handover or ineligible a durable `SKIPPED` outcome when they are evaluated. Do not replay skipped events automatically on resume. Pending jobs must recheck the gate. The worker can park work before any external send, or end it as a recorded skip/cancellation according to the product's pause semantics. A send with an unknown remote result moves to `NEEDS_REVIEW` and blocks that head until reconciled or explicitly terminated. database leases cannot make sending to Meta exactly-once after a crash or timeout.

## 4. Integrity constraints, deletion and limitations

### Requirements for the migration SQL

The following are part of the proposed schema. Prisma validation covers the declarative models. These additional checks and guards must be written and exercised in MySQL during the approved migration work.

| Area | Required enforcement |
|---|---|
| Sessions | `CHECK` requires `activeSlot <=> 1` with an open status and no `endedAt`, or NULL with a terminal status and non-NULL `endedAt`. Use write guards to require a complete version pair or both NULL, require a version for `RUNNING`, and forbid rebinding a pinned session. |
| Trigger shape | `DEFAULT_REPLY` requires the literal default key, with keyword and match mode NULL. `KEYWORD` requires a nonempty normalized keyword, match mode and lowercase 64-character digest. Verify digest derivation and node validity in the publish transaction. |
| Execution inputs and leases | A `CHECK` requires both lease fields for `RUNNING` and neither otherwise. Use write guards for a complete version pair or both NULL, `inboundMessageId` for the Messenger source, and agreement with the referenced session's pinned version when present. A pre-flow hold may have neither version field. |
| Job retries | `CHECK` requires `maxAttempts >= 1` and `attemptCount <= maxAttempts`. Validate coherent lease ownership, state transitions and retry scheduling in the transaction. |
| Template provenance | A write guard requires source ID and source revision together or both NULL. The copy transaction records the correct revision and enforces source/target authorization. |
| Immutable publish snapshots | Use MySQL triggers to prevent updates/deletes of sealed version content and inserts/updates/deletes of its triggers. Permit exactly one NULL-to-timestamp seal with graph, identity and format unchanged. For trigger edits before seal, check both OLD and NEW parent version when applicable. Serialize those checks with sealing on the parent version row. Use write guards on the current pointer and session/execution version references to require a sealed version. Audit-only user FK nulling on deletion does not alter the automation graph or routing behavior. |

- Domain foreign keys use `Restrict` on delete to prevent accidentally removing Page history, active work or copied-flow provenance. Archive flows and templates in normal use. Before approval, review how any existing hard-delete workflow for Pages, conversations or messages should handle dependent automation rows. For deliberate tenant purges use a reviewed, audited dependency-order procedure, remove jobs first, explicitly resolve active work and clear pointers before parent removal. Sealed snapshots require a restricted maintenance procedure for deletion. Audit-user links are optional and use `SetNull`.
- Retention must distinguish detailed job history from the event dedup ledger. Keep the execution key at least for the agreed redelivery and retry window. deleting it ends dedup for that event. Define retention and erasure policy before rollout. Avoid logging or storing tokens, raw webhook bodies or unnecessary customer content in job payloads, variables and attempt history. Record short error codes and timestamps. store Meta output IDs when available.
- MySQL uses a nullable unique slot because its unique indexes permit multiple NULLs. Where `CHECK` expressions contain nullable fields, write explicit NULL predicates or null-safe comparisons so `UNKNOWN` does not let invalid rows pass. Require MySQL 8.0.16+ for enforced checks and test the actual deployed engine/version. Use insert/update triggers as write guards for conditions involving foreign-key columns, because MySQL restricts combining CHECK constraints with foreign-key referential actions. Prisma schema alone cannot express the sealing triggers and cross-row state checks. Keep custom SQL in migration history and test replay on a disposable MySQL instance. [MySQL unique indexes](https://dev.mysql.com/doc/refman/8.0/en/create-index.html) · [MySQL CHECK constraints](https://dev.mysql.com/doc/refman/8.0/en/create-table-check-constraints.html) · [Custom SQL with Prisma Migrate](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/unsupported-database-features)
- Row locks are transactional. Retry deadlocks with bounded retries and consistent lock order. `SKIP LOCKED` may help candidate scanning if needed. Use the conversation lock and head recheck for ordering. JSON config fields are not used as foreign-key targets or queue indexes. Prisma Client exposes execution IDs as `bigint`. Serialize them as decimal strings when crossing a JSON boundary in future work. [MySQL locking reads](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html)
- Composite foreign keys prevent cross-Page references, including a trigger attached to another Page's version, an execution linked to another conversation's session or message, and a job attached to another Page's execution. Read isolation is still an authorization and query responsibility because these keys do not restrict who reads rows.
- Future comment automation can reuse versioned flows, the template library and namespaced event dedup. This proposal requires a Messenger conversation for every execution. Add a Page-scoped event target for comments that lack a conversation or PSID before adding comment event kinds. do not create a fake Inbox conversation. This task adds no comment intake, triggers or replies.

## 5. Proposed migration plan

1. Review the proposed models, permission ownership, retention, session pause semantics and SQL guards. Obtain approval before creating or applying a migration.
2. Split the approved definitions into the existing Prisma schema folders. Add the two existing-table candidate keys and inverse relations in the same change. Generate a create-only migration on a disposable development database with the repository's Prisma 7 CLI and `--config prisma7.config.ts`. Review table charset/collation and foreign-key column compatibility. Add the custom checks and triggers to the draft migration SQL.
3. On a disposable MySQL copy, replay migrations from empty and test an upgrade from the current schema with representative data. Verify the eight new tables, unchanged existing rows, unchanged ownership and login, disabled automation with missing settings, optional FK behavior, cross-Page rejection, concurrent session creation, version and trigger immutability, concurrent dedup and ordering, and lease recovery. Confirm the Prisma migration runner accepts the trigger definitions on the deployment engine.
4. After approval and backup, deploy the additive migration with the normal workflow. No backfill is needed. Existing Pages remain disabled. Review index creation and lock impact on `messages` and `conversations` before rollout. For rollback of application code, leave the additive migration and data in place unless a separately reviewed recovery procedure requires removal.

### Verification performed in 05A

- Validated the proposed definitions plus existing model additions in an isolated multi-file schema copy with the repository Prisma 7 CLI.
- Generated an offline schema-to-schema SQL diff. It proposed eight new tables, the intended foreign keys and supporting indexes, and no table or column drops.
- Live MySQL migration replay, custom SQL checks and concurrency tests remain pending migration approval.

