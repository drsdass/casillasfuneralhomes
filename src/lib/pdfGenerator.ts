import jsPDF from 'jspdf'
import html2canvas from 'html2canvas-pro'

/**
 * Captures a rendered DOM element (one of the print-target form previews)
 * as a single-page-per-screen-height PDF. Used to turn the on-screen
 * fillable forms into an actual file before sending for e-signature or
 * saving to permanent storage — until now, "print" was the only output
 * format, which isn't something SignRequest's API can send to a signer.
 */
export async function pdfFromElement(el: HTMLElement, opts?: PdfOpts): Promise<Blob> {
  return pdfFromElements([el], opts)
}

/** `small` keeps the file light enough to email (JPEG pages at a lower resolution). */
export interface PdfOpts { small?: boolean }

/** What a form box says on paper. A date box holds 2026-11-17 inside; on the page it must read 11/17/2026 (and times as 3:30 PM). */
export function inputText(el: HTMLInputElement | HTMLTextAreaElement): string {
  const v = el.value || ''
  // (the copy being photographed lives in another document, so instanceof would never match — go by the tag)
  if (el.tagName !== 'INPUT' || !v) return v
  const type = (el as HTMLInputElement).type
  if (type === 'date') { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); return m ? `${m[2]}/${m[3]}/${m[1]}` : v }
  const time = (t: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t); if (!m) return t; const h = +m[1]; return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}` }
  if (type === 'time') return time(v)
  if (type === 'datetime-local') { const [d, t] = v.split('T'); const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d); return `${m ? `${m[2]}/${m[3]}/${m[1]}` : d}${t ? ' ' + time(t) : ''}` }
  return v
}

/**
 * The page's fonts load a weight at a time, only once something uses it. Photographing a form before its bold (or italic)
 * font has arrived measures the words with a stand-in font and draws them with the real one, so words run together.
 * Make sure every weight the forms use is loaded first, then give the browser a moment to re-lay everything out.
 */
async function waitForFonts(): Promise<void> {
  try {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts
    if (!fonts) return
    const faces: string[] = []
    for (const family of ['"Open Sans"', '"Playfair Display"']) for (const w of [400, 500, 600, 700]) { faces.push(`${w} 16px ${family}`); faces.push(`italic ${w} 16px ${family}`) }
    await Promise.race([
      Promise.all(faces.map((f) => fonts.load(f, 'AaBbCc 0123 &').catch(() => []))).then(() => fonts.ready),
      new Promise((r) => setTimeout(r, 8000)),   // never hang on a slow connection
    ])
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
  } catch { /* capture anyway */ }
}

/** Several documents in one PDF: each starts on a fresh page. */
export async function pdfFromElements(els: HTMLElement[], opts: PdfOpts = {}): Promise<Blob> {
  await waitForFonts()
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' })
  const pageWidth = pdf.internal.pageSize.getWidth()
  const pageHeight = pdf.internal.pageSize.getHeight()
  for (let i = 0; i < els.length; i++) {
    els[i].setAttribute('data-pdf-root', '1')
    const canvas = await html2canvas(els[i], {
      scale: opts.small ? 1.5 : 2,
      useCORS: true,
      backgroundColor: '#ffffff',
      // html2canvas clips the text inside <input> boxes (the bottoms of letters get cut off).
      // In the captured copy only, swap each box for plain text so nothing is clipped.
      onclone: (doc) => {
        // The Statement of Funeral Goods and Services shrinks itself with CSS `zoom` to fit its box. html2canvas can't follow `zoom`:
        // it measures the words at full size and draws them in the shrunken cells, so the letters pile up on each other.
        // In the captured copy only, show the sheet at full size and let the page around it grow to fit.
        const root = doc.querySelector('[data-pdf-root="1"]') as HTMLElement | null
        if (root && root.querySelector('.stmt-sheet')) {
          root.querySelectorAll<HTMLElement>('.stmt-sheet').forEach((sh) => sh.style.setProperty('zoom', '1', 'important'))
          for (let n: HTMLElement | null = root; n && n !== doc.body; n = n.parentElement) {
            n.style.setProperty('width', 'max-content'); n.style.setProperty('max-width', 'none'); n.style.setProperty('overflow', 'visible')
          }
        }
        doc.querySelectorAll('input, textarea').forEach((node) => {
          const el = node as HTMLInputElement | HTMLTextAreaElement
          if (el.tagName === 'INPUT' && ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio')) return
          const cs = doc.defaultView!.getComputedStyle(el)
          const span = doc.createElement('div')
          span.textContent = inputText(el)
          span.className = el.className
          span.style.cssText += `;display:block;box-sizing:border-box;height:auto;min-height:${Math.max(el.offsetHeight, 24)}px;line-height:1.4;padding-top:2px;padding-bottom:3px;white-space:pre-wrap;overflow:visible;font:${cs.font};color:${cs.color};background:transparent;`
          el.parentNode?.replaceChild(span, el)
        })
      },
    })
    els[i].removeAttribute('data-pdf-root')
    const imgData = opts.small ? canvas.toDataURL('image/jpeg', 0.8) : canvas.toDataURL('image/png')
    const imgWidth = pageWidth
    const imgHeight = (canvas.height * imgWidth) / canvas.width
    if (i > 0) pdf.addPage()
    let heightLeft = imgHeight
    let position = 0
    pdf.addImage(imgData, opts.small ? 'JPEG' : 'PNG', 0, position, imgWidth, imgHeight)
    heightLeft -= pageHeight
    while (heightLeft > 0) {
      position = heightLeft - imgHeight
      pdf.addPage()
      pdf.addImage(imgData, opts.small ? 'JPEG' : 'PNG', 0, position, imgWidth, imgHeight)
      heightLeft -= pageHeight
    }
  }
  return pdf.output('blob')
}


/**
 * A copy of a rendered form with every style written onto the elements themselves (and boxes turned into plain text), placed off-screen.
 * The PDF photographer works on a separate copy of the page; if that copy has not (yet) picked up the page's stylesheet — which
 * happens on phones — the form comes out unstyled: huge logo, plain serif type, no layout. A copy that carries its own styles can't.
 * Call `remove()` when done.
 */
export function selfStyledCopy(src: HTMLElement, width = 816): { el: HTMLElement; remove: () => void } {
  const copy = src.cloneNode(true) as HTMLElement
  const a = [src, ...Array.from(src.querySelectorAll<HTMLElement>('*'))]
  const b = [copy, ...Array.from(copy.querySelectorAll<HTMLElement>('*'))]
  for (let i = 0; i < a.length; i++) {
    const cs = getComputedStyle(a[i])
    const d = b[i]
    for (let k = 0; k < cs.length; k++) {
      const name = cs[k]
      let val = cs.getPropertyValue(name)
      if (name === 'font-family') val += ', Arial, Helvetica, sans-serif'
      d.style.setProperty(name, val)
    }
  }
  // Boxes -> plain text (same idea as the photographer's own swap, but done here where the styles are known).
  for (let i = 0; i < a.length; i++) {
    const o = a[i] as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    const tag = o.tagName
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') continue
    if (tag === 'INPUT' && ((o as HTMLInputElement).type === 'checkbox' || (o as HTMLInputElement).type === 'radio')) continue
    const d = b[i]
    const t = document.createElement('div')
    t.textContent = tag === 'SELECT' ? ((o as HTMLSelectElement).selectedOptions[0]?.textContent ?? '') : inputText(o as HTMLInputElement)
    t.style.cssText = d.style.cssText
    t.style.setProperty('white-space', 'pre-wrap'); t.style.setProperty('height', 'auto'); t.style.setProperty('min-height', `${Math.max(o.offsetHeight, 22)}px`)
    t.style.setProperty('border-style', 'none'); t.style.setProperty('border-bottom', '1px solid #cbd5e1'); t.style.setProperty('background', 'transparent')
    d.replaceWith(t)
  }
  for (const k of ['position', 'left', 'top', 'right', 'bottom']) copy.style.setProperty(k, k === 'position' ? 'static' : 'auto')
  const box = document.createElement('div')
  box.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;background:#fff;`
  box.appendChild(copy)
  document.body.appendChild(box)
  return { el: box, remove: () => box.remove() }
}
