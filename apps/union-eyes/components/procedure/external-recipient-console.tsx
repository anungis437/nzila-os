'use client'
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react'
import {useLocale} from 'next-intl'
import {useAuth} from '@nzila/platform-auth/entra/client'
import {useOrganizationId} from '@/lib/hooks/use-organization'
import {Button} from '@/components/ui/button'
import {ExternalRecipientLinkCommandSchema} from '@/lib/representation-workflows/external-recipient-link-contract'
import {RecipientClientError,readRecipientContext,listRecipientLinks,readRecipientLink,listRecipientCodes,readRecipientCode,submitRecipientCode,submitRecipientLink,
 type PendingRecipientCode,type PendingRecipientLink,type RecipientCodeView,type RecipientLinkView} from '@/lib/representation-workflows/external-recipient-client'
const input='block w-full rounded border p-2'
function useWords(){const fr=useLocale().startsWith('fr');return useCallback((en:string,frText:string)=>fr?frText:en,[fr])}
export function RecipientSharingCodeConsole(props:{organizationId:string;actorUserId:string}){
 const {userId}=useAuth(),org=useOrganizationId(),t=useWords()
 if(org!==props.organizationId)return <p role="alert">{t('The organization changed. Reload before continuing.','L’organisation a changé. Rechargez avant de continuer.')}</p>
 return <CodeWorkspace key={props.organizationId+':'+props.actorUserId+':'+userId} {...props}/>
}
function CodeWorkspace({organizationId,actorUserId}:{organizationId:string;actorUserId:string}){
 const t=useWords(),[pending,setPending]=useState<PendingRecipientCode|null>(null),[view,setView]=useState<RecipientCodeView|null>(null),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState<''|'unknown'|'copy'|'load'>('')
 const [history,setHistory]=useState<{codeId:string;createdAt:string;expiresAt:string}[]>([]),[more,setMore]=useState(false)
 const controller=useRef<AbortController|null>(null),inFlight=useRef(false)
 const applyCodes=useCallback((next:Awaited<ReturnType<typeof listRecipientCodes>>)=>{setHistory(next.codes);setMore(next.hasMore);setReady(true)},[])
 const loadCodes=useCallback((signal?:AbortSignal)=>listRecipientCodes({organizationId,actorUserId},signal).then(next=>{if(!signal?.aborted)applyCodes(next)}),[organizationId,actorUserId,applyCodes])
 useEffect(()=>{const task=new AbortController();controller.current=task
  void listRecipientCodes({organizationId,actorUserId},task.signal).then(next=>{if(!task.signal.aborted)applyCodes(next)}).catch(()=>{if(!task.signal.aborted)setError('load')})
  return()=>{task.abort();controller.current?.abort()}
 },[organizationId,actorUserId,applyCodes])
 async function send(intent:PendingRecipientCode){
  if(inFlight.current)return;inFlight.current=true;const task=new AbortController();controller.current=task;setBusy(true);setPending(intent);setView(null);setError('')
  try{const result=await submitRecipientCode(intent,task.signal);if(task.signal.aborted)return;setPending(result.verified?null:result.pending)
   if(result.verified){setView(result.view);try{await loadCodes(task.signal)}catch{if(!task.signal.aborted)setError('load')}}else setError('unknown')
  }catch{if(!task.signal.aborted)setError('unknown')}
  finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 }
 async function reloadCodes(){
  if(inFlight.current||pending)return;inFlight.current=true;const task=new AbortController();controller.current=task;setBusy(true);setError('')
  try{await loadCodes(task.signal)}catch{if(!task.signal.aborted)setError('load')}finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 }
 const recover=useCallback(async(codeId:string,copy=false)=>{
  if(inFlight.current||pending)return;inFlight.current=true;const task=new AbortController();controller.current=task;setBusy(true);setError('');let verified=false
  try{const next=await readRecipientCode({organizationId,actorUserId,operationId:codeId},task.signal);if(task.signal.aborted)return;setView(next);verified=true
   if(copy&&next.token){if(!navigator.clipboard?.writeText)throw Error('clipboard unavailable');await navigator.clipboard.writeText(next.token)}
  }catch{if(!task.signal.aborted){if(verified)setError('copy');else{setView(null);setPending({organizationId,actorUserId,operationId:codeId,kind:'create',attempted:true,accepted:true});setError('unknown')}}}
  finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 },[organizationId,actorUserId,pending])
 useEffect(()=>{if(view?.phase!=='available')return;const id=setTimeout(()=>{void recover(view.codeId)},Math.max(0,Date.parse(view.expiresAt)-Date.now()));return()=>clearTimeout(id)},[view?.codeId,view?.expiresAt,view?.phase,recover])
 return <section aria-label={t('Own recipient sharing code','Mon code de destinataire')} className="space-y-3 rounded border p-4">
  <h1 className="font-semibold">{t('Share your recipient identity','Partager votre identité de destinataire')}</h1>
  <p>{t('Create a code in your current organization and share it with the authorized case handler. It expires after 15 minutes and can be used once. It grants no case, document, representation or release access. Nothing is sent automatically.',
   'Créez un code dans votre organisation actuelle et transmettez-le au responsable autorisé du dossier. Il expire après 15 minutes et ne peut servir qu’une fois. Il n’accorde aucun accès au dossier, aux documents, à la représentation ou à la transmission. Aucun envoi n’est automatique.')}</p>
  <Button disabled={!ready||busy||!!pending} onClick={()=>void send({organizationId,actorUserId,operationId:crypto.randomUUID(),kind:'create',attempted:false,accepted:false})}>{t('Create sharing code','Créer un code de partage')}</Button>
  {error&&<p role="alert">{error==='load'?t('Own sharing intents could not be verified. Reload, and check your current portal account and verified email.','Vos demandes de partage n’ont pas pu être vérifiées. Rechargez et vérifiez votre compte actuel et votre courriel confirmé.'):error==='copy'?t('Copy failed. Select the code and copy it manually.','La copie a échoué. Sélectionnez le code et copiez-le manuellement.'):t('The result is unconfirmed. Keep this intent and verify or retry it before creating another code.','Le résultat n’est pas confirmé. Conservez cette demande et vérifiez-la ou réessayez-la avant de créer un autre code.')}</p>}
  {pending&&<Button disabled={busy} onClick={()=>void send(pending)}>{t('Verify or retry the same code intent','Vérifier ou réessayer la même demande de code')}</Button>}
  {error==='load'&&!pending&&<Button disabled={busy} onClick={()=>void reloadCodes()}>{t('Retry own intent list','Réessayer la liste de mes demandes')}</Button>}
  {view&&<div role="status" className="space-y-2">
   <p>{t('Last verified code state','Dernier état vérifié du code')}: {({available:t('Available','Disponible'),expired:t('Expired','Expiré'),revoked:t('Revoked','Révoqué'),consumed:t('Used once','Utilisé une fois')})[view.phase]}</p>
   <p>{t('Expires at (UTC)','Expiration (UTC)')}: <time dateTime={view.expiresAt}>{view.expiresAt}</time></p>
   {view.token&&<><label className="block">{t('Sharing code — keep private','Code de partage — confidentiel')}<textarea className={input} readOnly value={view.token} spellCheck={false}/></label>
    <Button disabled={busy} onClick={()=>void recover(view.codeId,true)}>{t('Copy code','Copier le code')}</Button>
    <Button disabled={busy} onClick={()=>void send({organizationId,actorUserId,operationId:view.codeId,kind:'revoke',attempted:false,accepted:false})}>{t('Revoke unused code','Révoquer le code inutilisé')}</Button></>}
  </div>}
  <h3>{t('Own recent code intents','Mes demandes de code récentes')}</h3>
  <ul>{history.map(item=><li key={item.codeId}><Button disabled={busy||!!pending} onClick={()=>void recover(item.codeId)}>{t('Read current code','Lire le code actuel')} · <time dateTime={item.createdAt}>{item.createdAt}</time></Button></li>)}</ul>
  {more&&<p>{t('Showing the latest 100 unexpired code intents.','Les 100 demandes de code non expirées les plus récentes sont affichées.')}</p>}
 </section>
}
export function ExternalRecipientLinkConsole(props:{organizationId:string;grievanceId:string}){
 const {userId}=useAuth(),org=useOrganizationId(),t=useWords()
 if(org!==props.organizationId)return <p role="alert">{t('Reload the current organization before naming a recipient.','Rechargez l’organisation actuelle avant de désigner un destinataire.')}</p>
 return <LinkWorkspace key={props.organizationId+':'+props.grievanceId+':'+userId} {...props}/>
}
function LinkWorkspace({organizationId,grievanceId}:{organizationId:string;grievanceId:string}){
 const t=useWords(),locale=useLocale(),[allowed,setAllowed]=useState(false),[hidden,setHidden]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<''|'load'|'input'|'unknown'>('')
 const [pending,setPending]=useState<PendingRecipientLink|null>(null),[receipt,setReceipt]=useState<RecipientLinkView|null>(null)
 const [history,setHistory]=useState<{receiptId:string;operationId:string;recordedAt:string}[]>([]),[more,setMore]=useState(false)
 const controller=useRef<AbortController|null>(null),inFlight=useRef(false),form=useRef<HTMLFormElement|null>(null)
 const admitted=useRef(false)
 const loadHistory=useCallback((signal?:AbortSignal)=>listRecipientLinks(organizationId,grievanceId,signal).then(value=>{if(!signal?.aborted){setHistory(value.intents);setMore(value.hasMore)}}),[organizationId,grievanceId])
 const acceptContext=useCallback(async(signal:AbortSignal)=>{
  if(signal.aborted)return;admitted.current=true
  await loadHistory(signal);if(!signal.aborted)setAllowed(true)
 },[loadHistory])
 const initialize=(signal:AbortSignal)=>readRecipientContext(organizationId,grievanceId,signal).then(()=>acceptContext(signal))
 useEffect(()=>{const task=new AbortController();controller.current=task
  void readRecipientContext(organizationId,grievanceId,task.signal).then(()=>acceptContext(task.signal)).catch(e=>{
   if(task.signal.aborted)return;if(!admitted.current&&e instanceof RecipientClientError&&[403,404].includes(e.status))setHidden(true);else setError('load')
  });return()=>{task.abort();controller.current?.abort()}
 },[organizationId,grievanceId,acceptContext])
 async function reload(){
  if(inFlight.current||pending)return;inFlight.current=true;const task=new AbortController();controller.current=task;setBusy(true);setError('');setAllowed(false)
  try{await initialize(task.signal)}catch{if(!task.signal.aborted)setError('load')}finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 }
 async function send(intent:PendingRecipientLink){
  if(inFlight.current)return;inFlight.current=true;controller.current?.abort();const task=new AbortController();controller.current=task;setBusy(true);setPending(intent);setReceipt(null);setError('')
  try{const result=await submitRecipientLink(intent,task.signal);if(task.signal.aborted)return;setPending(result.verified?null:result.pending)
   if(!result.verified){setError('unknown');return}setReceipt(result.view);form.current?.reset();try{await loadHistory(task.signal)}catch{if(!task.signal.aborted)setError('load')}
  }catch{if(!task.signal.aborted)setError('unknown')}
  finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 }
 function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();if(pending||busy)return
  try{const data=new FormData(event.currentTarget),value=(name:string)=>String(data.get(name)??'').trim()
   const command=ExternalRecipientLinkCommandSchema.parse({operationId:crypto.randomUUID(),token:value('token'),source:value('source'),
    effectiveAt:value('effectiveDate')+'T'+value('effectiveTime')+':00'+value('effectiveOffset'),expiresAt:value('expiresDate')+'T'+value('expiresTime')+':00'+value('expiresOffset')})
   void send({organizationId,caseId:grievanceId,command,attempted:false,accepted:false})
  }catch{setError('input')}
 }
 async function recover(operationId:string){
  if(inFlight.current||pending)return;inFlight.current=true;controller.current?.abort();const task=new AbortController();controller.current=task;setBusy(true);setError('')
  try{const value=await readRecipientLink(organizationId,grievanceId,operationId,task.signal);if(!task.signal.aborted)setReceipt(value)}
  catch{if(!task.signal.aborted)setError('load')}
  finally{inFlight.current=false;if(!task.signal.aborted)setBusy(false)}
 }
 if(hidden)return null
 return <section aria-label={t('Named external recipient','Destinataire externe désigné')} className="space-y-3 rounded border p-4">
  <h3 className="font-semibold">{t('Record a named external recipient','Consigner un destinataire externe désigné')}</h3>
  <p>{t('Use a one-time code supplied by the recipient in their own portal. This records a pending documentary recipient only. Member consent, current institutional approval and a separate exact packet release are still required; no access is granted here.',
   'Utilisez le code à usage unique fourni par le destinataire dans son propre portail. Cette action consigne seulement un destinataire documentaire en attente. Le consentement du membre, l’approbation institutionnelle actuelle et une transmission distincte du dossier exact restent nécessaires; aucun accès n’est accordé ici.')}</p>
  <p><a className="underline" href={'/'+encodeURIComponent(locale)+'/dashboard/settings/representation'}>{t('Open your own recipient sharing page','Ouvrir votre propre page de partage de destinataire')}</a></p>
  {error&&<p role="alert">{({load:t('Recipient records could not be verified. Reload this case to try again.','Les destinataires consignés n’ont pas pu être vérifiés. Rechargez ce dossier pour réessayer.'),input:t('Review the code, source reference, dates, times and explicit UTC offsets.','Vérifiez le code, la référence de source, les dates, les heures et les décalages UTC explicites.'),unknown:t('The result is unconfirmed. Verify or retry the same intent before recording another recipient.','Le résultat n’est pas confirmé. Vérifiez ou réessayez la même demande avant de consigner un autre destinataire.'),'':''})[error]}</p>}
  {error==='load'&&!pending&&<Button disabled={busy} onClick={()=>void reload()}>{t('Retry recipient records','Réessayer les destinataires consignés')}</Button>}
  {!allowed&&!error&&<p role="status">{t('Checking current case authority…','Vérification de l’autorité actuelle sur le dossier…')}</p>}
  {allowed&&<><form ref={form} onSubmit={submit} className="space-y-3"><fieldset disabled={busy||!!pending} className="space-y-3">
   <label className="block">{t('Recipient sharing code','Code de partage du destinataire')}<textarea name="token" required className={input} autoComplete="off" spellCheck={false}/></label>
   <label className="block">{t('Actual representation source reference','Référence réelle de la source de représentation')}<input name="source" required maxLength={2000} className={input}/></label>
   <p>{t('Record the dates and UTC offsets from the actual source. No legal date or consent is inferred.','Consignez les dates et les décalages UTC figurant à la source réelle. Aucune date juridique ni aucun consentement ne sont déduits.')}</p>
   {(['effective','expires'] as const).map(prefix=><fieldset key={prefix} className="space-y-2"><legend>{prefix==='effective'?t('Recorded effective instant','Instant d’effet consigné'):t('Recorded expiry instant','Instant d’expiration consigné')}</legend>
    <label className="block">{t('Date','Date')}<input name={prefix+'Date'} type="date" required className={input}/></label>
    <label className="block">{t('Time','Heure')}<input name={prefix+'Time'} type="time" required className={input}/></label>
    <label className="block">{t('Explicit UTC offset','Décalage UTC explicite')}<input name={prefix+'Offset'} placeholder="-05:00 / +00:00" pattern="[+-][0-9]{2}:[0-9]{2}" required className={input}/></label>
   </fieldset>)}
   <Button type="submit">{t('Record pending recipient','Consigner le destinataire en attente')}</Button>
  </fieldset></form>
  {pending&&<Button disabled={busy} onClick={()=>void send(pending)}>{t('Verify or retry the same recipient intent','Vérifier ou réessayer la même demande de destinataire')}</Button>}
  {receipt&&<div role="status"><p>{t('Recorded intent; no access granted by this action.','Demande consignée; aucun accès accordé par cette action.')}</p>
   <p>{t('Readback status','État relu')}: {({pending:t('Pending','En attente'),active:t('Active','Active'),revoked:t('Revoked','Révoquée'),expired:t('Expired','Expirée'),superseded:t('Superseded','Remplacée')})[receipt.status]}</p>
   <p>{receipt.source}</p><details><summary>{t('Receipt references','Références du reçu')}</summary><p>{t('Recipient account','Compte destinataire')}: {receipt.recipient.userId}</p>
   <p>{t('Recipient organization','Organisation destinataire')}: {receipt.recipient.organizationId}</p><p>{receipt.receiptId}</p></details>
   <p>{t('Effective (UTC)','Prise d’effet (UTC)')}: <time dateTime={receipt.effectiveAt}>{receipt.effectiveAt}</time></p>
   <p>{t('Expires (UTC)','Expiration (UTC)')}: <time dateTime={receipt.expiresAt}>{receipt.expiresAt}</time></p>
  </div>}
  <h4>{t('Own recorded recipient intents','Mes demandes de destinataire consignées')}</h4>
  <ul>{history.map(item=><li key={item.receiptId}><Button disabled={busy||!!pending} onClick={()=>void recover(item.operationId)}>{t('Read receipt','Lire le reçu')} · <time dateTime={item.recordedAt}>{item.recordedAt}</time></Button></li>)}</ul>
  {more&&<p>{t('Showing the latest 100 intents. Older receipts remain preserved in the audit record.','Les 100 demandes les plus récentes sont affichées. Les reçus plus anciens restent conservés dans le journal d’audit.')}</p>}
  </>}
 </section>
}
