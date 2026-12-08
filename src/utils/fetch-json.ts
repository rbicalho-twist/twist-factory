import type { ApiError } from '@/server/api'

/** Fetches JSON from the dashboard's API, throwing its error message on failure. */
export const fetchJson = async <T>(
  url: string,
  init?: RequestInit,
): Promise<T> => {
  const response = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json', ...init?.headers },
  })
  const body = (await response.json().catch(() => null)) as T | ApiError | null
  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? body.error
        : `${response.status} ${response.statusText}`
    throw new Error(message)
  }
  return body as T
}
