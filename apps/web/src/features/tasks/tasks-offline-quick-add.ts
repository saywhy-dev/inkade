import type { CreateTaskInput, TaskRecord } from "@inkade/core";

export async function createQuickAddTaskOffline(params: {
  readonly input: CreateTaskInput;
  readonly createLocalFirst: (input: CreateTaskInput) => Promise<{ readonly task: TaskRecord | null }>;
  readonly unavailableMessage: string;
}): Promise<TaskRecord> {
  const res = await params.createLocalFirst(params.input);
  if (!res.task) throw new Error(params.unavailableMessage);
  return res.task;
}
