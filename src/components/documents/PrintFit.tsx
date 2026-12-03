import { useEffect, useRef, type ReactNode } from 'react'

const PAGE_W = 7.4 * 96   // printable width on Letter with normal margins, in CSS px
const PAGE_H = 9.7 * 96   // printable height (leaves room for the browser's header/footer line)

/**
 * One printed page. When the form is printed, it is scaled down just enough that the whole page fits on one sheet
 * (never cut off, never a few lines spilling onto an extra sheet). On screen it looks normal.
 */
export function PrintFit({ children, minZoom = 0.55 }: { children: ReactNode; minZoom?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const fit = () => {
      const el = ref.current
      if (!el) return
      let z = 1
      for (; z > minZoom; z = Math.round((z - 0.02) * 100) / 100) {
        el.style.width = `${PAGE_W / z}px`; el.style.zoom = String(z)
        if (el.getBoundingClientRect().height <= PAGE_H) break
      }
      el.style.width = ''; el.style.zoom = ''
      el.style.setProperty('--pf', String(z))
    }
    window.addEventListener('beforeprint', fit)
    return () => window.removeEventListener('beforeprint', fit)
  }, [minZoom])
  return <div ref={ref} className="print-fit">{children}</div>
}
