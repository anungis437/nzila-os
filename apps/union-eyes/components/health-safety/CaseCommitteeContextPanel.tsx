'use client'
import {useCallback,useEffect,useId,useRef,useState} from 'react'
import {useLocale} from 'next-intl'
import {Button} from '@/components/ui/button'
import {envelopeData,isRecord,readApiError} from '@/lib/client/api-envelope'
import type {IncidentCaseBinding} from '@/lib/health-safety/incident-authority'
import {useCanonicalActorScope,useWorkspaceFetch} from '@/lib/hooks/use-canonical-actor-scope'
type Props={organizationId:string;caseId:string;caseKind:IncidentCaseBinding['kind']}
type Context={id:string;committeeId:string;status:'proposed'|'reviewed'|'revoked';version:number;sourceInstrument:string}
type Committee={id:string;name:string;workplace:string}
type Incident={id:string;incidentNumber:string;description:string;locationDescription:string|null;whatHappened:string|null}
const copy={en:{title:'Committee source context',scope:'A reviewed source context is a filter intersecting your current restricted case handling authority. It does not appoint a committee, grant health-information rights or establish an independent review.',source:'Source reference',committee:'Active committee context',propose:'Record source proposal',review:'Record source review',revoke:'Revoke source context',view:'Read currently entitled incident records',reload:'Reload source contexts',empty:'No source context has been recorded for this case.',noCommittee:'No active committee context is currently available.',failed:'Source contexts could not be loaded.',uncertain:'The outcome is uncertain. Reload before trying again.',proposed:'Proposed source',reviewed:'Reviewed source',revoked:'Revoked source',noRecords:'No incident records fall within this current authorized context.'},fr:{title:'Contexte documentaire du comité',scope:'Un contexte examiné est un filtre qui croise votre pouvoir actuel de traitement restreint du dossier. Il ne nomme pas un comité, ne confère aucun droit sur les renseignements de santé et ne constitue pas un examen indépendant.',source:'Référence de la source',committee:'Contexte de comité actif',propose:'Consigner la proposition',review:'Consigner l’examen de la source',revoke:'Révoquer le contexte',view:'Consulter les incidents actuellement autorisés',reload:'Recharger les contextes',empty:'Aucun contexte documentaire n’a été consigné pour ce dossier.',noCommittee:'Aucun contexte de comité actif n’est disponible.',failed:'Impossible de charger les contextes.',uncertain:'Le résultat est incertain. Rechargez avant de réessayer.',proposed:'Source proposée',reviewed:'Source examinée',revoked:'Source révoquée',noRecords:'Aucun incident ne relève de ce contexte actuellement autorisé.'}}
export function CaseCommitteeContextPanel(props:Props){const scope=useCanonicalActorScope(props.organizationId);return scope.actorId?<ContextScope key={`${scope.key}:${props.caseKind}:${props.caseId}`} {...props}/>:null}
function ContextScope({organizationId,caseId,caseKind}:Props){
 const committeeSelectId=useId()
 const {request:scopedFetch}=useWorkspaceFetch()
 const t=copy[useLocale().startsWith('fr')?'fr':'en'],active=useRef(false)
 const [state,setState]=useState<{contexts:Context[];committees:Committee[]}|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(true),[acting,setActing]=useState(false),[mustReload,setMustReload]=useState(false),[committeeId,setCommitteeId]=useState(''),[source,setSource]=useState(''),[records,setRecords]=useState<{contextId:string;data:Incident[]}|null>(null)
 const context=useCallback((value:unknown):Context=>{
  if(!isRecord(value)||typeof value.id!=='string'||typeof value.committeeId!=='string'||typeof value.sourceInstrument!=='string'||!['proposed','reviewed','revoked'].includes(String(value.status))||typeof value.version!=='number'||!Number.isInteger(value.version)||value.version<1||value.organizationId!==organizationId||(caseKind==='claim'?value.claimId!==caseId||value.grievanceId!==null:value.grievanceId!==caseId||value.claimId!==null))throw Error(t.uncertain)
  return value as unknown as Context
 },[organizationId,caseId,caseKind,t])
 const load=useCallback(async(signal?:AbortSignal)=>{
  try{
   const params=new URLSearchParams({caseId,caseKind}),response=await scopedFetch(`/api/health-safety/committee-contexts?${params}`,{signal,headers:{'x-ue-expected-organization':organizationId}})
   if(!response.ok)throw Error(await readApiError(response,t.failed))
   const result=envelopeData(await response.json())
   if(result.scope!=='source_context_filter_only'||!Array.isArray(result.data)||!Array.isArray(result.committees))throw Error(t.failed)
   const contexts=result.data.map(context),committees=result.committees.map(value=>{if(!isRecord(value)||typeof value.id!=='string'||typeof value.name!=='string'||typeof value.workplace!=='string')throw Error(t.failed);return value as unknown as Committee})
   if(active.current&&!signal?.aborted){setState({contexts,committees});setError(null);setMustReload(false);setRecords(null)}
  }catch(reason){if(active.current&&!signal?.aborted){setState(null);setRecords(null);setError(reason instanceof Error?reason.message:t.failed)}}
  finally{if(active.current&&!signal?.aborted)setBusy(false)}
 },[caseId,caseKind,organizationId,context,t,scopedFetch])
 useEffect(()=>{active.current=true;const controller=new AbortController();void Promise.resolve().then(()=>{if(!controller.signal.aborted)return load(controller.signal)});return()=>{active.current=false;controller.abort()}},[load])
 const mutate=async(existing?:Context,action?:'review'|'revoke')=>{
  setActing(true);setError(null);setRecords(null)
  try{
   const response=await scopedFetch(existing?`/api/health-safety/committee-contexts/${existing.id}`:'/api/health-safety/committee-contexts',{method:existing?'PATCH':'POST',headers:{'content-type':'application/json','x-ue-expected-organization':organizationId},body:JSON.stringify(existing?{action,expectedVersion:existing.version}:{committeeId,sourceInstrument:source,caseBinding:{kind:caseKind,id:caseId}})})
   if(!response.ok)throw Error(await readApiError(response,t.uncertain))
   const result=envelopeData(await response.json())
   if(result.scope!=='source_context_filter_only')throw Error(t.uncertain)
   const updated=context(result.data),expectedStatus=existing?action==='review'?'reviewed':'revoked':'proposed'
   if(updated.status!==expectedStatus||updated.version!==(existing?existing.version+1:1)||(existing&&updated.id!==existing.id))throw Error(t.uncertain)
   if(active.current){setState(old=>old?{...old,contexts:existing?old.contexts.map(row=>row.id===updated.id?updated:row):[updated,...old.contexts]}:old);if(!existing)setSource('')}
  }catch(reason){if(active.current){setMustReload(true);setError(`${reason instanceof Error?reason.message:t.uncertain} ${t.uncertain}`)}}
  finally{if(active.current)setActing(false)}
 }
 const view=async(item:Context)=>{
  setActing(true);setError(null);setRecords(null)
  try{
   const response=await scopedFetch(`/api/health-safety/committee-contexts/${item.id}/incidents`,{headers:{'x-ue-expected-organization':organizationId}})
   if(!response.ok)throw Error(await readApiError(response,t.failed))
   const result=envelopeData(await response.json())
   if(result.scope!=='reviewed_context_intersected_with_current_case_authority'||!Array.isArray(result.data))throw Error(t.failed)
   const data=result.data.map(value=>{if(!isRecord(value)||typeof value.id!=='string'||typeof value.incidentNumber!=='string'||typeof value.description!=='string'||!(value.locationDescription===null||typeof value.locationDescription==='string')||!(value.whatHappened===null||typeof value.whatHappened==='string'))throw Error(t.failed);return value as unknown as Incident})
   if(active.current)setRecords({contextId:item.id,data})
  }catch(reason){if(active.current){setRecords(null);setError(reason instanceof Error?reason.message:t.failed)}}
  finally{if(active.current)setActing(false)}
 }
 return <section className="space-y-3 rounded border p-4"><h2 className="font-semibold">{t.title}</h2><p>{t.scope}</p>
  <Button disabled={busy||acting} onClick={()=>{setBusy(true);void load()}}>{t.reload}</Button>{error&&<p role="alert">{error}</p>}
  {state&&<><div className="block"><label htmlFor={committeeSelectId}>{t.committee}</label><select id={committeeSelectId} value={committeeId} onChange={event=>setCommitteeId(event.target.value)} className="block border p-2"><option value="">—</option>{state.committees.map(option=><option key={option.id} value={option.id}>{option.name} · {option.workplace}</option>)}</select></div>
   {state.committees.length===0&&<p>{t.noCommittee}</p>}<label className="block">{t.source}<input value={source} maxLength={2000} onChange={event=>setSource(event.target.value)} className="block w-full border p-2"/></label><Button disabled={busy||acting||mustReload||!committeeId||!source.trim()} onClick={()=>void mutate()}>{t.propose}</Button>
   {state.contexts.length===0&&<p>{t.empty}</p>}{state.contexts.map(item=><article key={item.id} className="space-y-2 border-t pt-3"><h3>{t[item.status]}</h3><p>{item.sourceInstrument}</p>
    {item.status==='proposed'&&<Button disabled={busy||acting||mustReload} onClick={()=>void mutate(item,'review')}>{t.review}</Button>}
    {item.status!=='revoked'&&<Button disabled={busy||acting||mustReload} onClick={()=>void mutate(item,'revoke')}>{t.revoke}</Button>}
    {item.status==='reviewed'&&<Button disabled={busy||acting||mustReload} onClick={()=>void view(item)}>{t.view}</Button>}
    {records?.contextId===item.id&&<div>{records.data.length===0?<p>{t.noRecords}</p>:records.data.map(record=><article key={record.id} className="space-y-1 rounded border p-3"><h4>{record.incidentNumber}</h4><p className="whitespace-pre-wrap">{record.description}</p>{record.locationDescription&&<p>{record.locationDescription}</p>}{record.whatHappened&&<p className="whitespace-pre-wrap">{record.whatHappened}</p>}</article>)}</div>}
   </article>)}</>}
 </section>
}
