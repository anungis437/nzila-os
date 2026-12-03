import { institutionExitRoute } from '@/lib/institution-exit/http'
export const dynamic = 'force-dynamic'
export const GET = institutionExitRoute('list')
export const POST = institutionExitRoute('open')
