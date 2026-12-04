'use client'
import { useCallback, useEffect, useState } from 'react'
import { z } from 'zod'
import { useOrganizationId } from '@/lib/hooks/use-organization'
import {useCanonicalActorScope} from '@/lib/hooks/use-canonical-actor-scope'
import { AdjudicationReferralConsole } from './adjudication-referral-console'
import { HandoffArchiveDownload } from './handoff-archive-download'
import { PacketLifecycleConsole } from './packet-lifecycle-console'
import { ExternalRecipientLinkConsole } from './external-recipient-console'
import { ExternalPacketPreparationConsole } from './external-packet-preparation-console'
import { failureText, envelopeData, readApiError } from '@/lib/client/api-envelope'
import {
  procedureRequest,
  jsonBody,
  text,
  optional,
  human,
  ProcedureRequestError,
} from '@/lib/procedural-rules/client/model'
import {
  GroupView,
  RepresentationView,
  PacketList,
  ParticipantAnswer,
  RecordAnswer,
  PacketAnswer,
  representationUrl,
  participantFromForm,
  withdrawalFromForm,
  recordFromForm,
  type GroupDisplay,
  type RepresentationDisplay,
  type PacketDisplay,
} from '@/lib/representation-workflows/client/model'
import type { RecordKind } from '@/lib/representation-workflows/definition-schema'
import {
  Action,
  Area,
  Field,
  Form,
  Select,
  useProcedureOperation,
  useProcedureWords,
} from './controls'
type Props = { grievanceId: string; organizationId: string }
type Snapshot = {
  group: GroupDisplay
  representation: RepresentationDisplay
  packets: PacketDisplay
}
const labels: Record<RecordKind, [string, string]> = {
  employer_initiated_filing: ['Employer-initiated filing', 'Dépôt par l’employeur'],
  policy_filing: ['Policy filing', 'Grief de principe'],
  filing_approval: ['Approve a policy filing', 'Approuver un grief de principe'],
  final_level_handoff: ['Signed final-level handoff', 'Transmission signée au dernier palier'],
  handoff_receipt: ['Acknowledge a handoff receipt', 'Accuser réception d’une transmission'],
  abandonment: ['Record an abandonment finding', 'Consigner une conclusion d’abandon'],
  abandonment_review: ['Review abandonment and disposition', 'Réviser l’abandon et la suite du dossier'],
  adjudicability_finding: ['Determine adjudicability', 'Déterminer l’admissibilité à l’arbitrage'],
  adjudication_approval: ['Record required affiliated-parent approval', 'Consigner l’approbation requise de l’organisme parent'],
  adjudication_representation: ['Accept required adjudication representation', 'Accepter la représentation requise à l’arbitrage'],
  beyond_control_exception: [
    'Record a beyond-control exception',
    'Consigner une exception indépendante de la volonté',
  ],
}
export function RepresentationConsole(props: Props) {
  const t = useProcedureWords(),
    org = useOrganizationId(), scope = useCanonicalActorScope(props.organizationId)
  if (org !== props.organizationId)
    return (
      <p role="alert">
        {t(
          'The organization changed. Reload the case before continuing.',
          'L’organisation a changé. Rechargez le dossier avant de continuer.',
        )}
      </p>
    )
  if (!scope.actorId) return null
  if (!z.string().uuid().safeParse(props.grievanceId).success)
    return (
      <p role="alert">
        {t(
          'The formal grievance reference is invalid.',
          'La référence du grief formel est invalide.',
        )}
      </p>
    )
  return <Workspace key={`${scope.key}:${props.grievanceId}`} {...props} />
}
function Workspace({ grievanceId, organizationId }: Props) {
  const t = useProcedureWords(),
    op = useProcedureOperation()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null),
    [error, setError] = useState<string | null>(null),
    [selectedKind, setKind] = useState<RecordKind>('employer_initiated_filing')
  const urls = {
    group: representationUrl(grievanceId, 'group-participants'),
    representation: representationUrl(grievanceId, 'representation-records'),
    packets: representationUrl(grievanceId, 'handoff-packets'),
  }
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [group, representation, packets] = await Promise.all([
        procedureRequest(representationUrl(grievanceId, 'group-participants'), GroupView, signal),
        procedureRequest(
          representationUrl(grievanceId, 'representation-records'),
          RepresentationView,
          signal,
        ),
        procedureRequest(representationUrl(grievanceId, 'handoff-packets'), PacketList, signal),
      ])
      return { group, representation, packets }
    },
    [grievanceId],
  )
  useEffect(() => {
    const c = new AbortController()
    void load(c.signal)
      .then((value) => {
        if (!c.signal.aborted) setSnapshot(value)
      })
      .catch((problem) => {
        if (!c.signal.aborted)
          setError(
            failureText(
              problem,
              t(
                'Representation records could not be loaded.',
                'Les dossiers de représentation n’ont pas pu être chargés.',
              ),
            ),
          )
      })
    return () => c.abort()
  }, [load, t])
  const refresh = () =>
    void op.reconcile(async (signal) => {
      setSnapshot(await load(signal))
      setError(null)
    })
  function change<S extends z.ZodType>(
    url: string,
    schema: S,
    body: unknown | (() => unknown),
    check: (next: Snapshot, answer: z.output<S>) => boolean,
  ) {
    void op.run(async (signal, accepted) => {
      const answer = await procedureRequest(
        url,
        schema,
        signal,
        jsonBody('POST', typeof body === 'function' ? body() : body),
      )
      accepted()
      const next = await load(signal)
      if (!check(next, answer))
        throw new ProcedureRequestError(
          'The new record was not found in independent readback.',
          true,
        )
      setSnapshot(next)
    })
  }
  const permissions = snapshot?.representation.permissions
  const kind: RecordKind =
    (selectedKind === 'final_level_handoff' && !permissions?.canSignHandoff) ||
    (selectedKind === 'filing_approval' && !permissions?.approvableRecordIds.length) ||
    (selectedKind === 'handoff_receipt' && !permissions?.receivableRecordIds.length)
      ? 'employer_initiated_filing'
      : selectedKind
  const disabled = op.busy || op.requiresReload
  return (
    <section
      className="space-y-5 rounded border p-4"
      aria-label={t('Formal representation and handoff', 'Représentation formelle et transmission')}
    >
      <h2 className="text-lg font-semibold">
        {t('Representation and handoff', 'Représentation et transmission')}
      </h2>
      <p>
        {t(
          'These records belong to the formal grievance. Staff record actual documentary consent and human decisions; recording a finding does not close the case.',
          'Ces données appartiennent au grief formel. Le personnel consigne le consentement documentaire réel et les décisions humaines; une conclusion consignée ne ferme pas le dossier.',
        )}
      </p>
      {snapshot && snapshot.representation.permissions.canManage && <AdjudicationReferralConsole grievanceId={grievanceId} />}
      {snapshot && <ExternalRecipientLinkConsole organizationId={organizationId} grievanceId={grievanceId} />}
      {snapshot && <ExternalPacketPreparationConsole organizationId={organizationId} grievanceId={grievanceId} />}
      <Action onClick={refresh} disabled={op.busy}>
        {t('Reload representation records', 'Recharger les dossiers de représentation')}
      </Action>
      {op.feedback}
      {error && <p role="alert">{error}</p>}
      {!snapshot && !error && (
        <p role="status">
          {t('Loading representation records…', 'Chargement des dossiers de représentation…')}
        </p>
      )}
      {snapshot && (
        <>
          <p role="status">
            {snapshot.representation.currentFilingReadiness.readyToFile
              ? t(
                  'Current representation requirements for filing are satisfied. Other workflow checks still apply.',
                  'Les exigences actuelles de représentation pour le dépôt sont satisfaites. Les autres vérifications du processus s’appliquent toujours.',
                )
              : t(
                  'Current representation requirements for filing need attention.',
                  'Les exigences actuelles de représentation pour le dépôt nécessitent une intervention.',
                )}
          </p>
          {!snapshot.representation.currentFilingReadiness.readyToFile && (
            <ul>
              {snapshot.representation.currentFilingReadiness.reasons.map((reason) => (
                <li key={reason}>{reasonLabel(reason, t)}</li>
              ))}
            </ul>
          )}
          {snapshot.group.isGroupGrievance && (
            <section
              className="space-y-4"
              aria-label={t(
                'Group participants and documented consent',
                'Participants du groupe et consentement documenté',
              )}
            >
              <h3 className="font-semibold">{t('Group participants', 'Participants du groupe')}</h3>
              <p>
                {t('Active consents', 'Consentements actifs')}: {snapshot.group.activeParticipants}{' '}
                · {t('Withdrawn consents retained', 'Consentements retirés conservés')}:{' '}
                {snapshot.group.withdrawnParticipants}
              </p>
              {snapshot.group.participants.map((row) => (
                <article key={row.id} className="space-y-2 rounded border p-3">
                  <p>
                    {t('Member account', 'Compte du membre')}: {row.member_user_id}
                  </p>
                  <p>
                    {t('Employer portion', 'Partie de l’administration de l’employeur')}:{' '}
                    {row.employer_portion_ref}
                  </p>
                  <p>
                    {t('Consent evidence', 'Preuve du consentement')}: {row.consent_evidence_ref} ·{' '}
                    {row.consented_at}
                  </p>
                  <p>
                    {t('Form', 'Forme')}: {consentLabel(row.consent_form, t)}
                  </p>
                  <p>
                    {row.withdrawn_at
                      ? t(
                          'Withdrawn; original consent retained.',
                          'Retiré; consentement d’origine conservé.',
                        )
                      : t('Active documented consent', 'Consentement documenté actif')}
                  </p>
                  {row.withdrawn_at && <p>{row.withdrawal_reason}</p>}
                  {!row.withdrawn_at && snapshot.group.permissions.canManage && (
                    <details>
                      <summary>
                        {t(
                          'Record this participant’s withdrawal',
                          'Consigner le retrait de ce participant',
                        )}
                      </summary>
                      <Form
                        busy={disabled}
                        onSubmit={(form) =>
                          change(
                            `${urls.group}/${row.id}/withdraw`,
                            ParticipantAnswer,
                            () => withdrawalFromForm(form),
                            (next, answer) =>
                              answer.participantId === row.id &&
                              next.group.participants.some(
                                (item) => item.id === row.id && item.withdrawn_at !== null,
                              ),
                          )
                        }
                      >
                        <Area
                          name="reason"
                          required
                          label={t('Actual reason for withdrawal', 'Motif réel du retrait')}
                        />
                        <Field
                          name="evidenceRef"
                          label={t(
                            'Withdrawal evidence reference (optional)',
                            'Référence de la preuve du retrait (facultatif)',
                          )}
                        />
                        <Action type="submit">
                          {t('Record withdrawal', 'Consigner le retrait')}
                        </Action>
                      </Form>
                    </details>
                  )}
                </article>
              ))}
              {snapshot.group.permissions.canManage && (
                <details>
                  <summary>
                    {t(
                      'Record a participant’s documented consent',
                      'Consigner le consentement documenté d’un participant',
                    )}
                  </summary>
                  <Form
                    busy={disabled}
                    onSubmit={(form) =>
                      change(
                        urls.group,
                        ParticipantAnswer,
                        () => participantFromForm(form),
                        (next, answer) =>
                          next.group.participants.some((item) => item.id === answer.participantId),
                      )
                    }
                  >
                    <p>
                      {t(
                        'Record evidence of the participant’s own consent. This form does not sign or consent on their behalf.',
                        'Consignez la preuve du consentement du participant. Ce formulaire ne signe ni ne consent en son nom.',
                      )}
                    </p>
                    <MemberAccount
                      label={t('Consenting member', 'Membre consentant')}
                      name="memberUserId"
                      organizationId={organizationId}
                    />
                    <Field
                      required
                      name="employerPortionRef"
                      label={t(
                        'Common employer portion reference',
                        'Référence de la partie commune de l’administration de l’employeur',
                      )}
                    />
                    <Select
                      required
                      name="consentForm"
                      label={t('Actual consent form', 'Forme réelle du consentement')}
                    >
                      <option value="written_signature">
                        {consentLabel('written_signature', t)}
                      </option>
                      <option value="electronic_signature">
                        {consentLabel('electronic_signature', t)}
                      </option>
                      <option value="alternate_compliant_form">
                        {consentLabel('alternate_compliant_form', t)}
                      </option>
                    </Select>
                    <Field
                      required
                      name="consentEvidenceRef"
                      label={t(
                        'Consent evidence reference',
                        'Référence de la preuve du consentement',
                      )}
                    />
                    <Field
                      required
                      type="datetime-local"
                      name="consentedAt"
                      label={t(
                        'Recorded consent date and time',
                        'Date et heure consignées du consentement',
                      )}
                    />
                    <Field
                      required
                      name="consentedAtOffset"
                      placeholder="-05:00"
                      label={t(
                        'Recorded UTC offset (for example −05:00)',
                        'Décalage UTC consigné (par exemple −05:00)',
                      )}
                    />
                    <Action type="submit">
                      {t('Record documented consent', 'Consigner le consentement documenté')}
                    </Action>
                  </Form>
                </details>
              )}
            </section>
          )}
          <section
            className="space-y-4"
            aria-label={t(
              'Representation findings and approvals',
              'Conclusions et approbations de représentation',
            )}
          >
            <h3 className="font-semibold">
              {t('Filing records and human decisions', 'Dossiers de dépôt et décisions humaines')}
            </h3>
            <p>
              {t(
                'Approval counts below describe recorded history. Current filing readiness is rechecked against live office holders and the adopted rule.',
                'Les nombres d’approbations ci-dessous décrivent l’historique consigné. L’état actuel du dépôt est revérifié auprès des titulaires actuels et de la règle adoptée.',
              )}
            </p>
            {snapshot.representation.approvals.map((row) => (
              <p key={row.recordId}>
                {t('Historical policy approvals', 'Approbations historiques du grief de principe')}:{' '}
                {row.approvals}/{row.required} ·{' '}
                {t('Distinct recorded offices', 'Fonctions distinctes consignées')}:{' '}
                {row.distinctOffices} · {row.recordId}
              </p>
            ))}
            {!snapshot.representation.records.length && (
              <p>
                {t(
                  'No representation record is recorded.',
                  'Aucune donnée de représentation n’est consignée.',
                )}
              </p>
            )}
            {snapshot.representation.records.map((row) => (
              <details key={row.id}>
                <summary>
                  {t(...labels[row.record_kind])} · {row.recorded_at}
                </summary>
                <dl className="space-y-2">
                  <dt>{t('Record reference', 'Référence du dossier')}</dt>
                  <dd>{row.id}</dd>
                  <dt>{t('Recorded by', 'Consigné par')}</dt>
                  <dd>
                    {row.recorded_by}
                    {row.actor_office && ` (${human(row.actor_office)})`}
                  </dd>
                  {row.parent_record_id && (
                    <>
                      <dt>{t('Parent record', 'Dossier parent')}</dt>
                      <dd>{row.parent_record_id}</dd>
                    </>
                  )}
                  {Object.entries(row.payload).map(([key, value]) => (
                    <div key={key}>
                      <dt>{payloadLabel(key, t)}</dt>
                      <dd>{displayValue(value, t)}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            ))}
            {snapshot.representation.permissions.canManage && (
              <details>
                <summary>
                  {t(
                    'Record a filing, decision or receipt',
                    'Consigner un dépôt, une décision ou un reçu',
                  )}
                </summary>
                <Select
                  required
                  name="recordKind"
                  value={kind}
                  onChange={(value) => setKind(value as RecordKind)}
                  label={t('Record type', 'Type de dossier')}
                >
                  {(Object.keys(labels) as RecordKind[])
                    .filter(
                      (k) =>
                        k !== 'final_level_handoff' ||
                        snapshot.representation.permissions.canSignHandoff,
                    )
                    .filter(
                      (k) =>
                        k !== 'filing_approval' ||
                        snapshot.representation.permissions.approvableRecordIds.length > 0,
                    )
                    .filter(
                      (k) =>
                        k !== 'handoff_receipt' ||
                        snapshot.representation.permissions.receivableRecordIds.length > 0,
                    )
                    .map((k) => (
                      <option key={k} value={k}>
                        {t(...labels[k])}
                      </option>
                    ))}
                </Select>
                <Form
                  key={kind}
                  busy={disabled}
                  onSubmit={(form) => {
                    change(
                      urls.representation,
                      RecordAnswer,
                      () => recordFromForm(kind, form),
                      (next, answer) =>
                        next.representation.records.some(
                          (row) =>
                            row.id === answer.recordId &&
                            row.record_kind === kind &&
                            row.parent_record_id ===
                              (kind === 'filing_approval' || kind === 'handoff_receipt'
                                ? text(form, 'parentRecordId')
                                : null),
                        ),
                    )
                  }}
                >
                  <RecordFields kind={kind} view={snapshot.representation} />
                  <Action type="submit">
                    {t('Record this decision', 'Consigner cette décision')}
                  </Action>
                </Form>
              </details>
            )}
          </section>
          <section
            className="space-y-4"
            aria-label={t(
              'Named-recipient packet manifests',
              'Manifestes des dossiers pour un destinataire nommé',
            )}
          >
            <h3 className="font-semibold">
              {t('Handoff packet manifests', 'Manifestes des dossiers de transmission')}
            </h3>
            <p>
              {t(
                'A packet records a recipient-specific case snapshot and admitted document-version references. The archive downloads the included files after current access and content checks. It does not send email or prove receipt. Withheld records stay excluded.',
                'Un dossier consigne un instantané propre au destinataire et des références aux versions admises des documents. L’archive télécharge les fichiers inclus après vérification de l’accès actuel et du contenu. Elle n’envoie pas de courriel et ne prouve pas la réception. Les données retenues restent exclues.',
              )}
            </p>
            {snapshot.packets.map((packet) => (
              <details key={packet.id}>
                <summary>
                  {packet.assembled_at} ·{' '}
                  {packet.manifest.contentPolicy?.mode === 'limited'
                    ? t('Limited recipient snapshot', 'Instantané limité pour le destinataire')
                    : packet.manifest.contentPolicy?.mode === 'internal'
                      ? t('Internal case snapshot', 'Instantané interne du dossier')
                      : t(
                          'Historical packet; policy not recorded',
                          'Dossier historique; politique non consignée',
                        )}
                </summary>
                <p>
                  {t('Recipient account', 'Compte du destinataire')}: {packet.recipient_user_id}
                </p>
                <p>
                  {t('Packet reference', 'Référence du dossier')}: {packet.id}
                </p>
                <p>
                  {t('Included document references', 'Références documentaires incluses')}:{' '}
                  {packet.included_documents} · {t('Withheld', 'Retenues')}:{' '}
                  {packet.withheld_documents}
                </p>
                <p>
                  {t('Recorded digest', 'Empreinte consignée')}: {packet.packet_sha256}
                </p>
                {packet.manifest.documents.withheld.map((doc) => (
                  <p key={doc.documentId}>
                    {doc.documentId} · {human(doc.class)} · {reasonLabel(doc.reason, t)}
                  </p>
                ))}
                {packet.manifest.version === 'ue-handoff-packet/2' && <HandoffArchiveDownload organizationId={organizationId}
                  grievanceId={grievanceId} packetId={packet.id} sourcePacketSha256={packet.packet_sha256} />}
                {packet.manifest.version === 'ue-handoff-packet/2' && packet.manifest.handoffRecordId
                  && packet.manifest.contentPolicy?.purpose === 'final_level_handoff' && <PacketLifecycleConsole
                    organizationId={organizationId} grievanceId={grievanceId} packetId={packet.id} packetSha256={packet.packet_sha256} />}
              </details>
            ))}
            {snapshot.representation.permissions.canAssemblePacket && (
              <details>
                <summary>
                  {t(
                    'Assemble a named-recipient manifest',
                    'Assembler un manifeste pour un destinataire nommé',
                  )}
                </summary>
                <Form
                  busy={disabled}
                  onSubmit={(form) => {
                    change(
                      urls.packets,
                      PacketAnswer,
                      () => {
                        const handoff = optional(form, 'handoffRecordId')
                        if (handoff) z.string().uuid().parse(handoff)
                        return {
                          recipientUserId: z
                            .string()
                            .trim()
                            .min(1)
                            .max(200)
                            .parse(text(form, 'recipientUserId')),
                          handoffRecordId: handoff,
                        }
                      },
                      (next, answer) =>
                        next.packets.some(
                          (row) =>
                            row.id === answer.packetId &&
                            row.packet_sha256 === answer.manifest.packetSha256 &&
                            row.recipient_user_id === text(form, 'recipientUserId') &&
                            row.manifest.handoffRecordId === optional(form, 'handoffRecordId'),
                        ),
                    )
                  }}
                >
                  <MemberAccount
                    name="recipientUserId"
                    label={t('Named recipient', 'Destinataire nommé')}
                    organizationId={organizationId}
                  />
                  <Select
                    name="handoffRecordId"
                    label={t(
                      'Signed final-level handoff (optional; requires internal recipient access)',
                      'Transmission signée au dernier palier (facultatif; accès interne du destinataire requis)',
                    )}
                  >
                    {snapshot.representation.records
                      .filter((row) => row.record_kind === 'final_level_handoff')
                      .map((row) => (
                        <option key={row.id} value={row.id}>
                          {row.recorded_at} · {row.id}
                        </option>
                      ))}
                  </Select>
                  <Action type="submit">
                    {t('Assemble and record manifest', 'Assembler et consigner le manifeste')}
                  </Action>
                </Form>
              </details>
            )}
          </section>
        </>
      )}
    </section>
  )
}
type Words = (en: string, fr: string) => string
function RecordFields({ kind, view }: { kind: RecordKind; view: RepresentationDisplay }) {
  const t = useProcedureWords()
  const summary = (
    <Area
      required
      name="summary"
      label={t('Actual filing or handoff summary', 'Résumé réel du dépôt ou de la transmission')}
    />
  )
  switch (kind) {
    case 'employer_initiated_filing':
      return (
        <>
          <Field
            required
            name="employerRef"
            label={t('Employer reference', 'Référence de l’employeur')}
          />
          <Field
            required
            name="employerCaseRef"
            label={t(
              'Employer’s original case identifier',
              'Identifiant d’origine du dossier de l’employeur',
            )}
          />
          <Field
            required
            type="date"
            name="receivedOnDay"
            label={t('Actual date received', 'Date réelle de réception')}
          />
          <Select required name="form" label={t('Actual received form', 'Forme réelle reçue')}>
            <option value="written">{t('Written', 'Écrite')}</option>
            <option value="electronic">{t('Electronic', 'Électronique')}</option>
            <option value="alternate_compliant_form">
              {t('Alternate compliant form', 'Autre forme conforme')}
            </option>
          </Select>
          <Field
            name="employerAcknowledgementRef"
            label={t(
              'Employer acknowledgement reference (optional)',
              'Référence de l’accusé de réception de l’employeur (facultatif)',
            )}
          />
          {summary}
        </>
      )
    case 'policy_filing':
      return (
        <>
          <p>
            {t(
              'The applicable adopted rule determines the final-level route and required offices. This form does not create approvals.',
              'La règle adoptée applicable détermine le dernier palier et les fonctions requises. Ce formulaire ne crée aucune approbation.',
            )}
          </p>
          {summary}
        </>
      )
    case 'filing_approval':
      return (
        <>
          <p>
            {t(
              'This records your own approval under your current eligible executive office. You cannot approve for another person.',
              'Ce formulaire consigne votre propre approbation selon votre fonction de direction admissible actuelle. Vous ne pouvez pas approuver au nom d’une autre personne.',
            )}
          </p>
          <Select
            required
            name="parentRecordId"
            label={t(
              'Policy filing you may approve now',
              'Grief de principe que vous pouvez approuver actuellement',
            )}
          >
            {view.records
              .filter((row) => view.permissions.approvableRecordIds.includes(row.id))
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.recorded_at} · {row.id}
                </option>
              ))}
          </Select>
          <Area
            name="note"
            label={t('Your approval note (optional)', 'Votre note d’approbation (facultatif)')}
          />
        </>
      )
    case 'final_level_handoff':
      return (
        <>
          <p>
            {t(
              'Record the actual signed handoff and its documentary references. A separate acknowledgement is required from someone other than the signatory.',
              'Consignez la transmission réellement signée et ses références documentaires. Un accusé de réception distinct doit provenir d’une autre personne que le signataire.',
            )}
          </p>
          <Field
            required
            type="date"
            name="signedOnDay"
            label={t('Actual signed date', 'Date réelle de signature')}
          />
          <Field
            required
            name="receivingComponentRef"
            label={t('Receiving component reference', 'Référence de l’instance destinataire')}
          />
          <Area
            required
            name="packetDocumentRefs"
            label={t(
              'Actual packet document references (one per line)',
              'Références documentaires réelles du dossier (une par ligne)',
            )}
          />
          {summary}
        </>
      )
    case 'handoff_receipt':
      return (
        <>
          <p>
            {t(
              'Record a receipt you can attest to; this does not infer email or file delivery.',
              'Consignez une réception que vous pouvez attester; ce formulaire ne présume aucune livraison de courriel ou de fichier.',
            )}
          </p>
          <Select
            required
            name="parentRecordId"
            label={t(
              'Handoff you may acknowledge now',
              'Transmission dont vous pouvez actuellement accuser réception',
            )}
          >
            {view.records
              .filter((row) => view.permissions.receivableRecordIds.includes(row.id))
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {row.recorded_at} · {row.id}
                </option>
              ))}
          </Select>
          <Field
            required
            type="date"
            name="receivedOnDay"
            label={t('Actual receipt date', 'Date réelle de réception')}
          />
          <Area
            name="note"
            label={t('Receipt note (optional)', 'Note de réception (facultatif)')}
          />
        </>
      )
    case 'abandonment_review':
    case 'adjudicability_finding':
    case 'adjudication_approval':
    case 'adjudication_representation':
      return <>
        <p>{t('The adopted procedure and your current accepted case-specific mandate determine whether this decision can be recorded. A title or ordinary case assignment is insufficient.', 'La procédure adoptée et votre mandat actuel accepté propre au dossier déterminent si cette décision peut être consignée. Un titre ou une affectation ordinaire ne suffit pas.')}</p>
        {kind === 'adjudication_approval' && <p>{t('This command records documentary affiliated-parent approval through the exact institution-approved delegated signatory mandate. Record the evidence as yourself; parent affiliation or an external handoff grant grants no approval power.', 'Cette commande consigne l’approbation documentée de l’organisme parent par le mandat précis du signataire délégué approuvé par l’institution. Consignez la preuve en votre nom; l’affiliation ou une autorisation externe de transmission n’accorde aucun pouvoir d’approbation.')}</p>}
        {kind !== 'adjudicability_finding' && <Select required name="parentRecordId" label={t('Exact finding under review', 'Conclusion précise à réviser')}>
          {view.records.filter(row => row.record_kind === (kind === 'abandonment_review' ? 'abandonment' : 'adjudicability_finding')).map(row => <option key={row.id} value={row.id}>{row.recorded_at} · {row.id}</option>)}
        </Select>}
        {kind === 'abandonment_review' && <>
          <Select required name="outcome" label={t('Explicit reviewed outcome', 'Résultat explicite de la révision')}>
            <option value="confirm_abandonment">{t('Confirm abandonment for a separate closure decision', 'Confirmer l’abandon pour une décision de fermeture distincte')}</option>
            <option value="resume_escalation">{t('Permit escalation after reviewing circumstances beyond control', 'Permettre la progression après examen des circonstances indépendantes de la volonté')}</option>
            <option value="reopen">{t('Permit reopening after reviewing circumstances beyond control', 'Permettre la réouverture après examen des circonstances indépendantes de la volonté')}</option>
          </Select>
          <Select name="beyondControlRecordId" label={t('Beyond-control finding reviewed', 'Conclusion sur les circonstances indépendantes de la volonté examinée')}>
            <option value="">{t('No related finding', 'Aucune conclusion liée')}</option>
            {view.records.filter(row => row.record_kind === 'beyond_control_exception').map(row => <option key={row.id} value={row.id}>{row.recorded_at} · {row.id}</option>)}
          </Select>
        </>}
        {kind === 'adjudicability_finding' && <Select required name="decision" label={t('Source-backed determination', 'Détermination fondée sur la source')}>
          <option value="not_adjudicable">{t('Not adjudicable; preserve final decision separately', 'Non admissible à l’arbitrage; conserver séparément la décision finale')}</option>
          <option value="eligible">{t('Eligible under the applicable adopted procedure', 'Admissible selon la procédure applicable adoptée')}</option>
        </Select>}
        <Field required name="mandateId" label={t('Accepted case-specific mandate reference', 'Référence du mandat accepté propre au dossier')} />
        <Field required name="evidenceRef" label={t('Source evidence reference', 'Référence de la preuve source')} />
        <Area required name="note" label={t('Reviewed decision and reasons', 'Décision révisée et motifs')} />
      </>
    case 'abandonment':
      return (
        <>
          <p>
            {t(
              'This is a human finding on the record. It does not close the grievance or infer abandonment from elapsed time.',
              'Il s’agit d’une conclusion humaine consignée. Elle ne ferme pas le grief et ne déduit pas un abandon du temps écoulé.',
            )}
          </p>
          <Select required name="basis" label={t('Documented basis', 'Fondement documenté')}>
            <option value="written_abandonment">{t('Written abandonment', 'Abandon écrit')}</option>
            <option value="missed_escalation_finding">
              {t('Human finding of missed escalation', 'Conclusion humaine d’une escalade manquée')}
            </option>
          </Select>
          <Field
            required
            name="evidenceRef"
            label={t('Finding evidence reference', 'Référence de la preuve de la conclusion')}
          />
          <Field
            name="missedDeadlineId"
            label={t(
              'Actual missed deadline reference (required for missed escalation)',
              'Référence du délai réellement manqué (requise pour une escalade manquée)',
            )}
          />
          <Area
            required
            name="note"
            label={t('Human finding and reasons', 'Conclusion humaine et motifs')}
          />
        </>
      )
    case 'beyond_control_exception':
      return (
        <>
          <Area
            required
            name="reason"
            label={t(
              'Actual circumstance beyond control',
              'Circonstance réelle indépendante de la volonté',
            )}
          />
          <Field
            required
            name="evidenceRef"
            label={t('Supporting evidence reference', 'Référence de la preuve à l’appui')}
          />
          <Field
            name="affectedDeadlineId"
            label={t(
              'Affected deadline reference (optional)',
              'Référence du délai touché (facultatif)',
            )}
          />
        </>
      )
  }
}
function MemberAccount({
  name,
  label,
  organizationId,
}: {
  name: string
  label: string
  organizationId: string
}) {
  const t = useProcedureWords(),
    [search, setSearch] = useState(''),
    [choices, setChoices] = useState<Array<{ userId: string; name: string | null }>>([]),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [total, setTotal] = useState<number | null>(null)
  const list = `representation-${name}`
  async function lookup() {
    if (busy) return
    setBusy(true)
    setError(null)
    setChoices([])
    setTotal(null)
    try {
      const response = await fetch(
        `/api/members?organizationId=${encodeURIComponent(organizationId)}&status=active&limit=50&search=${encodeURIComponent(search)}`,
        { credentials: 'same-origin', cache: 'no-store' },
      )
      if (!response.ok)
        throw new Error(
          await readApiError(
            response,
            t(
              'Directory access is unavailable. Enter an account reference from an authorized source.',
              'L’accès au répertoire est indisponible. Entrez une référence de compte provenant d’une source autorisée.',
            ),
          ),
        )
      const data = z
        .object({
          members: z.array(z.object({ userId: z.string().min(1), name: z.string().nullable() })),
          total: z.number().int().nonnegative(),
        })
        .parse(envelopeData(await response.json()))
      setChoices(data.members)
      setTotal(data.total)
    } catch (problem) {
      setError(
        failureText(
          problem,
          t('Directory lookup failed.', 'La recherche dans le répertoire a échoué.'),
        ),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <Field required name={name} label={label} list={list} />
      <datalist id={list}>
        {choices.map((row) => (
          <option key={row.userId} value={row.userId}>
            {row.name ?? row.userId}
          </option>
        ))}
      </datalist>
      <details>
        <summary>
          {t(
            'Find an account in your permitted directory',
            'Trouver un compte dans votre répertoire autorisé',
          )}
        </summary>
        <label className="block">
          {t('Name or email to search', 'Nom ou courriel à rechercher')}
          <input
            className="w-full rounded border px-3 py-2"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <Action onClick={() => void lookup()} disabled={busy}>
          {t('Search permitted directory', 'Rechercher dans le répertoire autorisé')}
        </Action>
        {error && <p role="alert">{error}</p>}
        {total !== null && (
          <p role="status">
            {t('Matching accounts loaded', 'Comptes correspondants chargés')}: {choices.length}/
            {total}.{' '}
            {total > choices.length &&
              t(
                'Refine your search to see more relevant matches.',
                'Précisez votre recherche pour voir des résultats plus pertinents.',
              )}
          </p>
        )}
        {choices.map((row) => (
          <p key={row.userId}>
            {row.name ?? t('Name not recorded', 'Nom non consigné')} · {row.userId}
          </p>
        ))}
      </details>
    </div>
  )
}
function consentLabel(value: string, t: Words) {
  return value === 'written_signature'
    ? t('Written signature', 'Signature écrite')
    : value === 'electronic_signature'
      ? t('Electronic signature', 'Signature électronique')
      : t('Alternate compliant form', 'Autre forme conforme')
}
function reasonLabel(key: string, t: Words) {
  const known: Record<string, [string, string]> = {
    group_not_ready_to_file: [
      'The group needs two active documented consents in the same employer portion.',
      'Le groupe nécessite deux consentements documentés actifs dans la même partie de l’administration de l’employeur.',
    ],
    policy_approval_rule_required: [
      'An applicable adopted rule must name the required policy approval offices.',
      'Une règle adoptée applicable doit nommer les fonctions requises pour approuver le grief de principe.',
    ],
    current_policy_filing_required: [
      'Record a policy filing under the current applicable adopted rule.',
      'Consignez un grief de principe selon la règle adoptée actuellement applicable.',
    ],
    policy_approval_missing: [
      'A required office still needs approval from a distinct current holder.',
      'Une fonction requise nécessite encore l’approbation d’un titulaire actuel distinct.',
    ],
    source_not_admitted: [
      'The selected current document version lacks verified intake admission.',
      'La version actuelle sélectionnée du document ne dispose pas d’une admission vérifiée.',
    ],
    recipient_lacks_class_authority: [
      'The recipient lacks authority for this information class.',
      'Le destinataire ne dispose pas de l’autorité requise pour cette catégorie d’information.',
    ],
    privileged_requires_kernel_authority: [
      'Privileged information requires explicit authority.',
      'Les informations privilégiées nécessitent une autorité explicite.',
    ],
    class_never_released: [
      'This information class cannot be released by this workflow.',
      'Cette catégorie d’information ne peut pas être communiquée par ce processus.',
    ],
  }
  return known[key]
    ? t(...known[key])
    : t('A recorded requirement needs review: ', 'Une exigence consignée doit être examinée : ') +
        human(key)
}
function payloadLabel(key: string, t: Words) {
  const known: Record<string, [string, string]> = {
    employerRef: ['Employer reference', 'Référence de l’employeur'],
    employerCaseRef: ['Employer case identifier', 'Identifiant du dossier de l’employeur'],
    receivedOnDay: ['Recorded receipt date', 'Date de réception consignée'],
    form: ['Received form', 'Forme reçue'],
    employerAcknowledgementRef: ['Employer acknowledgement', 'Accusé de réception de l’employeur'],
    summary: ['Summary', 'Résumé'],
    routeToFinalLevel: ['Routes to final level', 'Acheminé au dernier palier'],
    requiredApprovals: ['Required approvals', 'Approbations requises'],
    requiredOffices: ['Required offices', 'Fonctions requises'],
    ruleSetId: ['Adopted rule reference', 'Référence de la règle adoptée'],
    ruleSetVersion: ['Adopted rule version', 'Version de la règle adoptée'],
    decision: ['Decision', 'Décision'],
    note: ['Note', 'Note'],
    signedOnDay: ['Actual signed date', 'Date réelle de signature'],
    receivingComponentRef: ['Receiving component', 'Instance destinataire'],
    packetDocumentRefs: ['Packet document references', 'Références documentaires du dossier'],
    basis: ['Documented basis', 'Fondement documenté'],
    evidenceRef: ['Evidence reference', 'Référence de la preuve'],
    missedDeadlineId: ['Missed deadline reference', 'Référence du délai manqué'],
    affectedDeadlineId: ['Affected deadline reference', 'Référence du délai touché'],
    reason: ['Reason', 'Motif'],
  }
  return known[key]
    ? t(...known[key])
    : t('Recorded source field: ', 'Champ de source consigné : ') + human(key)
}
function displayValue(value: unknown, t: Words): string {
  if (value === null) return t('Not recorded', 'Non consigné')
  if (typeof value === 'boolean') return value ? t('Yes', 'Oui') : t('No', 'Non')
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value) && value.every((item) => typeof item === 'string'))
    return value.join(', ')
  return t(
    'Detailed source record; consult the authorized record.',
    'Source détaillée; consultez le dossier autorisé.',
  )
}
