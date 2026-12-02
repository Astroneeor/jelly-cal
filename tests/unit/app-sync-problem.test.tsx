import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MockApi } from '../../src/api/mock';
import { syncProblem } from '../../src/app/logic';
import { SyncProblemBanner } from '../../src/app/ui/Chrome';

const cal = (name: string, sync: 'idle' | 'syncing' | 'error', selected = true) => ({ name, sync, selected });

describe('syncProblem', () => {
  it('is null when every shown calendar synced', () => {
    expect(syncProblem('ok', [cal('Work', 'idle'), cal('Home', 'syncing')])).toBeNull();
  });
  it('ignores errors on calendars that are not shown', () => {
    expect(syncProblem('ok', [cal('Work', 'idle'), cal('Gym', 'error', false)])).toBeNull();
  });
  it('explains a refusal of every calendar, pointing at the Calendar API', () => {
    const p = syncProblem('ok', [cal('Work', 'error'), cal('Home', 'error')])!;
    expect(p.kind).toBe('refused');
    expect(p.title).toBe('Google refused access to your calendars.');
    expect(p.detail).toMatch(/Google Calendar API is enabled/);
    expect(p.calendars).toEqual(['Work', 'Home']);
  });
  it('names the calendars when only some failed', () => {
    const p = syncProblem('ok', [cal('Work', 'error'), cal('Home', 'idle'), cal('Finance', 'error')])!;
    expect(p.kind).toBe('partial');
    expect(p.title).toBe("Couldn't sync Work and Finance.");
    expect(syncProblem('ok', [cal('A', 'error'), cal('B', 'error'), cal('C', 'error'), cal('D', 'error'), cal('E', 'idle')])!.title).toBe("Couldn't sync A, B and 2 more.");
  });
  it('needs_reconnect wins over calendar errors', () => {
    expect(syncProblem('needs_reconnect', [cal('Work', 'error')])!.kind).toBe('reconnect');
  });
});

describe('SyncProblemBanner', () => {
  const noop = () => {};
  it('renders a readable alert with Retry for a refusal', () => {
    const html = renderToStaticMarkup(<SyncProblemBanner problem={syncProblem('ok', [cal('Work', 'error')])!} onRetry={noop} onReconnect={noop} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-testid="sync-error-banner"');
    expect(html).toContain('Google refused access to your calendars.');
    expect(html).toContain('Google Calendar API is enabled');
    expect(html).toContain(' Retry</button>');
    expect(html).toContain('Reconnect Google');
  });
  it('shows a busy, disabled Retry while retrying', () => {
    const html = renderToStaticMarkup(<SyncProblemBanner problem={syncProblem('ok', [cal('Work', 'error')])!} retrying onRetry={noop} onReconnect={noop} />);
    expect(html).toMatch(/disabled=""[^>]*data-testid="sync-retry"|data-testid="sync-retry"[^>]*disabled=""/);
    expect(html).toContain('Retrying…');
  });
  it('keeps the reconnect banner (and its test id) for needs_reconnect', () => {
    const html = renderToStaticMarkup(<SyncProblemBanner problem={syncProblem('needs_reconnect', [])!} onRetry={noop} onReconnect={noop} />);
    expect(html).toContain('data-testid="reconnect-banner"');
    expect(html).toContain('>Reconnect<');
    expect(html).not.toContain('sync-retry');
  });
});

describe('MockApi sync scenarios', () => {
  it('syncerror marks every calendar as failed; syncpartial only Hiring and Finance', async () => {
    const all = await new MockApi({ scenario: ['syncerror'] }).listCalendars();
    expect(all.every((c) => c.sync === 'error')).toBe(true);
    const some = new MockApi({ scenario: ['syncpartial'] });
    const cals = await some.listCalendars();
    expect(cals.filter((c) => c.sync === 'error').map((c) => c.id).sort()).toEqual(['gc_finance', 'gc_hiring']);
    expect(syncProblem('ok', cals)!.kind).toBe('partial');
    some.setScenario([]);
    expect((await some.listCalendars()).every((c) => c.sync === 'idle')).toBe(true);
  });
});
