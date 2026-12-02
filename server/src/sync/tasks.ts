/** Google Tasks (read-only): task lists, then the tasks of each selected list. Polled every 5 minutes and on demand. */
import { sha256b64url } from '../crypto';
import type { Hub } from '../http/hub';
import type { Store, TaskRow } from '../db/types';
import type { GoogleApi } from '../google/client';
import { taskFromGoogle } from '../google/mapping';

export interface TaskSyncDeps {
  readonly store: Store;
  readonly hub: Hub;
  readonly api: (owner: string) => GoogleApi;
  readonly now?: () => number;
}

export class TaskSync {
  private readonly now: () => number;
  constructor(private readonly d: TaskSyncDeps) { this.now = d.now ?? Date.now; }

  /** Returns true (and publishes tasks-changed) when anything visible changed. */
  async sync(owner: string): Promise<boolean> {
    const api = this.d.api(owner);
    const lists = (await api.listTaskLists()).filter((l) => l.id).map((l) => ({ googleId: l.id, title: l.title ?? '' }));
    await this.d.store.server((tx) => tx.syncTaskLists(owner, lists));
    const all = await this.d.store.server((tx) => tx.taskLists(owner));
    const selected = all.filter((l) => l.selected);
    const perList: [string, Omit<TaskRow, 'ownerId' | 'listId'>[]][] = [];
    for (const l of selected) {
      const tasks = (await api.listTasks(l.googleId)).map(taskFromGoogle).filter((t): t is NonNullable<typeof t> => t !== null);
      perList.push([l.googleId, tasks]);
    }
    const fingerprint = sha256b64url(JSON.stringify([lists, selected.map((l) => l.googleId), perList]));
    return this.d.store.server(async (tx) => {
      for (const l of all) if (!l.selected) await tx.deleteListTasks(owner, l.googleId);
      for (const [listId, tasks] of perList) await tx.replaceTasks(owner, listId, tasks);
      const prev = await tx.syncState(owner, 'tasks');
      await tx.putSyncState({ ownerId: owner, resource: 'tasks', syncToken: fingerprint, windowStart: null, windowEnd: null, lastSyncAt: new Date(this.now()).toISOString(), lastError: null });
      const changed = prev?.syncToken !== fingerprint;
      if (changed) this.d.hub.publish(owner, { type: 'tasks-changed' });
      return changed;
    });
  }
}
