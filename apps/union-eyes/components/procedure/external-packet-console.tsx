'use client'
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react'
import {useCanonicalActorScope,useWorkspaceFetch} from '@/lib/hooks/use-canonical-actor-scope'
import {Button} from '@/components/ui/button'
import {ExternalPacketActionCommandSchema,type ExternalPacketActionCommand,type ExternalPacketState,type ExternalPacketRelease} from '@/lib/representation-workflows/external-packet-contract'
import {listExternalPacketReceipts,loadExternalPacket,loadExternalPacketSignatureProfiles,retryExternalPacketAction,retryExternalPacketDownload,
 type PendingExternalPacketAction,type PendingExternalPacketDownload} from '@/lib/representation-workflows/client/external-packet'
import {useProcedureWords} from './controls'
const input='block w-full rounded border p-2'
type Props={organizationId:string;actorUserId:string}
type Pending={kind:'action';intent:PendingExternalPacketAction}|{kind:'download';intent:PendingExternalPacketDownload}
/** Own-party inbox only. Canonical membership selects the actor; current server
 * permissions control actions. A role or organizational title grants nothing. */
export function ExternalPacketInbox(props:Props){
 const t=useProcedureWords(),scope=useCanonicalActorScope(props.organizationId)
 if(scope.actorId!==props.actorUserId)return <p role="alert">{t('Reload your current account before opening packet records.','Rechargez votre compte actuel avant d’ouvrir les transmissions.')}</p>
 return <Inbox key={scope.key} {...props}/>
}
function Inbox({organizationId,actorUserId}:Props){
 const t=useProcedureWords(),{request,assertCurrent}=useWorkspaceFetch()
 const [list,setList]=useState<Awaited<ReturnType<typeof listExternalPacketReceipts>>|null>(null),[selected,setSelected]=useState<string|null>(null)
 const [error,setError]=useState(false),[busy,setBusy]=useState(false),inFlight=useRef(false)
 const load=useCallback(async(signal?:AbortSignal)=>{const next=await listExternalPacketReceipts(null,request,signal);assertCurrent();if(!signal?.aborted){setList(next);setError(false)}},[request,assertCurrent])
 useEffect(()=>{const c=new AbortController();void listExternalPacketReceipts(null,request,c.signal).then(next=>{if(!c.signal.aborted){setList(next);setError(false)}}).catch(()=>{if(!c.signal.aborted)setError(true)});return()=>c.abort()},[request])
 async function more(){if(!list?.cursor||inFlight.current)return;inFlight.current=true;setBusy(true)
  try{const next=await listExternalPacketReceipts(list.cursor,request);assertCurrent();setList(old=>old?{...next,requests:[...old.requests,...next.requests]}:next);setError(false)}
  catch{try{assertCurrent();setError(true)}catch{/* A workspace or account switch invalidates this old view; its failure must not update the current account. */}}finally{inFlight.current=false;try{assertCurrent();setBusy(false)}catch{/* A workspace or account switch invalidates this old view; its failure must not update the current account. */}}}
 return <section className="space-y-3 rounded border p-4" aria-label={t('External packet records','Transmissions externes')}>
  <h2 className="font-semibold">{t('Your external packet records','Vos transmissions externes')}</h2>
  {error&&<p role="alert">{t('Current packet records could not be verified. Try loading them again.','Les transmissions actuelles n’ont pas pu être vérifiées. Réessayez de les charger.')}</p>}
  {error&&<Button onClick={()=>void load().catch(()=>setError(true))}>{t('Reload packet list','Recharger la liste')}</Button>}
  {!list&&!error&&<p role="status">{t('Loading your records…','Chargement de vos transmissions…')}</p>}
  {list?.requests.length===0&&<p>{t('No packet records are available to this account.','Aucune transmission n’est disponible pour ce compte.')}</p>}
  <ul>{list?.requests.map(item=><li key={item.requestId}><Button onClick={()=>setSelected(item.requestId)}>{t('Open packet record','Ouvrir la transmission')} · <time dateTime={item.createdAt}>{item.createdAt}</time></Button></li>)}</ul>
  {list?.hasNext&&<Button disabled={busy} onClick={()=>void more()}>{t('Load older records','Charger les transmissions antérieures')}</Button>}
  {selected&&<ExternalPacketPanel key={selected} organizationId={organizationId} actorUserId={actorUserId} requestId={selected}/>}
 </section>
}
export function ExternalPacketPanel(props:Props&{requestId:string}){
 const t=useProcedureWords(),scope=useCanonicalActorScope(props.organizationId)
 if(scope.actorId!==props.actorUserId)return <p role="alert">{t('Reload your current account before opening packet records.','Rechargez votre compte actuel avant d’ouvrir les transmissions.')}</p>
 return <PacketWorkspace key={scope.key+':'+props.requestId} {...props}/>
}
function PacketWorkspace({organizationId,actorUserId,requestId}:Props&{requestId:string}){
 const t=useProcedureWords(),{request,assertCurrent}=useWorkspaceFetch()
 const [view,setView]=useState<ExternalPacketState|null>(null),[pending,setPending]=useState<Pending|null>(null)
 const [notice,setNotice]=useState<null|'load'|'input'|'unknown'|'confirmed'>(null),[busy,setBusy]=useState(false)
 const [profiles,setProfiles]=useState<Awaited<ReturnType<typeof loadExternalPacketSignatureProfiles>>>([])
 const [download,setDownload]=useState<{url:string;release:ExternalPacketRelease}|null>(null)
 const active=useRef<AbortController|null>(null),inFlight=useRef(false),scope={organizationId,actorUserId,requestId}
 const load=useCallback((signal?:AbortSignal)=>loadExternalPacket({organizationId,actorUserId,requestId},request,signal),[organizationId,actorUserId,requestId,request])
 useEffect(()=>{const c=new AbortController();active.current=c;void load(c.signal).then(v=>{if(!c.signal.aborted)setView(v)}).catch(()=>{if(!c.signal.aborted)setNotice('load')});return()=>{c.abort();active.current?.abort()}},[load])
 useEffect(()=>{if(!view?.permissions.canIssue)return;const c=new AbortController();void loadExternalPacketSignatureProfiles(request,c.signal)
  .then(next=>{if(!c.signal.aborted)setProfiles(next)}).catch(()=>{if(!c.signal.aborted)setNotice('load')});return()=>c.abort()},[view?.permissions.canIssue,request])
 useEffect(()=>()=>{if(download)URL.revokeObjectURL(download.url)},[download])
 useEffect(()=>{if(!view)return;const c=new AbortController(),delay=Math.min(2147483647,Math.max(0,Date.parse(view.binding.expiresAt)-Date.now()))
  if(delay===0)return
  const timer=setTimeout(()=>{setView(null);setDownload(null);void load(c.signal).then(v=>{if(!c.signal.aborted)setView(v)}).catch(()=>{if(!c.signal.aborted)setNotice('load')})},delay)
  return()=>{clearTimeout(timer);c.abort()}},[view,load])
 async function refresh(){if(inFlight.current)return;inFlight.current=true;setBusy(true);const c=new AbortController();active.current=c
  try{const next=await load(c.signal);assertCurrent();if(!c.signal.aborted){setView(next);if(!next.permissions.canDownload)setDownload(null);setNotice(pending?'unknown':null)}}
  catch{if(!c.signal.aborted){setView(null);setDownload(null);setNotice('load')}}finally{inFlight.current=false;if(!c.signal.aborted)setBusy(false)}}
 async function perform(next:Pending){if(inFlight.current)return;inFlight.current=true;active.current?.abort();const c=new AbortController();active.current=c
  setBusy(true);setPending(next);setNotice(null);setDownload(null)
  try{
   if(next.kind==='action'){
    const result=await retryExternalPacketAction(next.intent,request,c.signal);assertCurrent();if(c.signal.aborted)return
    setPending(result.verified?null:{kind:'action',intent:result.pending});setView(result.view);setNotice(result.verified?'confirmed':'unknown')
   }else{
    const result=await retryExternalPacketDownload(next.intent,request,c.signal);assertCurrent();if(c.signal.aborted)return
    setPending(result.verified?null:{kind:'download',intent:result.pending});setView(result.view);setNotice(result.verified?'confirmed':'unknown')
    if(result.verified){const url=URL.createObjectURL(new Blob([new Uint8Array(result.bytes)],{type:'application/zip'}));setDownload({url,release:result.release})}
   }
  }catch{if(!c.signal.aborted){setView(null);setNotice('unknown')}}finally{inFlight.current=false;if(!c.signal.aborted)setBusy(false)}
 }
 function submit(event:FormEvent<HTMLFormElement>,action:ExternalPacketActionCommand['action']){event.preventDefault();if(!view||pending||inFlight.current)return
  try{const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim(),yes=(name:string)=>data.get(name)==='on'
   const common={operationId:crypto.randomUUID(),bindingSha256:view.bindingSha256}
   const input=action==='consent'?{...common,agreeExactPurpose:yes('agree'),acknowledgePrivilegedContent:yes('privileged'),acknowledgeMedicalOrThirdPartyContent:yes('medical')}
    :action==='approve'?{...common,decision:value('decision'),rationale:value('rationale')||null}
    :action==='issue'?{...common,signatureId:value('signatureId'),approveExactExternalRelease:yes('agree')}
    :action==='acknowledge'?{...common,releaseId:download?.release.releaseId,archiveSha256:download?.release.archiveSha256,releaseSeal:download?.release.seal,acknowledgeExactPacket:yes('agree')}
    :{...common,reason:value('reason')}
   const command=ExternalPacketActionCommandSchema.parse({action,input});void perform({kind:'action',intent:{...scope,command,attempted:false,accepted:false}})
  }catch{setNotice('input')}
 }
 return <section className="space-y-4 rounded border p-4" aria-label={t('Review external packet','Examiner la transmission externe')}>
  <h3 className="font-semibold">{t('Review this exact packet','Examiner ce dossier exact')}</h3>
  <p>{t('An available action reflects current recorded permission. No delivery or acceptance is inferred from a prepared request.','Une action disponible reflète l’autorisation actuelle consignée. Une demande préparée ne prouve ni transmission ni acceptation.')}</p>
  {notice&&<p role={notice==='confirmed'?'status':'alert'}>{({load:t('The current record could not be verified. Reload before acting.','L’état actuel n’a pas pu être vérifié. Rechargez avant d’agir.'),input:t('Review the required choices and confirmations.','Vérifiez les choix et confirmations requis.'),unknown:t('The outcome is unconfirmed. Verify or retry the same intent before starting another action.','Le résultat n’est pas confirmé. Vérifiez ou réessayez la même demande avant une autre action.'),confirmed:t('The exact result was read back from the current record.','Le résultat exact a été relu dans l’état actuel.')})[notice]}</p>}
  <Button disabled={busy} onClick={()=>void refresh()}>{t('Refresh current record','Actualiser l’état actuel')}</Button>
  {pending&&<Button disabled={busy} onClick={()=>void perform(pending)}>{t('Verify or retry the same intent','Vérifier ou réessayer la même demande')}</Button>}
  {view&&<>
   <dl className="space-y-2"><dt>{t('Purpose','Objet')}</dt><dd>{t('National labour relations handoff','Transmission aux relations de travail nationales')}</dd>
    <dt>{t('Recorded consent wording','Texte de consentement consigné')}</dt><dd className="whitespace-pre-wrap">{view.binding.consentWording}</dd>
    <dt>{t('Source reference','Référence de source')}</dt><dd>{view.binding.sourceInstrument.reference}</dd>
    <dt>{t('Named recipient account','Compte destinataire désigné')}</dt><dd>{view.binding.representativeUserId}</dd>
    <dt>{t('Recipient organization','Organisation destinataire')}</dt><dd>{view.binding.representativeOrganizationId}</dd>
    <dt>{t('Expires (UTC)','Expiration (UTC)')}</dt><dd><time dateTime={view.binding.expiresAt}>{view.binding.expiresAt}</time></dd>
    <dt>{t('Document classifications','Catégories de documents')}</dt><dd>{view.binding.documentClasses.map(c=>({member_submission:t('Member submission','Soumission du membre'),member_disclosable:t('Member-disclosable','Communicable au membre'),union_working:t('Union working file','Dossier de travail syndical'),union_restricted:t('Restricted union file','Dossier syndical restreint'),third_party_restricted:t('Restricted third-party content','Contenu de tiers restreint'),privileged:t('Privileged content','Contenu privilégié'),counsel_controlled:t('Counsel-controlled','Sous contrôle du conseiller juridique')})[c]).join(', ')||t('No documents','Aucun document')}</dd></dl>
   <details><summary>{t('Exact packet references','Références du dossier exact')}</summary><p>{view.binding.packetId}</p><p className="break-all">{view.binding.packetSha256}</p><p className="break-all">{view.bindingSha256}</p></details>
   <fieldset disabled={busy||!!pending} className="space-y-4">
    {view.permissions.canConsent&&<form onSubmit={e=>submit(e,'consent')} className="space-y-2">
     <label className="block"><input type="checkbox" name="agree" required/> {t('I consent to this exact packet, named recipient and purpose under the wording above.','Je consens à ce dossier exact, à ce destinataire et à cet objet selon le texte ci-dessus.')}</label>
     {view.binding.containsLegalPrivilege&&<label className="block"><input type="checkbox" name="privileged" required/> {t('I acknowledge that this packet contains privileged content.','Je reconnais que ce dossier contient des renseignements privilégiés.')}</label>}
     {view.binding.containsMedicalOrThirdPartySensitive&&<label className="block"><input type="checkbox" name="medical" required/> {t('I acknowledge the medical or third-party sensitive content.','Je reconnais les renseignements médicaux ou sensibles concernant des tiers.')}</label>}
     <Button type="submit">{t('Record my consent','Consigner mon consentement')}</Button>
    </form>}
    {view.permissions.canApprove&&<form onSubmit={e=>submit(e,'approve')} className="space-y-2">
     <label className="block">{t('Decision','Décision')}<select name="decision" required className={input} defaultValue=""><option value="">{t('Choose','Choisir')}</option><option value="approved">{t('Approve','Approuver')}</option><option value="rejected">{t('Reject','Refuser')}</option></select></label>
     <label className="block">{t('Rationale','Motif')}<textarea name="rationale" maxLength={2000} className={input}/></label>
     <Button type="submit">{t('Record my decision','Consigner ma décision')}</Button>
    </form>}
    {view.permissions.canIssue&&<form onSubmit={e=>submit(e,'issue')} className="space-y-2">
     <label className="block">{t('My saved signature','Ma signature enregistrée')}<select name="signatureId" required className={input} defaultValue=""><option value="">{t('Choose an active signature','Choisir une signature active')}</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.displayName}{p.displayTitle?' · '+p.displayTitle:''}</option>)}</select></label>
     {profiles.length===0&&<p>{t('No active signature could be verified. Save your signature through the existing packet-signing workflow before issuance.','Aucune signature active n’a pu être vérifiée. Enregistrez votre signature dans le parcours existant de signature des dossiers avant l’émission.')}</p>}
     <label className="block"><input name="agree" type="checkbox" required/> {t('I approve release of this exact packet to the named external recipient.','J’approuve la transmission de ce dossier exact au destinataire externe désigné.')}</label>
     <Button type="submit" disabled={profiles.length===0}>{t('Sign and authorize release','Signer et autoriser la transmission')}</Button>
    </form>}
    {(['withdraw','revoke'] as const).map(action=>(action==='withdraw'?view.permissions.canWithdraw:view.permissions.canRevoke)&&<form key={action} onSubmit={e=>submit(e,action)} className="space-y-2">
     <label className="block">{action==='withdraw'?t('Reason for withdrawing consent','Motif du retrait du consentement'):t('Reason for revoking release authority','Motif de révocation de l’autorisation de transmission')}<textarea name="reason" required maxLength={2000} className={input}/></label>
     <Button type="submit">{action==='withdraw'?t('Withdraw my consent','Retirer mon consentement'):t('Revoke release authority','Révoquer l’autorisation de transmission')}</Button>
    </form>)}
    {view.permissions.canDownload&&<Button onClick={()=>void perform({kind:'download',intent:{...scope,command:{operationId:crypto.randomUUID(),bindingSha256:view.bindingSha256},attempted:false}})}>{t('Retrieve verified packet','Récupérer le dossier vérifié')}</Button>}
    {download&&view.permissions.canDownload&&<p role="status"><a href={download.url} download={'union-eyes-packet-'+view.binding.packetId+'.zip'} className="underline">{t('Save the verified archive','Enregistrer l’archive vérifiée')}</a></p>}
    {download&&view.permissions.canAcknowledge&&<form onSubmit={e=>submit(e,'acknowledge')} className="space-y-2">
     <label className="block"><input type="checkbox" name="agree" required/> {t('I acknowledge receipt of the exact archive I just retrieved.','J’accuse réception de l’archive exacte que je viens de récupérer.')}</label>
     <Button type="submit">{t('Acknowledge exact receipt','Accuser réception du dossier exact')}</Button>
    </form>}
   </fieldset>
   <h4>{t('Recorded events','Événements consignés')}</h4><ul>{view.events.map(e=><li key={e.id}>{({member_consented:t('Member consent','Consentement du membre'),member_withdrew:t('Consent withdrawn','Consentement retiré'),grant_issued:t('Release authority issued','Autorisation de transmission émise'),grant_revoked:t('Release authority revoked','Autorisation de transmission révoquée'),approval_cast:t('Approval decision','Décision d’approbation'),archive_released:t('Archive release recorded','Transmission de l’archive consignée'),recipient_acknowledged:t('Recipient acknowledgement','Accusé de réception du destinataire')})[e.kind]} · <time dateTime={e.recordedAt}>{e.recordedAt}</time></li>)}</ul>
  </>}
 </section>
}
