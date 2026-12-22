import crypto from 'node:crypto';

export type TaskProvider = 'ha-todo' | 'caldav';

export interface NormalizedTaskItem {
  id: string;
  title: string;
  completed: boolean;
  /** Calendar date in YYYY-MM-DD (in hub timezone). */
  dueDate?: string;
  /** Optional local time HH:mm when due has a specific time component. */
  dueTime?: string;
  /** Normalized priority: 1 = high, 2 = medium, 3 = low. */
  priority?: 1 | 2 | 3;
  listName?: string;
}

export interface TasksData {
  provider: TaskProvider;
  listName: string;
  items: NormalizedTaskItem[];
  /** Pinned YYYY-MM-DD reference date for mock/saved snapshots so Overdue/Today labels stay frozen. */
  referenceDate?: string;
  isMock?: boolean;
}

export interface TasksDataConfig extends Record<string, unknown> {
  provider?: string;
  haEntityId?: string;
  caldavUrl?: string;
  caldavUsername?: string;
  caldavPassword?: string;
}

export function normalizeTaskProvider(raw: unknown): TaskProvider {
  return raw === 'caldav' ? 'caldav' : 'ha-todo';
}

export function computeTasksContentHash(data: Pick<TasksData, 'provider' | 'listName' | 'items'>): string {
  // Preserve upstream item order so sortBy='source' updates accurately when items are reordered.
  const canonical = {
    provider: data.provider,
    listName: data.listName,
    items: (data.items ?? []).map((it) => ({
      id: it.id,
      title: it.title,
      completed: Boolean(it.completed),
      dueDate: it.dueDate ?? '',
      dueTime: it.dueTime ?? '',
      priority: it.priority ?? 0,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 20);
}
