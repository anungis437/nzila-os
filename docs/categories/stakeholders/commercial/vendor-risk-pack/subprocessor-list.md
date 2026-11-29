# Subprocessor List

> **Status (2026-11-29): incomplete, pending confirmation.** This list has not been generated from the deployed configuration. The codebase contains integrations with further third-party services (including Azure OpenAI, Azure Speech, Twilio, SendGrid, Upstash, HubSpot, Microsoft Graph, AWS S3/Textract, Google Vision/Calendar, Firebase and DocuSign). Which of these are enabled in the deployed service, and the region used for AI processing, are pending confirmation. Do not rely on this list for a procurement decision until it is regenerated from deployed configuration.

See also the [security one-pager](security-one-pager.md) and the sub-processor table in the [DPA template](../../../platform-and-operations/procurement/dpa.md).

| Subprocessor | Purpose | Data classification |
|---|---|---|
| Microsoft Azure | Hosting, compute, storage, managed services | Production platform data (contracted controls) |
| Sentry | Error telemetry | Minimized diagnostics payloads only |
| Resend | Transactional email | Notification metadata |
| Stripe | Billing | Billing/business data only |

Notes:

- Member grievance payloads are not intentionally sent to non-core subprocessors.
- Any new subprocessor requires claims-ledger and procurement pack update before external disclosure.
