'use client'
import { useEffect,useState } from 'react'
import { useLocale } from 'next-intl'
import { envelopeData,isRecord,readApiError } from '@/lib/client/api-envelope'
import type { IncidentCaseBinding } from '@/lib/health-safety/incident-authority'
const copy={
 en:{noticePolicy:'Applicable reporting and notice requirements must be confirmed under the rules that govern your situation; no legal reporting deadline is calculated here.',intakeDescription:'Record a workplace incident. Intake returns a receipt; it does not assign a handler or send an external notice.',receiptDescription:'The report was stored. No safety-team notification or external delivery is confirmed by this receipt.',claim:'Claim',grievance:'Grievance',label:'Case handling link (optional)',unlinked:'Submit without a case link',help:'Only cases you currently have authority to handle are offered. A link is recorded only for a new attributed report. Anonymous reports must remain unlinked.',search:'Search case reference',loading:'Loading eligible cases…',error:'Case links could not be loaded. You may still submit without a link.',scope:'Incident lists and figures cover only case-linked reports you currently have authority to read. They exclude historical, unlinked and anonymous reports. A zero count does not establish that the workplace is incident-free.',receipt:'Report recorded',unboundReceipt:'This receipt confirms intake and operational follow-through while handling authority remains pending. It does not grant access to the report or assign a clinical handler.',boundReceipt:'The report was linked through your current case handling authority.'},
 fr:{noticePolicy:'Les exigences applicables de signalement et d’avis doivent être confirmées selon les règles de votre situation; aucun délai légal n’est calculé ici.',intakeDescription:'Consignez un incident au travail. La réception produit un reçu; elle ne désigne pas de responsable et n’envoie aucun avis externe.',receiptDescription:'Le signalement a été enregistré. Ce reçu ne confirme aucune notification à une équipe ni aucune transmission externe.',claim:'Réclamation',grievance:'Grief',label:'Lien au dossier (facultatif)',unlinked:'Soumettre sans lien au dossier',help:'Seuls les dossiers que vous avez actuellement le pouvoir de traiter sont proposés. Un lien est consigné uniquement pour un nouveau signalement attribué. Les signalements anonymes doivent rester sans lien.',search:'Rechercher la référence du dossier',loading:'Chargement des dossiers admissibles…',error:'Impossible de charger les liens. Vous pouvez soumettre sans lien.',scope:'Les listes et les chiffres portent uniquement sur les signalements liés aux dossiers que vous avez actuellement le droit de consulter. Ils excluent les signalements historiques, sans lien et anonymes. Un total nul ne prouve pas l’absence d’incidents au travail.',receipt:'Signalement enregistré',unboundReceipt:'Ce reçu confirme la réception et le suivi opérationnel; le pouvoir de traitement reste à établir. Il ne donne aucun droit de consultation et ne désigne aucun responsable clinique.',boundReceipt:'Le signalement a été lié au dossier selon votre pouvoir actuel de traitement.'},
}
export const incidentBoundaryCopy=(locale:string)=>copy[locale.startsWith('fr')?'fr':'en']
export function IncidentScopeNotice(){const text=incidentBoundaryCopy(useLocale());return <p role="note" className="text-sm text-muted-foreground">{text.scope}</p>}
export function IncidentCaseContext({organizationId,value,onChange}:{organizationId:string;value?:IncidentCaseBinding;onChange:(binding:IncidentCaseBinding|undefined)=>void}){
 const text=incidentBoundaryCopy(useLocale()),[search,setSearch]=useState('')
 const [state,setState]=useState<{key:string;cases:Array<IncidentCaseBinding&{reference:string}>;error?:string}|null>(null)
 const key=organizationId+'|'+search
 useEffect(()=>{
  const controller=new AbortController()
  void (async()=>{
   try{
    const response=await fetch('/api/health-safety/incidents/case-options?search='+encodeURIComponent(search),{signal:controller.signal,headers:{'x-ue-expected-organization':organizationId}})
    if(!response.ok)throw new Error(await readApiError(response,text.error))
    const payload=envelopeData(await response.json())
    if(payload.scope!=='current_restricted_case_handling_authority'||!Array.isArray(payload.cases)||!payload.cases.every(row=>isRecord(row)&&['claim','grievance'].includes(String(row.kind))&&typeof row.id==='string'&&typeof row.reference==='string'))throw new Error(text.error)
    if(!controller.signal.aborted)setState({key,cases:payload.cases as Array<IncidentCaseBinding&{reference:string}>})
   }catch(error){if(!controller.signal.aborted)setState({key,cases:[],error:error instanceof Error?error.message:text.error})}
  })()
  return()=>controller.abort()
 },[organizationId,search,key,text.error])
 const current=state?.key===key?state:null
 return <fieldset className="space-y-2 rounded border p-4"><legend>{text.label}</legend><p className="text-sm text-muted-foreground">{text.help}</p>
  <label className="block">{text.search}<input className="block w-full rounded border p-2" value={search} onChange={event=>{onChange(undefined);setSearch(event.target.value)}}/></label>
  {!current?<p role="status">{text.loading}</p>:current.error?<p role="alert">{current.error}</p>:null}
  <select aria-label={text.label} className="w-full rounded border p-2" value={value?value.kind+':'+value.id:''} onChange={event=>{
   const selected=current?.cases.find(row=>row.kind+':'+row.id===event.target.value);onChange(selected?{kind:selected.kind,id:selected.id}:undefined)
  }}><option value="">{text.unlinked}</option>{current?.cases.map(row=><option key={row.kind+':'+row.id} value={row.kind+':'+row.id}>{row.kind==='claim'?text.claim:text.grievance} — {row.reference}</option>)}</select>
 </fieldset>
}
