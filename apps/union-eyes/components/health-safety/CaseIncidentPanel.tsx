'use client'

import {useEffect,useRef,useState} from 'react'
import {useLocale} from 'next-intl'
import {CaseCommitteeContextPanel} from './CaseCommitteeContextPanel'
import {Button} from '@/components/ui/button'
import {IncidentReportForm,type IncidentFormData} from './IncidentReportForm'
import {localizedIncidentFailure} from './incident-form-copy'
import {toIncidentRequest} from './incident-payload'
import {envelopeData,isRecord,readApiError} from '@/lib/client/api-envelope'
import type {IncidentCaseBinding} from '@/lib/health-safety/incident-authority'
import {useCanonicalActorScope,useWorkspaceFetch} from '@/lib/hooks/use-canonical-actor-scope'

/** Mounted only after the parent case detail has loaded through its actual authorization boundary. */
type Props={organizationId:string;caseId:string;caseKind:IncidentCaseBinding['kind']}
export function CaseIncidentPanel(props:Props){const scope=useCanonicalActorScope(props.organizationId);return scope.actorId?<CaseIncidentPanelScope key={`${scope.key}:${props.caseKind}:${props.caseId}`} {...props}/>:null}
function CaseIncidentPanelScope({organizationId,caseId,caseKind}:Props){
 const {request:scopedFetch}=useWorkspaceFetch()
 const locale=useLocale(),french=locale.startsWith('fr')
 const copy=french?{
  title:'Signaler un incident de santé et sécurité',open:'Rédiger un signalement',cancel:'Fermer',
  scope:'Un signalement sans lien produit uniquement un reçu. Il ne donne aucun accès aux dossiers d’incident, même pour votre propre dossier.',
  binding:'Lier explicitement ce nouveau signalement à ce dossier pour son traitement autorisé',
  anonymous:'Un signalement anonyme avec un lien au dossier n’est pas pris en charge. Retirez le lien pour soumettre un signalement anonyme sans lien.',
  checking:'Vérification de l’autorité actuelle…',unavailable:'La vérification de l’autorité est indisponible. Le lien au dossier est désactivé.',
  receipt:'Signalement enregistré',bound:'Le lien au dossier a été enregistré. Tout accès ultérieur dépend de votre autorité actuelle.',
  unbound:'Le suivi opérationnel est enregistré; le pouvoir de traitement reste à établir. Aucun lien au dossier n’est consigné et ce reçu ne donne pas accès au signalement.',
  uncertain:'Le résultat de la soumission est incertain. Vérifiez avant de soumettre de nouveau.',failed:'Le signalement n’a pas pu être soumis.',
 }:{
  title:'Report a health and safety incident',open:'Write a report',cancel:'Close',
  scope:'An unbound report returns a receipt only. It grants no access to incident records, including for your own case.',
  binding:'Explicitly link this new report to this case for authorized handling',
  anonymous:'Anonymous reporting with a case link is unavailable. Remove the link to submit an anonymous unbound report.',
  checking:'Checking current authority…',unavailable:'The authority check is unavailable. Case linking is disabled.',
  receipt:'Report recorded',bound:'The case link was recorded. Later access depends on your current authority.',
  unbound:'Operational follow-through is recorded; handling authority remains pending. No case link was recorded. This receipt grants no access to the report.',
  uncertain:'The submission outcome is uncertain. Check before submitting again.',failed:'The report could not be submitted.',
 }
 const [open,setOpen]=useState(false),[eligibility,setEligibility]=useState<'checking'|'allowed'|'denied'|'unavailable'>('checking')
 const [linked,setLinked]=useState(false),[receipt,setReceipt]=useState<{incidentNumber:string;caseBound:boolean}|null>(null)
 const active=useRef(false)
 useEffect(()=>{
  active.current=true
  const controller=new AbortController()
  const params=new URLSearchParams({caseId,caseKind})
  void scopedFetch(`/api/health-safety/incidents/case-options?${params}`,{signal:controller.signal,headers:{'x-ue-expected-organization':organizationId}}).then(async response=>{
   if(!response.ok)throw Error('Current authority unavailable')
   const result=envelopeData(await response.json())
   if(result.scope!=='current_restricted_case_handling_authority'||typeof result.eligible!=='boolean')throw Error('Current authority receipt unavailable')
   if(!controller.signal.aborted)setEligibility(result.eligible?'allowed':'denied')
  }).catch(()=>{if(!controller.signal.aborted)setEligibility('unavailable')})
  return()=>{active.current=false;controller.abort()}
 },[organizationId,caseId,caseKind,scopedFetch])
 const submit=async(data:IncidentFormData)=>{
  const binding=linked&&eligibility==='allowed'?{kind:caseKind,id:caseId}:undefined
  let response:Response
  try{response=await scopedFetch('/api/health-safety/incidents',{method:'POST',headers:{'content-type':'application/json','x-ue-expected-organization':organizationId},body:JSON.stringify({...toIncidentRequest(data),...(binding?{caseBinding:binding}:{})})})}
  catch{if(!active.current)return;throw Error(copy.uncertain)}
  if(!active.current)return
  if(!response.ok)throw Error(localizedIncidentFailure(response.status,locale,await readApiError(response,copy.failed)))
  let result:ReturnType<typeof envelopeData>
  try{result=envelopeData(await response.json())}catch{if(!active.current)return;throw Error(copy.uncertain)}
  if(result.scope!=='submission_receipt'||!isRecord(result.receipt)||result.receipt.submitted!==true||typeof result.receipt.incidentNumber!=='string'||typeof result.receipt.caseBound!=='boolean')throw Error(copy.uncertain)
  if(result.receipt.caseBound!==Boolean(binding))throw Error(copy.uncertain)
  const followup=result.receipt.followup
  if(!binding&&(!isRecord(followup)||typeof followup.id!=='string'||followup.authorityState!=='authority_pending'||followup.ownerAssigned!==false||followup.acknowledged!==false))throw Error(copy.uncertain)
  if(active.current)setReceipt({incidentNumber:result.receipt.incidentNumber,caseBound:result.receipt.caseBound})
 }
 return <section aria-label={copy.title} className="space-y-3 rounded-lg border p-4">
  <h2 className="text-lg font-semibold">{copy.title}</h2><p>{copy.scope}</p>
  {!open?<Button onClick={()=>setOpen(true)}>{copy.open}</Button>:receipt?<div role="status"><p>{copy.receipt}: {receipt.incidentNumber}</p><p>{receipt.caseBound?copy.bound:copy.unbound}</p></div>:<>
   {eligibility==='checking'&&<p role="status">{copy.checking}</p>}
   {eligibility==='unavailable'&&<p role="status">{copy.unavailable}</p>}
   {eligibility==='allowed'&&<label className="flex items-start gap-2"><input type="checkbox" checked={linked} onChange={event=>setLinked(event.target.checked)}/><span>{copy.binding}</span></label>}
   {linked&&<p>{copy.anonymous}</p>}
   <IncidentReportForm locale={locale} onSubmit={submit} onCancel={()=>setOpen(false)}/>
  </>}
  {eligibility==='allowed'&&<CaseCommitteeContextPanel organizationId={organizationId} caseId={caseId} caseKind={caseKind}/>}
 </section>
}
