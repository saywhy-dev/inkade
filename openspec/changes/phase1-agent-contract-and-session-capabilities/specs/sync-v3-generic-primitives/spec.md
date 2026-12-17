# Spec Delta

## ADDED Requirements

### Requirement: Protected Token Ownership Field and Sync V3 Delegation Parity
`created_by_token_id` and `createdByTokenId` SHALL be enforced as protected server-managed fields rejected fail-closed by Sync V3 validation, and Sync V3 `thread_binding` mutations transitioning a delegated task binding into `running` SHALL execute the shared atomic task-promotion and `cancelRevertStatusId` update in the same transaction.

#### Scenario: Sync client attempts to forge token ownership on thread_binding
- **WHEN** a sync client pushes an `object.upsert`, `object.patch`, or `relation.mutate` (`thread_binding`) payload containing `created_by_token_id` or `createdByTokenId`
- **THEN** Sync V3 validation rejects the mutation fail-closed as a protected server-managed field

#### Scenario: Sync V3 pushes a running thread_binding update for a delegated task
- **WHEN** an authorized sync push updates or upserts a task's delegated `thread_binding` into `status = "running"` from `queued`
- **THEN** the server invokes the shared transactional task-promotion helper inside the sync transaction, atomically advancing an eligible task to `started` and recording `cancelRevertStatusId`
