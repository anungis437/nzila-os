'use client'
import {useEffect,useState} from 'react'
import {useLocale} from 'next-intl'
import Link from 'next/link'
import {envelopeData} from '@/lib/client/api-envelope'
export function HealthSafetyWorkflowEntry({organizationId}:{organizationId:string|null|undefined}){
 return organizationId?<VerifiedEntry key={organizationId} organizationId={organizationId}/>:null
}
function VerifiedEntry({organizationId}:{organizationId:string}){
 const locale=useLocale(),[eligible,setEligible]=useState(false)
 useEffect(()=>{
  const controller=new AbortController()
  void fetch('/api/health-safety/intake-followups?view=entry',{signal:controller.signal,headers:{'x-ue-expected-organization':organizationId}}).then(async response=>{
   if(!response.ok)return
   const result=envelopeData(await response.json())
   if(!controller.signal.aborted&&result.scope==='operational_receipt_metadata_entry'&&result.eligible===true&&result.contentAccess===false)setEligible(true)
  }).catch(()=>{if(!controller.signal.aborted)setEligible(false)})
  return()=>controller.abort()
 },[organizationId])
 if(!eligible)return null
 return <div className="mx-auto max-w-5xl px-6 pb-6"><Link className="font-medium underline" href={`/${locale}/dashboard/settings/health-safety-intake`}>{locale.startsWith('fr')?'Suivi opérationnel des reçus de santé et sécurité':'Health and safety intake receipt follow-through'}</Link></div>
}
