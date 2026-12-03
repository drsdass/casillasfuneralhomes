import { pdfFromElement } from './pdfGenerator'

/** The whole document as a PDF for an email attachment. Waits for the (off-screen) form to finish drawing first. */
export async function emailPdf(el: HTMLElement | null): Promise<Blob> {
  if (!el) throw new Error('The document is not ready yet. Please try again.')
  for (let i = 0; i < 40 && el.offsetHeight < 300; i++) await new Promise((r) => setTimeout(r, 150))
  if (el.offsetHeight < 300) throw new Error('The document did not finish loading. Please try again.')
  await new Promise((r) => setTimeout(r, 250))
  return pdfFromElement(el, { small: true })
}

export const pdfFileName = (label: string) => `${label.replace(/[^A-Za-z0-9._-]+/g, '_')}.pdf`

/** Short cover note: the full contract is the attached PDF. */
export function coverNote(first: string, what: string, phone?: string, validUntil?: string): string {
  return [
    first ? `Dear ${first},` : 'Hello,', '',
    `Thank you for the opportunity to serve your family. Attached is ${what} as a PDF.`,
    ...(validUntil ? ['', `This quote is good through ${validUntil}.`] : []),
    '', phone ? `Please call us at ${phone} with any questions.` : 'Please call us with any questions.',
  ].join('\n')
}
