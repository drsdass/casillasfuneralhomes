/** The disposition codes shown in the DISP column of the TV Board. */
export const BOARD_DISP_OPTIONS = ['CVC', 'DMP', 'RNC', 'SHIP-OUT', 'CR/RES', 'CR/BUR', 'CR/SHIP-OUT', 'SHIP-IN', 'MEMORIAL'] as const
export type BoardDisp = (typeof BOARD_DISP_OPTIONS)[number]

export type BoardExtra = 'no' | 'yes' | 'confirmed'
export const BOARD_EXTRA_OPTIONS: { v: BoardExtra; label: string }[] = [{ v: 'no', label: 'No' }, { v: 'yes', label: 'Yes' }, { v: 'confirmed', label: 'Yes — confirmed' }]

/** What the board shows for flowers / birds / escort: what staff chose, else worked out from the case's orders and invoice lines. */
export function extraState(chosen: string | undefined, orderStatus: string | null | undefined, lineNames: string[] | undefined, re: RegExp): BoardExtra {
  if (chosen === 'no' || chosen === 'yes' || chosen === 'confirmed') return chosen
  if (orderStatus === 'confirmed' || orderStatus === 'delivered') return 'confirmed'
  if (orderStatus === 'ordered' || orderStatus === 'pending') return 'yes'
  return (lineNames ?? []).some((n) => re.test(n)) ? 'yes' : 'no'
}
export const FLOWERS_RE = /flower|spray|wreath|casket (cover|blanket)/i
export const BIRDS_RE = /dove|bird/i
export const ESCORT_RE = /escort|carriage|motorcycle|procession/i

/**
 * Ordered by what is NEXT for each case: the soonest visitation or service that has not happened yet.
 * Once a visitation is over, the case drops down to line up with its service date; a case with nothing left
 * ahead keeps its last date. Cases with no date yet go last.
 */
export function boardOrder<T extends { visits: { start: string; end?: string }[]; services: { start: string; end?: string }[]; visitationDate?: string; serviceDate?: string; lastName: string }>(rows: T[], now: Date = new Date()): T[] {
  const t = (x: string) => new Date(x).getTime()
  const when = (r: T): string | undefined => {
    const evs = [...r.visits, ...r.services]
    if (evs.length === 0) return r.visitationDate ?? r.serviceDate
    const over = (e: { start: string; end?: string }) => (e.end && t(e.end) > t(e.start) ? t(e.end) : t(e.start) + 3600_000) <= now.getTime()
    const ahead = evs.filter((e) => !over(e)).map((e) => e.start).sort((a, b) => t(a) - t(b))
    if (ahead.length) return ahead[0]
    return evs.map((e) => e.start).sort((a, b) => t(a) - t(b)).pop() // everything is over: keep its latest date
  }
  return [...rows].sort((a, b) => {
    const x = when(a), y = when(b)
    if (x && y) return t(x) - t(y) || a.lastName.localeCompare(b.lastName)
    if (x) return -1
    if (y) return 1
    return a.lastName.localeCompare(b.lastName)
  })
}

type Ev = { start: string; end: string; staff: string[]; label?: string; place?: string }
interface EvRow { boardDisp?: string; boardPlace?: string; visits: Ev[]; services: Ev[]; visitationDate?: string; visitationEnd?: string; visitationLocation?: string; serviceDate?: string; serviceLocation?: string }

/** The visitations and services to show: the calendar events when there are any, otherwise the date saved on the case itself. */
export function boardEventsOf(r: EvRow): { visits: Ev[]; services: Ev[] } {
  return {
    visits: r.visits.length > 0 ? r.visits : r.visitationDate ? [{ start: r.visitationDate, end: r.visitationEnd ?? r.visitationDate, staff: [], place: r.visitationLocation }] : [],
    services: r.services.length > 0 ? r.services : r.serviceDate ? [{ start: r.serviceDate, end: r.serviceDate, staff: [], place: r.serviceLocation }] : [],
  }
}

/**
 * Splits the board in two: cases that still have a visitation or service ahead of them (or nothing scheduled yet),
 * and cases whose services are all over but which are still open — waiting on cremation, shipping, burial, ashes ...
 * The second group is shown at the bottom, longest-waiting first.
 */
/** DISP codes where the visitation is normally the whole service (cremation, or shipping out), so once it is over the case is just waiting on the cremation, shipping or burial. */
export const NO_SERVICE_DISPS = ['SHIP-OUT', 'CR/SHIP-OUT', 'CR/RES', 'CR/BUR']

export function boardSplit<T extends EvRow & { lastName: string }>(rows: T[], now: Date): { current: T[]; waiting: T[]; doneAt: Map<T, string> } {
  const current: T[] = [], waiting: T[] = []
  const doneAt = new Map<T, string>()
  for (const r of rows) {
    const { visits, services } = boardEventsOf(r)
    const all = [...visits, ...services]
    const lastEnd = all.map((e) => (new Date(e.end) > new Date(e.start) ? e.end : e.start)).sort((a, b) => new Date(a).getTime() - new Date(b).getTime()).pop()
    const allOver = all.length > 0 && !!lastEnd && new Date(lastEnd) <= now
    // Staff can pin a case: 'bottom' always waits, 'top' always stays in the main list.
    // Otherwise: done = a service happened and nothing is ahead, or (no service on the case) the visitation is over
    // and the DISP says the body is being shipped, so no service is coming.
    let done = allOver && (services.length > 0 || NO_SERVICE_DISPS.includes(r.boardDisp ?? ''))
    if (r.boardPlace === 'bottom') done = true
    else if (r.boardPlace === 'top') done = false
    if (done) { waiting.push(r); doneAt.set(r, lastEnd ?? now.toISOString()) } else current.push(r)
  }
  waiting.sort((a, b) => (doneAt.get(a) as string).localeCompare(doneAt.get(b) as string) || a.lastName.localeCompare(b.lastName))
  return { current: boardOrder(current, now), waiting, doneAt }
}

export type EventPhase = 'now' | 'today' | 'done' | null

/** Where one visitation / service line is right now: happening (green), later today (yellow), already over (check), or another day (nothing). */
export function eventPhase(e: { start: string; end: string }, now: Date): EventPhase {
  const start = new Date(e.start)
  const end = new Date(e.end) > start ? new Date(e.end) : new Date(start.getTime() + 60 * 60 * 1000) // no end time entered: assume an hour
  if (now >= start && now < end) return 'now'
  if (now >= end) return 'done'
  return start.toDateString() === now.toDateString() ? 'today' : null
}
