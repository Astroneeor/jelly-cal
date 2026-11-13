import type { CalendarPort } from './ports';

/** Disabled stub: no OAuth code, no tokens, no network. */
export const googleCalendar: CalendarPort = {
  id: 'google',
  enabled: false,
  disabledReason: 'Google Calendar needs OAuth to be configured on a server. Use ICS import and export instead.',
  importAnchors: () => Promise.resolve({ anchors: [], issues: [], skipped: { outsideDay: 0, ownBlocks: 0 } }),
  exportDay: () => Promise.resolve(''),
};
