'use client'
import {useEffect,useRef,useState,type FormEvent} from 'react'
import {useCanonicalActorScope,useWorkspaceFetch} from '@/lib/hooks/use-canonical-actor-scope'
import {Button} from '@/components/ui/button'
import {ExternalPacketChoiceQuerySchema,ExternalPacketPrepareCommandSchema,type ExternalPacketChoices} from '@/lib/representation-workflows/external-packet-contract'
import {loadExternalPacketChoices,retryExternalPacketPrepare,type PendingExternalPacketPrepare} from '@/lib/representation-workflows/client/external-packet'
import {ExternalPacketPanel} from './external-packet-console'
import {useProcedureWords} from './controls'
const input='block w-full rounded border p-2'
type Props={organizationId:string;grievanceId:string}
export function ExternalPacketPreparationConsole(props:Props){
 const t=useProcedureWords(),scope=useCanonicalActorScope(props.organizationId)
 if(!scope.actorId)return <p role="alert">{t('Reload your current account before preparing a packet.','Rechargez votre compte actuel avant de préparer une transmission.')}</p>
 return <Workspace key={scope.key+':'+props.grievanceId} {...props} actorUserId={scope.actorId}/>
}
function Workspace({organizationId,grievanceId:caseId,actorUserId}:Props&{actorUserId:string}){
 const t=useProcedureWords(),{request,assertCurrent}=useWorkspaceFetch()
 const [choices,setChoices]=useState<ExternalPacketChoices|null>(null),[pending,setPending]=useState<PendingExternalPacketPrepare|null>(null),[requestId,setRequestId]=useState<string|null>(null)
 const [notice,setNotice]=useState<null|'input'|'load'|'unknown'>(null),[busy,setBusy]=useState(false)
 const inFlight=useRef(false),active=useRef<AbortController|null>(null)
 useEffect(()=>()=>active.current?.abort(),[])
 async function discover(event:FormEvent<HTMLFormElement>){event.preventDefault();if(inFlight.current||pending)return
  const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim()
  const parsed=ExternalPacketChoiceQuerySchema.safeParse({riskClass:value('riskClass'),requiredApprovals:Number(value('requiredApprovals')),expiresAt:value('date')+'T'+value('time')+':00'+value('offset')})
  if(!parsed.success){setNotice('input');return}
  inFlight.current=true;active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setNotice(null);setChoices(null);setRequestId(null)
  try{const next=await loadExternalPacketChoices(organizationId,caseId,parsed.data,request,c.signal);assertCurrent();if(!c.signal.aborted)setChoices(next)}
  catch{if(!c.signal.aborted)setNotice('load')}finally{inFlight.current=false;if(!c.signal.aborted)setBusy(false)}
 }
 async function perform(intent:PendingExternalPacketPrepare){if(inFlight.current)return;inFlight.current=true;active.current?.abort();const c=new AbortController();active.current=c
  setBusy(true);setPending(intent);setNotice(null)
  try{const result=await retryExternalPacketPrepare(intent,request,c.signal);assertCurrent();if(c.signal.aborted)return
   setPending(result.verified?null:result.pending);if(result.verified){setRequestId(result.view.requestId);setChoices(null)}else setNotice('unknown')
  }catch{if(!c.signal.aborted)setNotice('unknown')}finally{inFlight.current=false;if(!c.signal.aborted)setBusy(false)}
 }
 function prepare(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!choices||pending||inFlight.current)return
  try{const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim()
   if(data.get('confirm')!=='on')throw Error('Exact scope confirmation required')
   const packet=choices.packets.find(p=>p.packetId+'/'+p.attestationRecordId===value('packet')&&p.hasVerifiedSignature),recipient=choices.recipients.find(r=>r.authorityId===value('recipient'))
   const approverUserIds=data.getAll('approver').map(String)
   if(!packet||!recipient||approverUserIds.some(id=>!choices.authorizers.some(a=>a.userId===id)))throw Error('Current choices required')
   const command=ExternalPacketPrepareCommandSchema.parse({operationId:crypto.randomUUID(),packetId:packet.packetId,packetSha256:packet.packetSha256,attestationRecordId:packet.attestationRecordId,
    representationAuthorityId:recipient.authorityId,expiresAt:choices.expiresAt,sourceInstrument:{reference:value('sourceReference'),sha256:value('sourceSha256')},purpose:'national_lro_handoff',
    consentWording:value('consentWording'),riskClass:choices.riskClass,requiredApprovals:choices.requiredApprovals,approverUserIds})
   void perform({organizationId,actorUserId,caseId,command,attempted:false,accepted:false})
  }catch{setNotice('input')}
 }
 const signed=choices?.packets.filter(p=>p.hasVerifiedSignature)??[]
 return <section aria-label={t('Prepare external packet','Préparer une transmission externe')} className="space-y-4 rounded border p-4">
  <h3 className="font-semibold">{t('Prepare a purpose-bound external packet','Préparer une transmission externe à objet précis')}</h3>
  <p>{t('Choose an already signed case packet and a recorded external recipient. Preparation requests consent and approval; it does not itself grant access or release bytes.','Choisissez un dossier déjà signé et un destinataire externe consigné. La préparation demande le consentement et l’approbation; elle n’accorde elle-même aucun accès et ne transmet aucun fichier.')}</p>
  {notice&&<p role="alert">{({input:t('Review the term, risk, named approval lines, exact signed packet and actual source details.','Vérifiez la durée, le risque, les approbateurs désignés, le dossier signé exact et la source réelle.'),load:t('Current eligible choices could not be verified. Check your case authority and try again.','Les choix admissibles actuels n’ont pas pu être vérifiés. Vérifiez votre autorité sur le dossier et réessayez.'),unknown:t('Preparation is unconfirmed. Verify or retry this same intent before creating another.','La préparation n’est pas confirmée. Vérifiez ou réessayez cette même demande avant d’en créer une autre.')})[notice]}</p>}
  <form onSubmit={e=>void discover(e)} onChange={()=>setChoices(null)}><fieldset disabled={busy||!!pending} className="space-y-3">
   <legend>{t('Requested term and review floor','Durée demandée et seuil d’approbation')}</legend>
   <label className="block">{t('Risk classification','Catégorie de risque')}<select name="riskClass" required defaultValue="" className={input}><option value="">{t('Choose','Choisir')}</option>{(['low','medium','high','critical'] as const).map(v=><option key={v} value={v}>{({low:t('Low','Faible'),medium:t('Medium','Moyen'),high:t('High','Élevé'),critical:t('Critical','Critique')})[v]}</option>)}</select></label>
   <label className="block">{t('Required approvals','Approbations requises')}<input name="requiredApprovals" type="number" required min="1" max="100" className={input}/></label>
   <p>{t('High and critical risk require at least two current authority lines. Record the actual expiry with its explicit UTC offset.','Les risques élevés et critiques exigent au moins deux approbateurs actuellement autorisés. Consignez l’expiration réelle et le décalage UTC explicite.')}</p>
   <label className="block">{t('Expiry date','Date d’expiration')}<input name="date" type="date" required className={input}/></label>
   <label className="block">{t('Expiry time','Heure d’expiration')}<input name="time" type="time" required className={input}/></label>
   <label className="block">{t('Explicit UTC offset','Décalage UTC explicite')}<input name="offset" required pattern="[+-][0-9]{2}:[0-9]{2}" placeholder="-05:00 / +00:00" className={input}/></label>
   <Button type="submit">{t('Load current eligible choices','Charger les choix admissibles actuels')}</Button>
  </fieldset></form>
  {choices&&(signed.length===0||choices.recipients.length===0||choices.authorizers.length<choices.requiredApprovals)&&<p role="status">{t('No complete eligible combination was found. A signed full packet, named external recipient and sufficient current approval lines are required.','Aucune combinaison admissible complète n’a été trouvée. Un dossier complet signé, un destinataire externe désigné et un nombre suffisant d’approbateurs actuellement autorisés sont requis.')}</p>}
  {choices&&signed.length>0&&choices.recipients.length>0&&choices.authorizers.length>=choices.requiredApprovals&&<form onSubmit={prepare}><fieldset disabled={busy||!!pending} className="space-y-3">
   <legend>{t('Exact packet, recipient and consent request','Dossier exact, destinataire et demande de consentement')}</legend>
   <label className="block">{t('Signed case packet','Dossier signé')}<select name="packet" required defaultValue="" className={input}><option value="">{t('Choose','Choisir')}</option>{signed.map(p=><option key={p.packetId+'/'+p.attestationRecordId} value={p.packetId+'/'+p.attestationRecordId}>{p.assembledAt} · {p.packetId}</option>)}</select></label>
   <label className="block">{t('Named external recipient','Destinataire externe désigné')}<select name="recipient" required defaultValue="" className={input}><option value="">{t('Choose','Choisir')}</option>{choices.recipients.map(r=><option key={r.authorityId} value={r.authorityId}>{r.recipientUserId} · {r.source}</option>)}</select></label>
   <fieldset className="space-y-2"><legend>{t('Current named approval lines','Approbateurs désignés actuellement autorisés')}</legend>{choices.authorizers.map(a=><label className="block" key={a.userId}><input type="checkbox" name="approver" value={a.userId}/> {a.name}</label>)}</fieldset>
   <label className="block">{t('Actual source instrument reference','Référence réelle de l’instrument source')}<input name="sourceReference" required maxLength={2000} className={input}/></label>
   <label className="block">{t('Source instrument SHA-256','SHA-256 de l’instrument source')}<input name="sourceSha256" required pattern="[a-f0-9]{64}" maxLength={64} className={input} spellCheck={false}/></label>
   <label className="block">{t('Exact wording to present for member consent','Texte exact à présenter pour le consentement du membre')}<textarea name="consentWording" required maxLength={8000} className={input}/></label>
   <label className="block"><input name="confirm" type="checkbox" required/> {t('I have reviewed the exact packet, named recipient, term, source and requested approval lines.','J’ai vérifié le dossier exact, le destinataire désigné, la durée, la source et les approbateurs demandés.')}</label>
   <Button type="submit">{t('Prepare consent and approval request','Préparer la demande de consentement et d’approbation')}</Button>
  </fieldset></form>}
  {pending&&<Button disabled={busy} onClick={()=>void perform(pending)}>{t('Verify or retry the same preparation','Vérifier ou réessayer la même préparation')}</Button>}
  {requestId&&<ExternalPacketPanel organizationId={organizationId} actorUserId={actorUserId} requestId={requestId}/>}
 </section>
}
