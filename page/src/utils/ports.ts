// Which mpv-subtitleminer servers the page connects to, and which one its controls (play/
// pause, seeking, updates) go to.

export interface PageLocation {
  protocol: string
  hostname: string
  port: string
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

/**
 * The port of the server that served this page, or null when it wasn't served by one
 * reachable through `host` (opened from disk, or the settings point at another computer).
 */
export function servingPort(location: PageLocation, host: string): number | null {
  if (location.protocol !== 'http:') return null
  if (!LOOPBACK.has(location.hostname) || !LOOPBACK.has(host)) return null
  const port = Number(location.port)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
}

/**
 * The ports to connect to, the serving one first. A server started on a custom port that
 * isn't in the configured list still served this page, so it's connected to as well;
 * settings pointing at another computer are left as they are.
 */
export function connectionPorts(configured: number[], serving: number | null): number[] {
  if (serving === null) return configured
  return [serving, ...configured.filter((p) => p !== serving)]
}

/**
 * The instance the controls should act on, after the connected ports change.
 *
 * The page's own mpv is preferred: during startup another instance can connect first, and
 * after the page's server restarts (e.g. an update) it reconnects after the others. That
 * preference stops once the user picks an instance from the menu (`pinned`), until the
 * picked one disconnects.
 */
export function pickActivePort(
  connected: number[],
  current: number | undefined,
  serving: number | null,
  pinned: boolean,
): number | undefined {
  const currentConnected = current !== undefined && connected.includes(current)
  if (pinned && currentConnected) return current
  if (serving !== null && connected.includes(serving)) return serving
  return currentConnected ? current : connected[0]
}
