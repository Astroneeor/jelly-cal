/** Rounded-stroke icon set (2 px strokes, round caps), drawn on a 24 px grid. Decorative unless labelled by the parent. */
import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;
const S = (props: P & { children: React.ReactNode }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props} />
);

export const IChevL = (p: P) => <S {...p}><path d="M14.5 6 8.5 12l6 6" /></S>;
export const IChevR = (p: P) => <S {...p}><path d="m9.5 6 6 6-6 6" /></S>;
export const IChevD = (p: P) => <S {...p}><path d="m6 9.5 6 6 6-6" /></S>;
export const IPlus = (p: P) => <S {...p}><path d="M12 5v14M5 12h14" /></S>;
export const IClose = (p: P) => <S {...p}><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" /></S>;
export const ICheck = (p: P) => <S {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></S>;
export const ICal = (p: P) => <S {...p}><rect x="3.5" y="5" width="17" height="15.5" rx="4.5" /><path d="M8 3v4M16 3v4M3.5 10h17" /><circle cx="8.5" cy="14.5" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="14.5" r="1" fill="currentColor" stroke="none" /></S>;
export const IJelly = (p: P) => <S {...p}><path d="M5 17.5c-1.3-5 .2-11 7-11s8.3 6 7 11c-.4 1.6-1.6 2.5-3.2 2.5H8.2c-1.6 0-2.8-.9-3.2-2.5Z" /><path d="M8.5 9.5c.6-.9 1.5-1.4 2.6-1.5" /><circle cx="15.5" cy="13.5" r="1" fill="currentColor" stroke="none" /></S>;
export const IList = (p: P) => <S {...p}><path d="M9 6.5h11M9 12h11M9 17.5h11" /><circle cx="4.5" cy="6.5" r="1.3" /><circle cx="4.5" cy="12" r="1.3" /><circle cx="4.5" cy="17.5" r="1.3" /></S>;
export const ILayers = (p: P) => <S {...p}><path d="m12 3.5 8.5 4.5L12 12.5 3.5 8 12 3.5Z" /><path d="m3.5 12 8.5 4.5 8.5-4.5" /><path d="m3.5 16 8.5 4.5 8.5-4.5" /></S>;
export const IGear = (p: P) => <S {...p}><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M21.2 12h-2.4M5.2 12H2.8M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7M18.5 18.5l-1.7-1.7M7.2 7.2 5.5 5.5" /></S>;
export const ISun = (p: P) => <S {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M21.5 12h-2M4.5 12h-2M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4M18.7 18.7l-1.4-1.4M6.7 6.7 5.3 5.3" /></S>;
export const IMoon = (p: P) => <S {...p}><path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10Z" /></S>;
export const IAuto = (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor" stroke="none" /></S>;
export const IPin = (p: P) => <S {...p}><path d="M9 3.5h6l-1 5 3.5 3.5v1.5h-11V12L10 8.5l-1-5Z" /><path d="M12 13.5v7" /></S>;
export const ITrash = (p: P) => <S {...p}><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12a1.8 1.8 0 0 0 1.8 1.5h5.6a1.8 1.8 0 0 0 1.8-1.5l.9-12" /></S>;
export const ILock = (p: P) => <S {...p}><rect x="5" y="10.5" width="14" height="10" rx="3.5" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></S>;
export const IRefresh = (p: P) => <S {...p}><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4.5v4h-4" /></S>;
export const ICloudOff = (p: P) => <S {...p}><path d="M7 18.5h10a4 4 0 0 0 1.4-7.7A6 6 0 0 0 8 8.2 5 5 0 0 0 7 18.5Z" /><path d="m4 4 16 16" /></S>;
export const IMenu = (p: P) => <S {...p}><path d="M4 7h16M4 12h16M4 17h10" /></S>;
export const ISidebar = (p: P) => <S {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="4" /><path d="M9.5 4.5v15" /></S>;
export const IClock = (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></S>;
export const IMapPin = (p: P) => <S {...p}><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.3" /></S>;
export const IExternal = (p: P) => <S {...p}><path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v3.5a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2H10" /></S>;
export const ISparkle = (p: P) => <S {...p}><path d="M12 3.5c.6 4.2 2.3 5.9 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.6 5.9-2.3 6.5-6.5Z" /><path d="M18.5 16v4M16.5 18h4" /></S>;
export const IKeyboard = (p: P) => <S {...p}><rect x="2.5" y="6" width="19" height="12" rx="3.5" /><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14.5h8" /></S>;
export const ILogout = (p: P) => <S {...p}><path d="M14.5 4.5h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-3M10 16.5 5.5 12 10 7.5M5.5 12h10" /></S>;
export const IUser = (p: P) => <S {...p}><circle cx="12" cy="8.5" r="4" /><path d="M4.5 20.5c1-3.8 4-5.5 7.5-5.5s6.5 1.7 7.5 5.5" /></S>;
export const IAlert = (p: P) => <S {...p}><path d="M10.3 4.6 3 17.5a2 2 0 0 0 1.7 3h14.6a2 2 0 0 0 1.7-3L13.7 4.6a2 2 0 0 0-3.4 0Z" /><path d="M12 9.5v4M12 17h.01" /></S>;
export const IUndo = (p: P) => <S {...p}><path d="M8.5 5 4.5 9l4 4" /><path d="M4.5 9h9.5a5.5 5.5 0 0 1 0 11H10" /></S>;
export const IDrag = (p: P) => <S {...p}><circle cx="9" cy="7" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="7" r="1.2" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="9" cy="17" r="1.2" fill="currentColor" stroke="none" /><circle cx="15" cy="17" r="1.2" fill="currentColor" stroke="none" /></S>;
export const IGoogle = (p: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...p}>
    <path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 0 1-2.2 3.3v2.7h3.5c2.1-1.9 3.3-4.7 3.3-8Z" />
    <path fill="#34A853" d="M12 23c3 0 5.4-1 7.2-2.7l-3.5-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.2v2.8A11 11 0 0 0 12 23Z" />
    <path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.3V7.1H2.2a11 11 0 0 0 0 9.9l3.6-2.8Z" />
    <path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.1-3.1A11 11 0 0 0 2.2 7.1l3.6 2.8C6.7 7.3 9.1 5.4 12 5.4Z" />
  </svg>
);
