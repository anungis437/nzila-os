import {z} from 'zod'
export const typedIncidentCase=z.object({kind:z.enum(['claim','grievance']),id:z.guid()}).strict()
export const committeeContextInput=z.object({committeeId:z.guid(),caseBinding:typedIncidentCase,sourceInstrument:z.string().trim().min(1).max(2000).refine(value=>value!=='PENDING_INSTITUTIONAL_SOURCE'&&!/[\u0000-\u001f\u007f]/.test(value),'An actual single-line source reference is required')}).strict()
export const committeeContextAction=z.object({action:z.enum(['review','revoke']),expectedVersion:z.number().int().positive()}).strict()
export const intakeFollowupAction=z.object({action:z.enum(['take_ownership','acknowledge']),expectedVersion:z.number().int().positive()}).strict()
export const HEALTH_SAFETY_AUTHORITY_PENDING='authority_pending' as const
