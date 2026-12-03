import type { IncomingMessage } from 'node:http'

export function allowsFetchMetadata({ method, headers }: Pick<IncomingMessage, 'method' | 'headers'>, pathname: string) {
  const site = headers['sec-fetch-site']
  if (!site || site === 'none' || site === 'same-origin') return true

  // Users can open task context links from other apps in a top-level browser tab.
  return method === 'GET' && /^\/api\/runs\/[^/]+\/context(?:\/[^/]+)?$/.test(pathname)
    && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document'
    && headers['sec-fetch-user'] === '?1'
}
