/** The original immutable source, separate from later approval/receipt records and the request actor. */
import type { verifyHandoffArchiveSource } from './handoff-archive-contract'
import { sha256Of } from './packet-digest'
export function packetSourceFingerprint(value: { manifest: ReturnType<typeof verifyHandoffArchiveSource>['manifest']; content: unknown }) {
  return sha256Of({ content: value.content, contentPolicy: value.manifest.contentPolicy,
    recipientPermissions: value.manifest.recipientPermissions, documentClassPolicy: value.manifest.documentClassPolicy,
    documents: value.manifest.documents, sections: value.manifest.sections })
}
