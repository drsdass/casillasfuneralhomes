import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import { parseEntry, show, colLetter, type Raw, type SheetDef, type SheetStyle } from '@/lib/sheetEngine'
import { summarize, FLAG, type StatementSummary } from '@/lib/statementItems'

const borderCss = (b?: [string, string]): string | undefined => {
  if (!b) return undefined
  const [style, color] = b
  const w = style === 'thick' ? 3 : style === 'medium' || style === 'mediumDashed' || style === 'mediumDashDot' ? 2 : style === 'double' ? 3 : 1
  const kind = style === 'double' ? 'double' : /dash/i.test(style) ? 'dashed' : style === 'dotted' || style === 'hair' ? 'dotted' : 'solid'
  return `${w}px ${kind} #${color}`
}

const FONTS: Record<string, string> = {
  Tahoma: 'Tahoma, Verdana, sans-serif',
  Arial: 'Arial, Helvetica, sans-serif',
  'Bierstadt Display': '"Bierstadt Display", Bierstadt, "Segoe UI", Arial, sans-serif',
  'Bahnschrift SemiLight Condensed': '"Bahnschrift SemiLight Condensed", "Arial Narrow", Arial, sans-serif',
}

function cellCss(st: SheetStyle | undefined, isNumber: boolean): CSSProperties {
  if (!st) return {}
  const css: CSSProperties = {
    fontFamily: FONTS[st.ff ?? ''] ?? (st.ff ? `"${st.ff}", Arial, sans-serif` : undefined),
    fontSize: st.fs ? `${(st.fs * 96) / 72}px` : undefined,
    fontWeight: st.b ? 700 : undefined, fontStyle: st.i ? 'italic' : undefined, textDecoration: st.u ? 'underline' : undefined,
    color: st.fc ? `#${st.fc}` : undefined, backgroundColor: st.bg ? `#${st.bg}` : undefined,
    borderTop: borderCss(st.bt), borderLeft: borderCss(st.bl), borderBottom: borderCss(st.bb), borderRight: borderCss(st.br),
    verticalAlign: st.va === 'center' ? 'middle' : st.va === 'top' ? 'top' : 'bottom',
    textAlign: (st.ha === 'center' || st.ha === 'centerContinuous') ? 'center' : st.ha === 'right' ? 'right' : st.ha === 'left' ? 'left' : st.ha === 'justify' ? 'justify' : isNumber ? 'right' : 'left',
    paddingLeft: st.ind ? `${st.ind * 9}px` : undefined,
  }
  return css
}

interface Props {
  sheet: SheetDef
  saved: Record<string, Raw>
  defaults: Record<string, Raw>
  canEdit: boolean
  onChange: (key: string, value: Raw) => void
  /** Called whenever the ticked lines or totals change, so the case's invoice can follow. */
  onSummary?: (s: StatementSummary) => void
  /** Rendered natural width/height, so printing can scale the whole form to one page. */
}

export function StatementSheet({ sheet, saved, defaults, canEdit, onChange, onSummary }: Props) {
  const over = useMemo(() => ({ ...defaults, ...saved }), [defaults, saved])
  const { ev, ev0, summary } = useMemo(() => summarize(sheet, over), [sheet, over])
  const lineByKey = useMemo(() => new Map(summary.lines.map((l) => [l.key, l])), [summary])
  const sig = JSON.stringify(summary)
  const sentSig = useRef('')
  useEffect(() => { if (onSummary && sig !== sentSig.current) { sentSig.current = sig; onSummary(summary) } }, [sig, summary, onSummary])
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)

  const width = useMemo(() => sheet.cols.reduce((a, b) => a + b, 0), [sheet])
  const height = useMemo(() => sheet.rows.reduce((a, b) => a + b, 0), [sheet])
  // Letter page, printed with no browser margin and 0.3in of padding all round: 7.9in x 10.4in of room (96 px per inch).
  const printZoom = Math.min(1, 750 / width, 985 / height)
  // The form is wider than a portrait page, so after fitting the width it only fills ~2/3 of the sheet. Stretch the rows (not the type) so it fills the page.
  const rowStretch = Math.max(1, Math.min(1.6, 950 / (height * printZoom)))

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const fit = () => setZoom(Math.max(0.72, Math.min(1, (el.clientWidth - 2) / width)))
    fit()
    const ro = new ResizeObserver(fit); ro.observe(el)
    return () => ro.disconnect()
  }, [width])
  useEffect(() => { setEditing(null) }, [sheet.name])

  // A value too long for its box on the form (a long name, address or place) is made a little smaller until it fits, never cut off or run over its neighbour.
  useLayoutEffect(() => {
    const root = wrapRef.current; if (!root) return
    root.querySelectorAll<HTMLElement>('td[data-cell]').forEach((td) => {
      if (td.dataset.fs) { td.style.fontSize = td.dataset.fs === '-' ? '' : td.dataset.fs; delete td.dataset.fs }
      if (td.querySelector('input') || td.style.writingMode) return
      // boxes that are cut off, and typed-in values that would run past their box, are shrunk; the form's own wording may run on into empty cells like in Excel
      if (td.style.overflow !== 'hidden' && !td.dataset.val) return
      const wraps = getComputedStyle(td).whiteSpace !== 'nowrap'
      // room = its own box, plus (for a value with no underline of its own) the empty boxes right of it, as in Excel
      let room = td.clientWidth
      if (td.style.overflow !== 'hidden' && !(parseFloat(getComputedStyle(td).borderBottomWidth) > 0)) {
        for (let n = td.nextElementSibling as HTMLElement | null; n && !(n.textContent ?? '').trim() && !n.querySelector('input'); n = n.nextElementSibling as HTMLElement | null) room += n.clientWidth
      }
      const over = () => td.scrollWidth > room + 1 || (wraps && td.scrollHeight > td.clientHeight + 1)
      if (td.clientWidth === 0 || !over()) return
      const base = parseFloat(getComputedStyle(td).fontSize); if (!base) return
      td.dataset.fs = td.style.fontSize || '-'
      let f = base
      while (over() && f > base * 0.55) { f -= 0.5; td.style.fontSize = `${f}px` }
    })
  }, [ev, sheet, saved, defaults])

  const covered = useMemo(() => {
    const spans = new Map<string, { rs: number; cs: number }>(); const hidden = new Set<string>()
    for (const [r1, c1, r2, c2] of sheet.merges) {
      spans.set(`${r1},${c1}`, { rs: r2 - r1 + 1, cs: c2 - c1 + 1 })
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) hidden.add(`${r},${c}`)
    }
    return { spans, hidden }
  }, [sheet])

  const colX = useMemo(() => { let x = 0; return sheet.cols.map((w) => { const s = x; x += w; return s }) }, [sheet])
  const rowY = useMemo(() => { let y = 0; return sheet.rows.map((h) => { const s = y; y += h; return s }) }, [sheet])

  function commit() {
    if (editing === null) return
    const st = sheet.styles[sheet.cells[editing]?.s ?? -1]
    const entry = parseEntry(draft, st?.nf)
    onChange(editing, entry)
    // typing a price into a line that was un-ticked ticks it again
    if (lineByKey.has(editing) && saved[FLAG + editing] !== undefined && Number(saved[FLAG + editing]) === 0 && typeof entry === 'number' && entry !== 0) onChange(FLAG + editing, 1)
    // changing the quantity (e.g. copies of the death certificate) on a line that was un-ticked ticks it again, so the new amount reaches the total
    if (typeof entry === 'number' && entry > 0) {
      const [er, ec] = editing.split(',').map(Number)
      const ref = new RegExp(`(^|[^A-Z0-9])${colLetter(ec)}${er}(?!\\d)`)
      for (const l of summary.lines) {
        if (l.key === editing || l.checked || Number(saved[FLAG + l.key]) !== 0) continue
        const f = sheet.cells[l.key]?.f?.replace(/\$/g, '')
        if (f && ref.test(f)) onChange(FLAG + l.key, 1)
      }
    }
    setEditing(null)
  }

  const img = sheet.image
  const imgStyle: CSSProperties | null = img ? {
    position: 'absolute', pointerEvents: 'none',
    left: colX[img.from[0]] + img.from[2], top: `calc(${rowY[img.from[1]] + img.from[3]}px * var(--rk, 1))`,
    width: colX[img.to[0]] + img.to[2] - (colX[img.from[0]] + img.from[2]), height: `calc(${rowY[img.to[1]] + img.to[3] - (rowY[img.from[1]] + img.from[3])}px * var(--rk, 1))`,
  } : null

  const rows: ReactElement[] = []
  for (let r = 1; r <= sheet.rows.length; r++) {
    const tds: ReactElement[] = []
    for (let c = 1; c <= sheet.cols.length; c++) {
      const key = `${r},${c}`
      if (covered.hidden.has(key) || sheet.cols[c - 1] === 0) continue
      const cell = sheet.cells[key]
      const st = cell ? sheet.styles[cell.s] : undefined
      const line = lineByKey.get(key)
      const off = !!line && !line.checked
      const val = off ? ev0.get(key) : ev.get(key)
      const sp = covered.spans.get(key)
      const shown = show(val, st?.nf)
      // A priced line whose amount is a formula (e.g. a fixed price, or copies x $26) can be typed over; totals and tax stay locked.
      const readOnly = !canEdit || (cell?.f !== undefined && !(key in over) && !lineByKey.has(key))
      const isEditing = editing === key
      const rot = st?.rot === 90 || st?.rot === 255
      const css = cellCss(st, typeof val === 'number')
      const wrap = !!st?.wr
      // like Excel: text runs on into empty cells to its right, but stops at one that has something in it
      const rightKey = `${r},${c + (sp?.cs ?? 1)}`
      const leftKey = `${r},${c - 1}`
      const flowsLeft = st?.ha === 'right' && !wrap
      const nb = flowsLeft ? ev.get(leftKey) : ev.get(rightKey)
      const rightFilled = nb !== '' && nb !== undefined
      tds.push(
        <td key={key} rowSpan={sp?.rs} colSpan={sp?.cs} data-cell={`${colLetter(c)}${r}`} data-val={typeof val === 'string' && val !== '' && (key in over || cell?.f !== undefined) ? '1' : undefined}
          onClick={() => { if (!readOnly && !isEditing) { setEditing(key); setDraft(typeof val === 'number' && !st?.nf?.includes('$') && !/mmm|mm-dd/.test(st?.nf ?? '') ? String(val) : (shown.kind === 'acct' ? (shown.text === '-' ? '' : shown.text) : shown.text)) } }}
          className={readOnly ? '' : 'stmt-edit'}
          style={{ ...css, padding: css.paddingLeft ? undefined : '0 2px', position: 'relative', overflow: wrap || rot || rightFilled ? 'hidden' : 'visible', whiteSpace: wrap ? 'normal' : 'nowrap', wordBreak: wrap ? 'break-word' : undefined, lineHeight: 1.15, boxSizing: 'border-box' }}>
          {isEditing ? (
            <input autoFocus onFocus={(e) => e.currentTarget.select()} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
              onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(null) }}
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', font: 'inherit', color: 'inherit', background: '#fffbe0', border: '2px solid #5a6f88', padding: '0 2px', textAlign: css.textAlign as CSSProperties['textAlign'], zIndex: 5, outline: 'none' }} />
          ) : rot ? (
            <span style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%) rotate(180deg)', writingMode: 'vertical-rl', whiteSpace: 'nowrap' }}>{shown.text}</span>
          ) : shown.kind === 'acct' ? (
            <div className={off && line!.natural !== 0 ? 'stmt-off' : undefined} style={{ display: 'flex', justifyContent: 'space-between' }}><span>$</span><span>{shown.text}{shown.neg ? '' : ' '}</span></div>
          ) : flowsLeft ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><span style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{shown.text}</span></div>
          ) : shown.text}
        </td>
      )
    }
    rows.push(<tr key={r} style={{ height: `calc(${sheet.rows[r - 1]}px * var(--rk, 1))` }}>{tds}</tr>)
  }

  return (
    <div ref={wrapRef} className="w-full">
      <style>{`
        .stmt-sheet { zoom: var(--sz); }
        .stmt-off { opacity: .35; text-decoration: line-through; }
        .stmt-edit:hover { outline: 1px dashed #5a6f88; outline-offset: -1px; cursor: text; }
        main table.stmt-table { display: table !important; overflow: visible; }
        @page { size: letter portrait; margin: 0; }
        @media print { .stmt-sheet { --rk: var(--rkp, 1); } .stmt-off { visibility: hidden !important; } .stmt-print { box-sizing: border-box; width: 8.5in !important; padding: 0.3in; } .stmt-sheet { zoom: var(--pz) !important; margin: 0 auto; } .stmt-edit:hover { outline: none; } }
      `}</style>
      <div className="print-target stmt-print">
        <div className="stmt-sheet" style={{ ['--sz' as string]: zoom, ['--pz' as string]: printZoom, ['--rkp' as string]: rowStretch, width, background: '#fff', position: 'relative' } as CSSProperties}>
          <table className="stmt-table" style={{ borderCollapse: 'collapse', tableLayout: 'fixed', width, color: '#000' }}>
            <colgroup>{sheet.cols.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
            <tbody>{rows}</tbody>
          </table>
          {summary.lines.map((l) => {
            const it = l.key.split(',').map(Number)
            const r = it[0], c = it[1]
            if (!l.label && l.natural === 0) return null
            return (
              <input key={l.key} type="checkbox" className="no-print" checked={l.checked} disabled={!canEdit}
                title={`${l.checked ? 'Ordered' : 'Not ordered'}: ${l.label || 'other charge'}`}
                onChange={() => onChange(FLAG + l.key, l.checked ? 0 : 1)}
                style={{ position: 'absolute', left: colX[c - 1] - 22, top: rowY[r - 1] + (sheet.rows[r - 1] - 15) / 2, width: 15, height: 15, margin: 0, accentColor: '#3d5a80', cursor: canEdit ? 'pointer' : 'default', zIndex: 3 }} />
            )
          })}
          {imgStyle && <img src="/statement-logo.png" alt="" style={imgStyle} />}
        </div>
      </div>
    </div>
  )
}
