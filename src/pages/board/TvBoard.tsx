import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useState, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useKeepAwake } from '@/lib/keepAwake'
import { useSession } from '@/context/SessionContext'
import { CUSTODY_STAGE_LABELS } from '@/types'
import { loadBoardData, type BoardData, type BoardRowData, type BoardEvent } from '@/lib/tvBoard'
import { format } from 'date-fns'
import { boardDay, boardRange, boardClock, casketTypeFromLines } from '@/lib/boardFormat'
import { BOARD_DISP_OPTIONS, boardSplit, boardEventsOf, eventPhase, extraState, FLOWERS_RE, BIRDS_RE, ESCORT_RE, type BoardExtra } from '@/lib/boardDisp'
import { ArrowLeft, Check, Clock, Printer } from 'lucide-react'
import { getCompanyName } from '@/lib/company'
import { featureTicked } from '@/lib/permissions'
import { BrandLogo } from '@/components/ui/BrandLogo'
import { shortLocationName } from '@/lib/company'

/**
 * Keeps everything on one screen: no scrolling down or sideways, however many cases or notes there are.
 * It shrinks the whole board just enough to fit (and lets text re-wrap wider as it shrinks), and re-checks
 * whenever something on the board changes, the TV is resized, or the list loads.
 */
export function FitToScreen({ children, safe = 2, bottom = 0, minScale = 0.2 }: { children: ReactNode; safe?: number; bottom?: number; minScale?: number }) {
  const widthOnly = minScale > 0.2 // computer view: every column fits across the screen, the list scrolls down
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)

  useLayoutEffect(() => {
    const b = box.current, el = inner.current
    if (!b || !el) return
    let raf = 0
    const fit = () => {
      // The room for the board is the box minus its padding (clientWidth/Height include it, which used to push the last column and last row off the screen).
      const cs = getComputedStyle(b)
      const W = b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), H0 = b.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
      // Leave a little spare height on a wall TV (it re-wraps text a moment after sizing, and TVs crop a sliver at the edge), so the last row is never cut.
      const H = widthOnly ? H0 : H0 * 0.965
      if (!W || !H) return
      // A phone is too narrow for every column: keep the text readable (at least half size) and let it swipe sideways.
      const floor = widthOnly && W < 900 ? Math.max(minScale, 0.5) : minScale
      let best = floor
      // From full size downwards, find the largest size where the board (re-wrapped to the wider space) fits.
      // It also grows past normal size (up to 1.8x) when there is room, so a lighter day is easier to read from across the room.
      for (let sc = widthOnly ? 1.2 : 1.8; sc >= floor; sc = Math.round((sc - (sc > 1.05 ? 0.05 : 0.025)) * 1000) / 1000) {
        el.style.width = `${W / sc}px`
        if ((widthOnly || el.scrollHeight * sc <= H) && el.scrollWidth * sc <= W + 1) { best = sc; break }
      }
      el.style.width = `${W / best}px`
      setScale((old) => (Math.abs(old - best) > 0.001 ? best : old))
    }
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fit) }
    fit()
    const mo = new MutationObserver(schedule) // rows appear, notes load, statuses change
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    window.addEventListener('resize', schedule)
    const tick = setInterval(schedule, 5000) // safety net
    return () => { mo.disconnect(); window.removeEventListener('resize', schedule); clearInterval(tick); cancelAnimationFrame(raf) }
  }, [minScale, widthOnly])

  return (
    <div ref={box} className={`board-fit flex-1 min-h-0 ${minScale > 0.2 ? 'overflow-auto' : 'overflow-hidden'}`} style={{ padding: `${safe * 0.5}vh ${safe}vw ${safe + bottom}vh` }}>
      <div ref={inner} className="board-inner" style={{ transform: `scale(${scale})`, transformOrigin: 'top left', ...(minScale > 0.2 ? { height: 'auto' } : {}) }}>{children}</div>
    </div>
  )
}

const LOC_COLORS = ['#34d399', '#fbbf24', '#38bdf8', '#c084fc', '#fb7185']
export const boardLocColors = (locations: { id: string; name: string }[]) => {
  const sorted = [...locations].sort((a, b) => a.name.localeCompare(b.name))
  return new Map(sorted.map((l, i) => [l.id, LOC_COLORS[i % LOC_COLORS.length]]))
}

/** The board itself. Used by the logged-in /board page and by a wall monitor's private /tv/<link> page. */
export function BoardView({ data, backTo, safe = 2, bottom = 0, canOpen = true }: { data: BoardData; backTo?: string; safe?: number; bottom?: number; canOpen?: boolean }) {
  useKeepAwake()
  const [now, setNow] = useState(new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])
  const [only, setOnly] = useState('')
  // Click a name and its whole row lights up; it clears by itself after a minute.
  const [sel, setSel] = useState<string | null>(null)
  useEffect(() => { if (!sel) return; const t = window.setTimeout(() => setSel(null), 60_000); return () => window.clearTimeout(t) }, [sel])
  const pick = (id: string) => setSel((c) => (c === id ? null : id))
  const colors = boardLocColors(data.locations)
  const shown = only ? data.rows.filter((r) => r.locationId === only) : data.rows
  const split = boardSplit(shown, now)
  // Cases with nothing scheduled yet (no visitation, no service) share a compact block instead of a full row each.
  const hasEvents = (r: BoardRowData) => { const e = boardEventsOf(r); return e.visits.length > 0 || e.services.length > 0 }
  const scheduled = split.current.filter(hasEvents)
  const awaiting = split.current.filter((r) => !hasEvents(r))
  const locName = (id: string) => shortLocationName(data.locations.find((l) => l.id === id)?.name ?? '')
  const used = data.locations.filter((l) => data.rows.some((r) => r.locationId === l.id))
  // Prints on white with black text (the dark screen look would use up the toner); landscape, a few pages at most.
  const printBoard = () => {
    const st = document.createElement('style')
    st.textContent = '@page { size: landscape; margin: 0.4in; }'
    document.head.appendChild(st)
    const done = () => { st.remove(); window.removeEventListener('afterprint', done) }
    window.addEventListener('afterprint', done)
    window.print()
  }
  const here = data.screen?.locationId ? shortLocationName(data.locations.find((l) => l.id === data.screen!.locationId)?.name ?? '') : ''

  return (
    <div className="board-print print-target h-screen overflow-hidden bg-[#1f2a1c] text-white flex flex-col">
      <div className="no-print flex flex-wrap items-center justify-between bg-black/20 gap-x-3 gap-y-1" style={{ padding: `${safe * 1.2}vh ${safe}vw 0.3vh` }}>
        {backTo ? (
          <Link to={backTo} className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-white"><ArrowLeft size={15} /> Back</Link>
        ) : <div className="text-xs text-slate-300 w-20">{here}</div>}
        <div className="flex items-center gap-3">
          <BrandLogo on="dark" className="h-4 w-auto" />
          <span className="font-display text-xs font-semibold tracking-wide">{getCompanyName()}</span>
        </div>
        <div className="flex items-center gap-5">
          {backTo && (
            <button type="button" onClick={printBoard} className="inline-flex items-center gap-1.5 rounded-md border border-white/30 px-3 py-1 text-sm text-slate-100 hover:bg-white/10"><Printer size={15} /> Print</button>
          )}
          <div className="flex items-center gap-3 text-xs">
            {backTo && used.length > 1 && <button type="button" onClick={() => setOnly('')} className={`rounded px-2 py-0.5 ${only === '' ? 'bg-white/20 text-white' : 'text-slate-300 hover:bg-white/10'}`}>All</button>}
            {used.map((l) => backTo ? (
              <button type="button" key={l.id} onClick={() => setOnly(only === l.id ? '' : l.id)} className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 ${only === l.id ? 'bg-white/20 text-white' : 'text-slate-200 hover:bg-white/10'}`}>
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: colors.get(l.id) }} />{shortLocationName(l.name)}
              </button>
            ) : (
              <span key={l.id} className="inline-flex items-center gap-1.5 text-slate-200">
                <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: colors.get(l.id) }} />{shortLocationName(l.name)}
              </span>
            ))}
          </div>
          <div className="text-xs text-slate-300 tabular-nums">{format(now, 'EEEE, MMMM d')} · {format(now, 'h:mm a')}</div>
        </div>
      </div>

      <FitToScreen safe={safe} bottom={bottom} minScale={backTo ? 0.4 : 0.2}>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="text-sm uppercase tracking-wide text-[#d9c78f] border-b-2 border-[#4d5f45]">
              <th className="py-1.5 px-3">Name</th>
              <th className="py-1.5 px-3">Visitation</th>
              <th className="py-1.5 px-3">Funeral Attendant</th>
              <th className="py-1.5 px-3">Service</th>
              <th className="py-1.5 px-3">Funeral Attendant</th>
              <th className="py-1.5 px-3">Disp.</th>
              <th className="py-1.5 px-3">Flowers</th>
              <th className="py-1.5 px-3">Birds</th>
              <th className="py-1.5 px-3">Escort</th>
              <th className="py-1.5 px-3">Casket</th>
              <th className="py-1.5 px-3">Special Requests</th>
            </tr>
          </thead>
          <tbody className="text-[1.7rem] leading-snug">
            {scheduled.map((r) => (
              <BoardRow key={r.id} r={r} now={now} color={colors.get(r.locationId) ?? '#94a3b8'} loc={locName(r.locationId)} selected={sel === r.id} onPick={() => pick(r.id)} openTo={backTo && canOpen ? `/cases/${r.id}` : undefined} />
            ))}
            {awaiting.length > 0 && (
              <tr>
                <td colSpan={11} className="px-3 pt-3 pb-2 border-b border-white/10">
                  <div className="mb-1.5 text-sm font-bold uppercase tracking-wider text-[#d9c78f]">Awaiting arrangements — nothing scheduled yet <span className="font-semibold text-slate-400">({awaiting.length})</span></div>
                  <div className="grid grid-cols-3 gap-x-8 gap-y-1.5">
                    {awaiting.map((r) => <AwaitingChip key={r.id} r={r} color={colors.get(r.locationId) ?? '#94a3b8'} loc={locName(r.locationId)} selected={sel === r.id} onPick={() => pick(r.id)} openTo={backTo && canOpen ? `/cases/${r.id}` : undefined} />)}
                  </div>
                </td>
              </tr>
            )}
            {split.waiting.length > 0 && (
              <>
                <tr>
                  <td colSpan={11} className="pt-6 pb-2 px-3">
                    <div className="flex items-center gap-3 rounded-md border border-amber-300/40 bg-amber-300/10 px-4 py-2 text-amber-200">
                      <span className="h-2.5 w-2.5 rounded-full bg-amber-300" />
                      <span className="text-sm font-bold uppercase tracking-wider">Services complete — items still pending</span>
                      <span className="ml-auto text-xs font-semibold text-amber-200/80">{split.waiting.length} case{split.waiting.length === 1 ? '' : 's'}</span>
                    </div>
                  </td>
                </tr>
                {split.waiting.map((r) => (
                  <BoardRow key={r.id} r={r} now={now} waitingSince={split.doneAt.get(r)} color={colors.get(r.locationId) ?? '#94a3b8'} loc={locName(r.locationId)} selected={sel === r.id} onPick={() => pick(r.id)} openTo={backTo && canOpen ? `/cases/${r.id}` : undefined} />
                ))}
              </>
            )}
          </tbody>
        </table>
        {data.rows.length === 0 && (
          <div className="text-center text-slate-400 py-20">No active cases right now.</div>
        )}
      </FitToScreen>
    </div>
  )
}

/** The logged-in /board page. Refreshes by itself every 20 seconds. */
export default function TvBoard() {
  const { currentUser } = useSession()
  const { data } = useQuery({ queryKey: ['board-data'], queryFn: loadBoardData, refetchInterval: 60_000, refetchIntervalInBackground: false, staleTime: 30_000 })
  if (!currentUser || !data) return null
  return <BoardView data={data} backTo="/" canOpen={featureTicked(currentUser, 'board-cases')} />
}

function ExtraCell({ state }: { state: BoardExtra }) {
  if (state === 'confirmed') return <span className="inline-flex items-center gap-1 font-semibold text-emerald-400"><Check size={20} /> Confirmed</span>
  if (state === 'yes') return <span className="inline-flex items-center gap-1 font-semibold text-amber-300"><Clock size={19} /> Yes</span>
  return <span className="text-slate-500">No</span>
}

function EventLine({ e, range, now }: { e: BoardEvent; range: boolean; now: Date }) {
  const sub = [e.label, e.place].filter(Boolean).join(' · ')
  const phase = eventPhase(e, now)
  return (
    <div className="whitespace-nowrap">
      <div className="flex items-center gap-2">
        {phase === 'now' && <span className="board-pulse inline-block h-4 w-4 rounded-full bg-emerald-400" aria-hidden />}
        {phase === 'today' && <span className="inline-block h-4 w-4 rounded-full bg-yellow-300" aria-hidden />}
        {phase === 'done' && <Check size={18} className="text-slate-500" aria-hidden />}
        <span className={phase === 'done' ? 'text-slate-400' : ''}>{boardDay(e.start)} · {range ? boardRange(e.start, e.end) : boardClock(e.start)}</span>
        {phase === 'now' && <span className="rounded bg-emerald-400/20 px-1.5 text-sm font-bold tracking-wider text-emerald-300">NOW</span>}
        {phase === 'today' && <span className="rounded bg-yellow-300/20 px-1.5 text-sm font-bold tracking-wider text-yellow-200">TODAY</span>}
        {sub && <span className="text-[1.35rem] text-slate-400">· {sub}</span>}
        {e.confirmed && <Check size={22} strokeWidth={3} className="text-emerald-400" aria-label="Confirmed" />}
      </div>
    </div>
  )
}
const Staff = ({ e }: { e?: BoardEvent }) => (e && e.staff.length > 0 ? <>{e.staff.join(', ')}</> : <span className="text-slate-500">—</span>)

/** One case. Several visitations / services stack as lines under each other; the name, DISP, flowers ... span all of them. */
/** What the board says a finished case is waiting on, by where it is in the custody chain. */
const WAIT_TEXT: Record<string, string> = { crematory: 'At the crematory', ashes_received: 'Ashes received — release / pickup', cemetery_burial: 'Burial / cemetery', funeral_home: 'Cremation / shipping / burial', chapel_service: 'Cremation / shipping / burial', in_transit: 'In transit' }

function BoardRow({ r, color, loc, now, waitingSince, selected, onPick, openTo }: { r: BoardRowData; color: string; loc: string; now: Date; waitingSince?: string; selected?: boolean; onPick?: () => void; openTo?: string }) {
  // The calendar events when there are any; otherwise the visitation / service saved on the case itself.
  const { visits, services } = boardEventsOf(r)
  const wait = waitingSince ? (WAIT_TEXT[r.custodyStage ?? ''] ?? CUSTODY_STAGE_LABELS[r.custodyStage as keyof typeof CUSTODY_STAGE_LABELS] ?? 'Open') : ''
  const tint = selected ? '[&>td]:!bg-yellow-300/30 [&_.text-slate-500]:!text-slate-100 [&_.text-slate-400]:!text-white [&_.text-slate-300]:!text-white [&_.text-slate-200]:!text-white' : waitingSince ? 'bg-amber-300/[0.09]' : ''
  const dim = waitingSince ? 'opacity-90' : ''
  const n = Math.max(1, visits.length, services.length)
  const specialNotes = r.specials
  // A line in the location's colour runs under the whole case, edge to edge, so the eye can follow a row across the board.
  const line = { borderBottom: `3px solid ${color}` }
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const v = visits[i], sv = services[i]
        const last = i === n - 1
        return (
          <tr key={i} className={`${tint} ${dim} hover:bg-white/5 [&>td]:!py-1`}>
            {i === 0 && (
              <td rowSpan={n} onClick={onPick} title="Click to highlight this row" className="cursor-pointer py-3 px-2 pl-5 font-semibold whitespace-nowrap align-top" style={{ boxShadow: `inset 6px 0 0 ${color}`, ...line }}>
                <span className="inline-block h-2.5 w-2.5 rounded-full mr-2 align-middle" style={{ backgroundColor: r.color }} />
                <span className="text-[2rem] font-bold align-middle leading-tight">{r.lastName}, {r.firstName}</span>
                <span className="ml-3 align-middle inline-block text-lg font-semibold rounded px-1.5 py-0.5" style={{ color, border: `1px solid ${color}` }}>{loc}</span>
                {selected && openTo && <Link to={openTo} onClick={(e) => e.stopPropagation()} className="no-print mt-1 block text-base font-semibold text-yellow-200 underline">Open case →</Link>}
                {waitingSince && (
                  <div className="mt-1 text-base font-semibold text-amber-300">
                    <span className="rounded bg-amber-300/20 px-1.5 py-0.5">Waiting: {wait}</span>
                    <span className="ml-2 font-normal text-amber-200/70">service done {boardDay(waitingSince)}</span>
                  </div>
                )}
              </td>
            )}
            <td className="py-3 px-2 text-slate-200 align-top" style={last ? line : undefined}>{v ? <EventLine e={v} range now={now} /> : i === 0 ? '—' : ''}</td>
            <td className="py-3 px-2 text-slate-200 text-[1.35rem] align-top" style={last ? line : undefined}>{v || i === 0 ? <Staff e={v} /> : null}</td>
            <td className="py-3 px-2 text-slate-200 align-top" style={last ? line : undefined}>{sv ? <EventLine e={sv} range={false} now={now} /> : i === 0 ? '—' : ''}</td>
            <td className="py-3 px-2 text-slate-200 text-[1.35rem] align-top" style={last ? line : undefined}>{sv || i === 0 ? <Staff e={sv} /> : null}</td>
            {i === 0 && (<>
              <td rowSpan={n} className={`py-3 px-2 text-slate-100 font-semibold align-top ${(BOARD_DISP_OPTIONS as readonly string[]).includes(r.boardDisp ?? '') ? 'whitespace-nowrap' : 'max-w-[9rem] break-words'}`} style={line}>{r.boardDisp || <span className="text-slate-500 font-normal">—</span>}</td>
              <td rowSpan={n} className="py-3 px-2 align-top" style={line}><ExtraCell state={extraState(r.boardFlowers, r.flowers, r.casketLines, FLOWERS_RE)} /></td>
              <td rowSpan={n} className="py-3 px-2 align-top" style={line}><ExtraCell state={extraState(r.boardBirds, r.birds, r.casketLines, BIRDS_RE)} /></td>
              <td rowSpan={n} className="py-3 px-2 align-top" style={line}><ExtraCell state={extraState(r.boardEscort, r.escort, r.casketLines, ESCORT_RE)} /></td>
              <td rowSpan={n} className="py-3 px-2 text-slate-200 align-top" style={line}>{(r.casketLines ? casketTypeFromLines(r.casketLines) : casketTypeFromLines(r.casket ? [r.casket] : [])) ?? '—'}{r.boardCasket === 'confirmed' && <Check size={26} strokeWidth={3} className="ml-1.5 inline text-emerald-400" aria-label="Casket confirmed" />}</td>
              <td rowSpan={n} className="py-3 px-2 text-slate-300 text-[1.35rem] min-w-[220px] break-words [overflow-wrap:anywhere] align-top" style={line}>
                {specialNotes.length > 0
                  ? <ul className="space-y-1">{specialNotes.map((x, k) => <li key={k} className="leading-snug">{specialNotes.length > 1 ? '• ' : ''}{x}</li>)}</ul>
                  : <span className="text-slate-500">—</span>}
              </td>
            </>)}
          </tr>
        )
      })}
    </>
  )
}

/** One case with nothing scheduled yet: name, where, DISP, casket, any flowers/birds/escort, and its special requests — in a few short lines. */
function AwaitingChip({ r, color, loc, selected, onPick, openTo }: { r: BoardRowData; color: string; loc: string; selected?: boolean; onPick?: () => void; openTo?: string }) {
  const casket = (r.casketLines ? casketTypeFromLines(r.casketLines) : casketTypeFromLines(r.casket ? [r.casket] : [])) ?? ''
  const extras: [string, BoardExtra][] = [
    ['Flowers', extraState(r.boardFlowers, r.flowers, r.casketLines, FLOWERS_RE)],
    ['Birds', extraState(r.boardBirds, r.birds, r.casketLines, BIRDS_RE)],
    ['Escort', extraState(r.boardEscort, r.escort, r.casketLines, ESCORT_RE)],
  ]
  return (
    <div onClick={onPick} title="Click to highlight" className={`cursor-pointer pl-3 leading-tight rounded-sm ${selected ? 'bg-yellow-300/30 [&_.text-slate-300]:!text-white' : ''}`} style={{ boxShadow: `inset 4px 0 0 ${color}` }}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[1.7rem] font-bold whitespace-nowrap">{r.lastName}, {r.firstName}</span>
        {selected && openTo && <Link to={openTo} onClick={(e) => e.stopPropagation()} className="no-print text-base font-semibold text-yellow-200 underline">Open case →</Link>}
        <span className="text-base font-semibold rounded px-1.5" style={{ color, border: `1px solid ${color}` }}>{loc}</span>
        {r.boardDisp && <span className="text-[1.35rem] font-semibold text-slate-100">{r.boardDisp}</span>}
        {casket && <span className="text-[1.35rem] text-slate-300">{casket}{r.boardCasket === 'confirmed' && <Check size={16} strokeWidth={3} className="ml-1 inline text-emerald-400" aria-label="Casket confirmed" />}</span>}
        {extras.filter(([, s]) => s !== 'no').map(([label, s]) => (
          <span key={label} className={`text-lg font-semibold ${s === 'confirmed' ? 'text-emerald-400' : 'text-amber-300'}`}>{label}{s === 'confirmed' ? ' ✓' : ''}</span>
        ))}
      </div>
      {r.specials.length > 0 && <div className="text-[1.35rem] text-slate-300 break-words [overflow-wrap:anywhere]">{r.specials.join(' · ')}</div>}
    </div>
  )
}
