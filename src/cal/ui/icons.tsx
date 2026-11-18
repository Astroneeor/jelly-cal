import type { ReactNode } from 'react';

const base = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const I = (d: ReactNode) => () => <svg {...base}>{d}</svg>;

export const IconChevL = I(<path d="M10 3.5 5.5 8l4.5 4.5" />);
export const IconChevR = I(<path d="M6 3.5 10.5 8 6 12.5" />);
export const IconChevD = I(<path d="M3.5 6 8 10.5 12.5 6" />);
export const IconPlus = I(<path d="M8 3v10M3 8h10" />);
export const IconMenu = I(<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />);
export const IconX = I(<path d="M4 4l8 8M12 4l-8 8" />);
export const IconCheck = I(<path d="m3.5 8.5 3 3 6-7" />);
export const IconTrash = I(<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8" />);
export const IconPin = I(<><path d="M8 14s4.5-3.6 4.5-7.2a4.5 4.5 0 1 0-9 0C3.5 10.4 8 14 8 14Z" /><circle cx="8" cy="6.8" r="1.5" /></>);
export const IconText = I(<path d="M3 4.5h10M3 8h10M3 11.5h6" />);
export const IconRepeat = I(<path d="M3 7V6a2 2 0 0 1 2-2h7.5m0 0-2-2m2 2-2 2M13 9v1a2 2 0 0 1-2 2H3.5m0 0 2 2m-2-2 2-2" />);
export const IconClock = I(<><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></>);
export const IconGear = I(<><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6" /></>);
export const IconRefresh = I(<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.8h-2.8" />);
export const IconKeyboard = I(<><rect x="1.8" y="3.8" width="12.4" height="8.4" rx="1.6" /><path d="M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M5 9.5h6" /></>);
export const IconLock = I(<><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7" /></>);
export const IconAlert = I(<><path d="M8 2.5 14 13H2L8 2.5Z" /><path d="M8 6.5v3M8 11.3v.01" /></>);
export const IconOffline = I(<path d="M2 6.3a9 9 0 0 1 12 0M4.3 8.8a5.8 5.8 0 0 1 7.4 0M6.6 11.2a2.6 2.6 0 0 1 2.8 0M2.5 2.5l11 11" />);
export const IconSun = I(<><circle cx="8" cy="8" r="2.7" /><path d="M8 1.8v1.4M8 12.8v1.4M14.2 8h-1.4M3.2 8H1.8M12.4 3.6l-1 1M4.6 11.4l-1 1M12.4 12.4l-1-1M4.6 4.6l-1-1" /></>);
export const IconMoon = I(<path d="M13 9.4A5.5 5.5 0 0 1 6.6 3a5.5 5.5 0 1 0 6.4 6.4Z" />);

/** A soft blob: the jelly mark. */
export const IconJelly = () => (
  <svg {...base} strokeWidth={1.4}><path d="M3 11.2c-.8-3.2.3-6.7 3.2-7.6 2.4-.7 4.3.3 5.6 1.9 1.4 1.7 1.7 4.4.5 5.9-1.3 1.5-3.4 1.2-4.6.7-1.7-.7-3.9-.4-4.7-.9Z" /></svg>
);

export const GoogleG = () => (
  <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
    <path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.2-.2-1.8H9v3.4h4.8a4.1 4.1 0 0 1-1.8 2.7v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5Z" />
    <path fill="#34A853" d="M9 18c2.4 0 4.5-.8 5.9-2.2l-2.9-2.2c-.8.5-1.8.9-3 .9-2.3 0-4.3-1.6-5-3.7H1v2.300A9 9 0 0 0 9 18Z" />
    <path fill="#FBBC05" d="M4 10.800a5.400 5.400 0 0 1 0-3.600V4.900H1a9 9 0 0 0 0 8.200l3-2.300Z" />
    <path fill="#EA4335" d="M9 3.600c1.300 0 2.500.5 3.400 1.300l2.600-2.600A9 9 0 0 0 1 4.900l3 2.300c.7-2.100 2.700-3.600 5-3.600Z" />
  </svg>
);
export const IconPushpin = I(<path d="M10 2.4 13.6 6l-1.5.6-2.4 2.4.2 2.2-.9.9L5.4 8.6 2.4 11.6M6 6.2l-.2-2.1.9-.9" />);
