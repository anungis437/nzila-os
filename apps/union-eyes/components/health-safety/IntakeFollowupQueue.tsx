'use client'
import {useCallback,useEffect,useRef,useState} from 'react'
import {useLocale} from 'next-intl'
import {useOrganizationId} from '@/lib/hooks/use-organization'
import {Button} from '@/components/ui/button'
import {envelopeData,isRecord,readApiError} from '@/lib/client/api-envelope'
const text={en:{title:'Health and safety intake receipt follow-through',scope:'Operational receipt metadata only. This queue grants no access to incident content. An acknowledgment records receipt; handling authority remains pending.',limits:'Only new unbound reports submitted under this protocol are included. Historical reports are retained and are not silently added. An empty queue does not establish that there are no workplace incidents.',empty:'No new intake receipts are visible in this queue.',reload:'Reload receipts',claim:'Take operational ownership',ack:'Acknowledge receipt',pending:'Handling authority pending',unowned:'No operational owner',you:'Owned by you',other:'Another operational owner',acknowledged:'Receipt acknowledged',unacknowledged:'Receipt not yet acknowledged',failed:'The receipt queue could not be loaded.',uncertain:'The outcome is uncertain. Reload the receipts before trying again.',select:'Select an organization to view operational receipts.',loading:'Loading receipts…'},fr:{title:'Suivi opérationnel des reçus de santé et sécurité',scope:'Métadonnées de réception uniquement. Cette file ne donne pas accès au contenu des incidents. Un accusé confirme la réception; le pouvoir de traitement reste à établir.',limits:'Seuls les nouveaux signalements sans lien soumis selon ce protocole sont inclus. Les signalements historiques sont conservés et ne sont pas ajoutés implicitement. Une file vide ne prouve pas l’absence d’incidents au travail.',empty:'Aucun nouveau reçu n’est visible dans cette file.',reload:'Recharger les reçus',claim:'Prendre la responsabilité opérationnelle',ack:'Accuser réception',pending:'Pouvoir de traitement à établir',unowned:'Aucun responsable opérationnel',you:'Vous êtes responsable',other:'Autre responsable opérationnel',acknowledged:'Réception confirmée',unacknowledged:'Réception non confirmée',failed:'Impossible de charger les reçus.',uncertain:'Le résultat est incertain. Rechargez les reçus avant de réessayer.',select:'Sélectionnez une organisation pour consulter les reçus opérationnels.',loading:'Chargement des reçus…'}}
type Row={id:string;organizationId:string;incidentNumber:string;authorityState:'authority_pending';ownerUserId:string|null;acknowledgedBy:string|null;acknowledgedAt:string|null;createdAt:string;version:number}
function row(value:unknown,organizationId:string):Row{
 if(!isRecord(value)||value.organizationId!==organizationId||typeof value.id!=='string'||typeof value.incidentNumber!=='string'||value.authorityState!=='authority_pending'||typeof value.version!=='number'||!Number.isInteger(value.version)||value.version<1||!(value.ownerUserId===null||typeof value.ownerUserId==='string')||!(value.acknowledgedBy===null||typeof value.acknowledgedBy==='string')||!(value.acknowledgedAt===null||typeof value.acknowledgedAt==='string')||typeof value.createdAt!=='string'||!Number.isFinite(Date.parse(value.createdAt))||(value.acknowledgedBy===null)!==(value.acknowledgedAt===null)||(value.acknowledgedBy!==null&&value.acknowledgedBy!==value.ownerUserId))throw Error('No verifiable operational receipt was returned')
 if(value.acknowledgedAt!==null&&!Number.isFinite(Date.parse(value.acknowledgedAt)))throw Error('No verifiable acknowledgment time was returned')
 return value as unknown as Row
}
export function IntakeFollowupQueue(){const organizationId=useOrganizationId(),locale=useLocale();return organizationId?<QueueScope key={organizationId} organizationId={organizationId}/>:<p>{text[locale.startsWith('fr')?'fr':'en'].select}</p>}
function QueueScope({organizationId}:{organizationId:string}){
 const locale=useLocale(),t=text[locale.startsWith('fr')?'fr':'en'],active=useRef(false)
 const [data,setData]=useState<{rows:Row[];actorUserId:string}|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(true),[acting,setActing]=useState(false),[mustReload,setMustReload]=useState(false)
 const load=useCallback(async(signal?:AbortSignal)=>{
  try{
   const response=await fetch('/api/health-safety/intake-followups',{signal,headers:{'x-ue-expected-organization':organizationId}})
   if(!response.ok)throw Error(await readApiError(response,t.failed))
   const result=envelopeData(await response.json())
   if(result.scope!=='operational_receipt_metadata_only'||result.contentAccess!==false||result.clinicalResolution!==false||typeof result.actorUserId!=='string'||!Array.isArray(result.data))throw Error(t.failed)
   const rows=result.data.map(value=>row(value,organizationId))
   if(active.current&&!signal?.aborted){setData({rows,actorUserId:result.actorUserId});setError(null);setMustReload(false)}
  }catch(reason){if(active.current&&!signal?.aborted){setData(null);setError(reason instanceof Error?reason.message:t.failed)}}
  finally{if(active.current&&!signal?.aborted)setBusy(false)}
 },[organizationId,t])
 useEffect(()=>{active.current=true;const controller=new AbortController();void Promise.resolve().then(()=>{if(!controller.signal.aborted)return load(controller.signal)});return()=>{active.current=false;controller.abort()}},[load])
 const act=async(receipt:Row,action:'take_ownership'|'acknowledge')=>{
  if(!data)return
  setActing(true);setError(null)
  try{
   const response=await fetch(`/api/health-safety/intake-followups/${receipt.id}`,{method:'PATCH',headers:{'content-type':'application/json','x-ue-expected-organization':organizationId},body:JSON.stringify({action,expectedVersion:receipt.version})})
   if(!response.ok)throw Error(await readApiError(response,t.uncertain))
   const result=envelopeData(await response.json())
   if(result.scope!=='operational_receipt_metadata_only'||result.contentAccess!==false||result.clinicalResolution!==false)throw Error(t.uncertain)
   const updated=row(result.data,organizationId)
   if(updated.id!==receipt.id||updated.version!==receipt.version+1||updated.ownerUserId!==data.actorUserId||(action==='acknowledge'&&updated.acknowledgedBy!==data.actorUserId))throw Error(t.uncertain)
   if(active.current)setData({...data,rows:data.rows.map(old=>old.id===updated.id?updated:old)})
  }catch(reason){if(active.current){setMustReload(true);setError(`${reason instanceof Error?reason.message:t.uncertain} ${t.uncertain}`)}}
  finally{if(active.current)setActing(false)}
 }
 return <section className="space-y-4 p-6">
  <h1 className="text-2xl font-semibold">{t.title}</h1><p>{t.scope}</p><p className="text-sm text-muted-foreground">{t.limits}</p>
  <Button disabled={busy||acting} onClick={()=>{setBusy(true);void load()}}>{t.reload}</Button>
  {error&&<p role="alert">{error}</p>}{busy&&<p role="status">{t.loading}</p>}
  {!busy&&data&&data.rows.length===0&&<p>{t.empty}</p>}
  {data&&data.rows.map(receipt=><article key={receipt.id} className="space-y-2 rounded border p-4">
   <h2 className="font-semibold">{receipt.incidentNumber}</h2><p>{new Date(receipt.createdAt).toLocaleString(locale)}</p><p>{t.pending}</p>
   <p>{receipt.ownerUserId===null?t.unowned:receipt.ownerUserId===data.actorUserId?t.you:t.other}</p><p>{receipt.acknowledgedBy===null?t.unacknowledged:t.acknowledged}</p>
   {receipt.ownerUserId!==data.actorUserId&&<Button disabled={busy||acting||mustReload} onClick={()=>void act(receipt,'take_ownership')}>{t.claim}</Button>}
   {receipt.ownerUserId===data.actorUserId&&receipt.acknowledgedBy===null&&<Button disabled={busy||acting||mustReload} onClick={()=>void act(receipt,'acknowledge')}>{t.ack}</Button>}
  </article>)}
 </section>
}
