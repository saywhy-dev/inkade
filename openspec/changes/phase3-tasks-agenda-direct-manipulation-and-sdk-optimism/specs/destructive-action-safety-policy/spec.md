# Spec Delta

## ADDED Requirements

### Requirement: Uniform Undo Safety Net for Task Delete, Batch Mutation, and Filtered Completion
Soft-deleting tasks, executing batch task updates, and completing tasks inside an uncompleted-filtered list SHALL provide an immediate `inkadeNotifier.withUndo` toast reversing the mutation on click without requiring confirmation dialogs.

#### Scenario: Deleting, batch-updating, or completing a task in an open-only list
- **WHEN** a user deletes a task, submits a batch task update, or checks off a task while viewing an uncompleted-only filter
- **THEN** the mutation applies immediately and surfaces a 5-second Undo toast that cleanly reverts the task state if clicked
