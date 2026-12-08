import type { NextRequest } from 'next/server'

import { getStore } from '@/server/store'

export const dynamic = 'force-dynamic'

export const GET = (request: NextRequest) => {
  const params = request.nextUrl.searchParams
  return Response.json(
    getStore().board({
      repo: params.get('repo') || undefined,
      allDone: params.get('done') === 'all',
    }),
  )
}
