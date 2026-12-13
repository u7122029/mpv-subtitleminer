// Checks GitHub for a newer release, at most once a day (the result is cached in
// localStorage). Only the public releases API is contacted; nothing is sent but the request.

import { isJsonObject, type JsonValue } from '../types/json'

export const REPO = 'u7122029/mpv-subtitleminer'
export const RELEASES_URL = `https://github.com/${REPO}/releases`
/** The README's one-line installers, for servers that can't update themselves. */
export const INSTALL_DOCS_URL = `https://github.com/${REPO}#quick-install`

/**
 * Progress of an update started from the page: the server runs the installer (`running`),
 * then the mpv script restarts it (`restarting`). `restart-mpv` means the new server didn't
 * come back on its own, which happens when the running mpv script predates the restart hook.
 */
export type UpdatePhase = 'idle' | 'running' | 'restarting' | 'restart-mpv' | 'error'
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`
const CACHE_KEY = 'mpv_subtitle_tool_update_check'
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

export interface LatestRelease {
  /** Version without the leading "v", e.g. "0.2.1". */
  version: string
  url: string
}

interface Cached {
  checkedAt: number
  release: LatestRelease | null
}

function readCache(): Cached | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Cached>
    if (typeof parsed.checkedAt !== 'number') return null
    return { checkedAt: parsed.checkedAt, release: parsed.release ?? null }
  } catch {
    return null
  }
}

/**
 * The latest published release, or null if there is none yet. Throws on network errors.
 * Uses the cached answer if it's less than a day old, unless `force` is set.
 */
export async function fetchLatestRelease(force = false): Promise<LatestRelease | null> {
  const cached = readCache()
  if (!force && cached && Date.now() - cached.checkedAt < CHECK_INTERVAL_MS) return cached.release

  const res = await fetch(LATEST_URL, { headers: { Accept: 'application/vnd.github+json' } })
  let release: LatestRelease | null = null
  if (res.ok) {
    const data = (await res.json()) as JsonValue
    const tag = isJsonObject(data) ? data.tag_name : undefined
    const url = isJsonObject(data) ? data.html_url : undefined
    if (typeof tag === 'string') {
      release = {
        version: tag.replace(/^v/i, ''),
        url: typeof url === 'string' ? url : RELEASES_URL,
      }
    }
  } else if (res.status !== 404) {
    // 404 just means nothing has been released yet.
    throw new Error(`GitHub returned HTTP ${res.status}`)
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ checkedAt: Date.now(), release }))
  } catch {
    // Storage full or unavailable: just check again next time.
  }
  return release
}

/** Compares "1.2.3"-style versions numerically; pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split('-')[0]!
      .split('.')
      .map((n) => parseInt(n, 10) || 0)
  const pa = parse(a)
  const pb = parse(b)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}
