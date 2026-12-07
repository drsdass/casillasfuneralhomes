import { useEffect } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { loadBoardByToken } from '@/lib/tvBoard'
import { BoardView } from './TvBoard'

/** A wall monitor's private page: /tv/<link>. No login. It only shows the board, and refreshes itself every 20 seconds. */
export default function TvScreenPage() {
  const { token } = useParams<{ token: string }>()
  // A wall TV never reloads on its own, so it kept running old code after an update. Every 5 minutes, check whether a newer
  // version of the app has been published and, if so, reload the page once.
  useEffect(() => {
    const mine = () => Array.from(document.scripts).map((x) => x.src).filter((x) => /\/assets\/.+\.js/.test(x)).sort().join('|')
    const loaded = mine()
    const t = setInterval(async () => {
      try {
        const html = await (await fetch(`/?v=${Date.now()}`, { cache: 'no-store' })).text()
        const now = (html.match(/\/assets\/[^"']+\.js/g) ?? []).map((x) => location.origin + x).sort().join('|')
        if (now && loaded && now !== loaded) location.reload()
      } catch { /* offline: try again next time */ }
    }, 300_000)
    return () => clearInterval(t)
  }, [])
  const { data, error, isError } = useQuery({
    queryKey: ['tv-screen', token],
    queryFn: () => loadBoardByToken(token!),
    refetchInterval: 20_000,
    refetchIntervalInBackground: true,
    retry: false,
  })
  const status = (error as { status?: number } | null)?.status
  // A bad or switched-off link says so; a network or server hiccup keeps the last board on screen and tries again.
  if (isError && !data && status === 404) {
    return <div className="h-screen bg-[#1f2a1c] text-white flex items-center justify-center text-center p-8"><div><div className="text-2xl font-semibold">This screen link is not valid</div><div className="mt-2 text-slate-300">It may have been turned off or replaced. Ask an administrator for the new link.</div></div></div>
  }
  if (!data) return <div className="h-screen bg-[#1f2a1c] text-slate-300 flex items-center justify-center">{isError ? 'Reconnecting…' : 'Loading…'}</div>
  // ?safe=5 pulls the board in from the edges (a percent) for a TV that crops the picture; the default is a small margin.
  // An administrator can also set it per screen in Admin → TV Screens (no need to touch the monitor); the link's ?safe= wins if present.
  const qs = new URLSearchParams(window.location.search).get('safe')
  const sp = qs !== null ? Number(qs) : Number(data.screen?.safe ?? 0)
  const bq = new URLSearchParams(window.location.search).get('bottom')
  const bp = bq !== null ? Number(bq) : Number(data.screen?.safeBottom ?? 0)
  return <BoardView data={data} safe={isFinite(sp) && sp > 0 && sp <= 12 ? sp : 2} bottom={isFinite(bp) && bp > 0 && bp <= 25 ? bp : 0} />
}
