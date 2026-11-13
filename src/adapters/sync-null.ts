import type { SyncPort } from './ports';

export function createNullSync(): SyncPort {
  return {
    state: () => 'disabled',
    subscribe: () => () => undefined,
    pull: async () => ({ ok: true, value: null }),
    push: async () => ({ kind: 'rejected', detail: 'Sync is not configured in this build.' }),
  };
}
