import type { PluginMockScenario } from '../sdk.js';
import { computeTasksContentHash, type TasksData, type TasksDataConfig } from './types.js';

const MOCK_REF_DATE = '2026-12-22';

function buildScenario(
  id: string,
  label: string,
  data: TasksData
): PluginMockScenario<TasksDataConfig, TasksData> {
  return {
    id,
    label,
    getData() {
      const openCount = data.items.filter((i) => !i.completed).length;
      return {
        data,
        contentHash: computeTasksContentHash(data),
        summary: `${data.listName}: ${openCount} open`,
      };
    },
  };
}

export const TASKS_MOCK_SCENARIOS: PluginMockScenario<TasksDataConfig, TasksData>[] = [
  buildScenario('busy-workday', 'Busy Workday (Mixed Due Dates)', {
    provider: 'ha-todo',
    listName: 'Work & Home',
    referenceDate: MOCK_REF_DATE,
    isMock: true,
    items: [
      { id: 'w1', title: 'Submit quarterly expense report', completed: false, dueDate: '2026-12-20', priority: 1 },
      { id: 'w2', title: 'Review PCB Rev 3 Gerber & BOM', completed: false, dueDate: '2026-12-22', priority: 1 },
      { id: 'w3', title: 'Call dentist to confirm appointment', completed: false, dueDate: '2026-12-22', priority: 2 },
      { id: 'w4', title: 'Buy coffee beans & oat milk', completed: false, dueDate: '2026-12-23' },
      { id: 'w5', title: 'Renew SBB Half Fare travelcard', completed: false, dueDate: '2026-12-28', priority: 2 },
      { id: 'w6', title: 'Back up NAS photos to offsite drive', completed: false },
      { id: 'w7', title: 'Update Home Assistant firmware', completed: true, dueDate: '2026-12-22' },
      { id: 'w8', title: 'Order CR2450 coin cells', completed: true, dueDate: '2026-12-21' },
    ],
  }),

  buildScenario('overdue-alert', 'Overdue & High Priority', {
    provider: 'caldav',
    listName: 'Urgent Tasks',
    referenceDate: MOCK_REF_DATE,
    isMock: true,
    items: [
      { id: 'u1', title: 'Pay electricity bill before penalty', completed: false, dueDate: '2026-12-19', priority: 1 },
      { id: 'u2', title: 'Send signed lease addendum', completed: false, dueDate: '2026-12-21', priority: 1 },
      { id: 'u3', title: 'Pick up parcel from Postomat', completed: false, dueDate: '2026-12-22', priority: 1 },
      { id: 'u4', title: 'Prepare sprint demo slides', completed: false, dueDate: '2026-12-22', priority: 2 },
      { id: 'u5', title: 'Book winter tire check', completed: false, dueDate: '2026-12-24' },
    ],
  }),

  buildScenario('shopping-list', 'Shopping List (Flat, No Due Dates)', {
    provider: 'ha-todo',
    listName: 'Shopping List',
    referenceDate: MOCK_REF_DATE,
    isMock: true,
    items: [
      { id: 's1', title: 'Sourdough bread', completed: false },
      { id: 's2', title: 'Free-range eggs (12)', completed: false },
      { id: 's3', title: 'Cherry tomatoes', completed: false },
      { id: 's4', title: 'Gruyère cheese', completed: false },
      { id: 's5', title: 'Fresh basil & garlic', completed: false },
      { id: 's6', title: 'Sparkling water (6-pack)', completed: true },
      { id: 's7', title: 'Olive oil', completed: true },
    ],
  }),

  buildScenario('all-done', 'All Caught Up (Empty)', {
    provider: 'ha-todo',
    listName: 'Today',
    referenceDate: MOCK_REF_DATE,
    isMock: true,
    items: [
      { id: 'd1', title: 'Morning standup notes', completed: true, dueDate: '2026-12-22' },
      { id: 'd2', title: 'Water balcony plants', completed: true, dueDate: '2026-12-22' },
    ],
  }),
];
