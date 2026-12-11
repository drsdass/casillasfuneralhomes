import { useEffect, useState } from 'react'
import { BOARD_DISP_OPTIONS } from '@/lib/boardDisp'

/** Longest typed DISP the TV Board column handles neatly. */
export const DISP_OTHER_MAX = 20
const isPreset = (v: string) => (BOARD_DISP_OPTIONS as readonly string[]).includes(v)

/**
 * The DISP choice for the TV Board: the usual codes, or OTHER — type your own (e.g. burial at another cemetery).
 * What is typed is what the board shows (capitals). The typed text is saved when you click away or press Enter.
 */
export function DispPicker({ value, onCommit, className }: { value: string; onCommit: (v: string) => void; className?: string }) {
  const custom = !!value && !isPreset(value)
  const [other, setOther] = useState(custom)   // OTHER chosen (even before anything is typed)
  const [text, setText] = useState(custom ? value : '')
  useEffect(() => { const c = !!value && !isPreset(value); setOther(c); setText(c ? value : '') }, [value])
  const selected = other ? '__other' : value
  const commit = () => { const t = text.trim().toUpperCase().slice(0, DISP_OTHER_MAX); if (t !== value) onCommit(t) }
  return (
    <span className="inline-flex items-center gap-2">
      <select
        value={selected}
        onChange={(e) => {
          const v = e.target.value
          if (v === '__other') { setOther(true); return }
          setOther(false); setText(''); onCommit(v)
        }}
        className={className}
      >
        <option value="">— not set —</option>
        {BOARD_DISP_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
        <option value="__other">OTHER — type it in…</option>
      </select>
      {other && (
        <input
          value={text}
          maxLength={DISP_OTHER_MAX}
          placeholder="e.g. BURIAL – DESERT LAWN"
          autoFocus={!custom}
          onChange={(e) => setText(e.target.value.toUpperCase())}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
          className={className}
          style={{ minWidth: '11rem' }}
        />
      )}
    </span>
  )
}
