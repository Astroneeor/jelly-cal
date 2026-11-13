/** Creating a day: the document for a date, optionally filled from a built-in template. */
import type { Anchor, FlexTask, IanaZone, ScheduleDoc } from '../domain/types';
import { gapId } from '../domain/gaps';
import { buildHorizon, wallToMinute } from '../time/zone';
import type { HorizonError } from '../time/zone';

export const dayId = (date: string) => `day-${date}`;

interface TemplateAnchor { readonly key: string; readonly title: string; readonly from: string; readonly to: string }
interface TemplateTask extends Omit<FlexTask, 'id' | 'placement'> { readonly key: string; readonly between?: readonly [string | null, string | null] }
export interface Template { readonly id: string; readonly name: string; readonly blurb: string; readonly anchors: readonly TemplateAnchor[]; readonly tasks: readonly TemplateTask[] }

const flex = (key: string, title: string, targetMin: number, minMin: number, maxMin: number, priority: number, weight: number, more: Partial<TemplateTask> = {}): TemplateTask =>
  ({ key, title, targetMin, minMin, maxMin, priority, weight, splittable: false, ...more });

/** All invented. Wall times are local to whatever zone the day is created in. */
export const TEMPLATES: readonly Template[] = [
  { id: 'blank', name: 'Blank day', blurb: 'Nothing fixed yet. Add the parts that cannot move, then the work that can.', anchors: [], tasks: [] },
  {
    id: 'study-gym', name: 'Study day with gym', blurb: 'A lecture, lunch, gym and dinner, with study blocks that stretch between them.',
    anchors: [
      { key: 'lecture', title: 'Lecture', from: '09:00', to: '10:30' },
      { key: 'lunch', title: 'Lunch', from: '12:30', to: '13:15' },
      { key: 'gym', title: 'Gym', from: '17:00', to: '18:00' },
      { key: 'dinner', title: 'Dinner', from: '19:00', to: '19:45' },
    ],
    tasks: [
      flex('review', 'Review lecture notes', 30, 20, 40, 1, 1, { between: [null, 'lecture'] }),
      flex('pset', 'Problem set', 150, 90, 210, 1, 1, { splittable: true, minChunkMin: 30 }),
      flex('essay', 'Essay draft', 120, 60, 180, 2, 2, { between: ['lunch', 'gym'] }),
      flex('reading', 'Reading', 60, 30, 90, 2, 1),
      flex('cards', 'Flashcards', 30, 15, 45, 3, 1, { between: ['dinner', null] }),
    ],
  },
  {
    id: 'work', name: 'Work day', blurb: 'Stand-up, lunch and a hard stop, with focus work around them.',
    anchors: [
      { key: 'standup', title: 'Stand-up', from: '09:30', to: '09:45' },
      { key: 'lunch', title: 'Lunch', from: '12:00', to: '12:45' },
      { key: 'pickup', title: 'School pickup', from: '15:30', to: '16:15' },
    ],
    tasks: [
      flex('focus', 'Focus work', 180, 120, 240, 1, 3, { splittable: true, minChunkMin: 45 }),
      flex('mail', 'Email and messages', 30, 15, 45, 2, 1),
      flex('admin', 'Admin', 45, 20, 60, 3, 1),
      flex('walk', 'Walk', 30, 20, 45, 2, 0, { between: ['lunch', 'pickup'] }),
    ],
  },
];

export type NewDayError = HorizonError | { kind: 'template-outside-window'; title: string };

export function newDay(spec: { date: string; zone: IanaZone; startWall: string; endWall: string; templateId: string }): { ok: true; value: ScheduleDoc } | { ok: false; error: NewDayError } {
  const h = buildHorizon(spec);
  if (!h.ok) return h;
  const template = TEMPLATES.find((t) => t.id === spec.templateId) ?? TEMPLATES[0]!;
  const anchors: Anchor[] = [];
  for (const a of template.anchors) {
    const s = wallToMinute(h.value, a.from);
    const e = wallToMinute(h.value, a.to);
    if (!s || !e || e.min <= s.min) return { ok: false, error: { kind: 'template-outside-window', title: a.title } };
    anchors.push({ id: `a-${a.key}`, title: a.title, startMin: s.min, endMin: e.min, source: 'template' });
  }
  const tasks: FlexTask[] = template.tasks.map(({ key, between, ...t }) => ({
    ...t,
    id: `t-${key}`,
    placement: between ? { kind: 'gaps', gapIds: [gapId(between[0] && `a-${between[0]}`, between[1] && `a-${between[1]}`)] } : { kind: 'auto' },
  }));
  return { ok: true, value: { schemaVersion: 1, id: dayId(spec.date), revision: 1, horizon: h.value, mode: 'proportional', breakFloorMin: 10, anchors, tasks, allocations: [] } };
}

export function horizonErrorText(e: NewDayError): string {
  switch (e.kind) {
    case 'bad-zone': return 'That time zone is not one this browser knows. Use an IANA name such as Europe/London.';
    case 'bad-date': return 'That date does not exist.';
    case 'bad-time': return 'Start and end need to be times like 07:00.';
    case 'too-long': return 'A day window can be 36 hours at most.';
    case 'template-outside-window': return `“${e.title}” in this template falls outside the hours you chose. Widen the day or start blank.`;
  }
}
