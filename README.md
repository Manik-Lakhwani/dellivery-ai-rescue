# Dellivery AI Rescue

## Project overview

Dellivery AI Rescue is an AI-assisted logistics operations application for managing NDR (Non-Delivery Report) shipments. It combines a TMS-backed operations dashboard with Gemini-powered customer conversation workflows for reattempt scheduling, address correction, RTO, prepaid conversion, opt-out, and human handoff.

The problem addressed is the operational cost of manually contacting customers, collecting delivery preferences, validating addresses and maintaining shipment resolutions. The system keeps TMS records separate from conversation status and records write confirmations before reporting a resolution.

## Live deployment

- Live URL: `[(https://dellivery-ai-rescue-blue.vercel.app/)]`

## Technology

- Next.js 16
- React 19
- TypeScript
- Tailwind CSS
- Google Gemini through `@google/genai`
- Supabase PostgreSQL persistence
- Dellivery TMS sandbox API

## Local setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`.

Before starting, configure real values for the variables in `.env.local`. Never commit `.env.local` or service credentials.

## Environment variables

Copy `.env.example` to `.env.local` and supply values through your local environment or deployment provider:

- `TMS_BASE_URL`: TMS API base URL.
- `TMS_API_KEY`: server-side TMS API key.
- `EVAL_ENABLED`: optional evaluation feature flag.
- `GEMINI_API_KEY`: server-side Gemini API key.
- `GEMINI_MODEL`: configured Gemini model ID.
- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only Supabase service-role secret.
- `TMS_SESSION_ENCRYPTION_KEY`: 32-byte Base64 key or passphrase used to derive AES-256-GCM encryption material.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: optional publishable Supabase key. It is not required by the current server-only conversation implementation.

No credential value should be sent to browser code.

## Dashboard and chat

The operations dashboard is available at `/`. It lists NDR shipments, supports AWB search and client-side filters for the loaded page, and opens shipment details.

The shipment detail panel can:

- Start an AI conversation through the server dashboard route.
- View an existing conversation for the AWB.
- Display conversation state and resolution status.

The existing chat interface is available at:

```text
/chat/[conversationId]
```

## Evaluation API contracts

### Start conversation

```text
POST /api/eval/conversations
```

Request:

```json
{
  "awb": "SHIPMENT_AWB",
  "tms_api_key": "CUSTOMER_SUPPLIED_KEY"
}
```

The implementation looks up the NDR by AWB and stores an encrypted copy of the supplied TMS key in Supabase. A successful response includes `201`, `success`, `conversation_id`, `conversationId`, `awb`, `ndr_id`, `state`, `initial_messages`, and `messages`.

### Retrieve or send conversation messages

```text
GET /api/eval/conversations/[id]/messages
POST /api/eval/conversations/[id]/messages
```

POST request:

```json
{
  "text": "Please deliver tomorrow"
}
```

Successful POST responses include `success`, `conversation_id`, `conversationId`, `state`, `agent_reply`, `agentReply`, `replies`, `structured_outcome`, `structuredOutcome`, `resolution_confirmation`, `resolutionConfirmation`, and `human_takeover`.

The route validates TMS writes before reporting resolution confirmation and does not expose supplied credentials.

## Documented TMS write operations

The implementation uses only operations documented by the TMS sandbox:

- `POST /v1/shipments/{awb}/reattempt`
- `POST /v1/shipments/{awb}/address`
- `POST /v1/shipments/{awb}/payment-mode`
- `POST /v1/shipments/{awb}/rto`
- `POST /v1/shipments/{awb}/opt-out`
- `GET /v1/pincodes/{pincode}`

Write requests include `Authorization: Bearer <key>` and write-specific `Idempotency-Key` headers.

## Evaluator instructions

No authentication account or evaluator login is implemented in the current application. The dashboard and chat routes are accessible without login.

For assignment evaluation:

1. Open the dashboard URL.
2. Open an NDR shipment by AWB.
3. Use **Start AI Conversation** to create a conversation.
4. If one already exists, use **View Conversation**.
5. Use the chat page to test customer messages.

Evaluators need valid TMS and Gemini credentials for live TMS/Gemini operations, and valid Supabase credentials for persistence. The evaluator should not be given service-role or TMS keys. The dashboard currently uses server-side configured credentials for its internal start route.

## Feature status

### Implemented

- TMS NDR pagination and health endpoint
- Gemini text and structured JSON generation
- Gemini health endpoint
- Supabase conversation persistence
- AES-256-GCM encryption for stored TMS session keys
- Evaluation conversation start, GET and POST routes
- Customer chat interface
- Duplicate message and completed-action database claims
- Human takeover and abuse handling
- STOP opt-out
- RTO, prepaid, address and reattempt workflow branches
- Shipment dashboard and shipment detail panel
- Start/View conversation integration
- State-aware reattempt date, slot and confirmation handling
- Open and closed NDR merge for dashboard pagination

### Verified

- TMS health endpoint
- TMS AWB lookup
- Supabase server connectivity and direct table access
- Conversation creation in Supabase
- Initial message persistence
- AES-GCM-format TMS session storage without plaintext in API responses
- Server restart conversation retrieval
- Conversation continuation after restart
- Duplicate exact-message handling
- Concurrent duplicate-message handling
- Reattempt, address, RTO, prepaid and opt-out TMS sandbox writes on appropriate fresh shipments
- Natural date handling for `parsu` and `28/12/2026`
- Final reattempt confirmation before TMS write
- Dashboard AWB lookup and duplicate-start prevention
- Production build

### Partially implemented

- No scheduled reminder worker or one-reminder enforcement is currently implemented.
- Dashboard search and filters operate on the currently loaded 50-record page, not across every server page.
- The dashboard merges open and closed NDR records, but server-side search/filter support is not implemented.
- The Gemini model is environment-configurable and requires the assigned account to support the configured model ID.

### Not implemented

- Actual WhatsApp or SMS delivery channel
- Production evaluator authentication
- Refund or discount promises
- Claims of successful TMS writes before upstream confirmation
- Database-backed scheduled reminder worker
- Real production payment processing

## Test log

| Area | Actual result |
|---|---|
| TMS health | `GET /api/health/tms` returned HTTP 200 and a live TMS count sample. |
| Gemini | `GET /api/health/gemini` returned successful HTTP 200 with the configured model during verified configuration tests. |
| Supabase connectivity | Direct table access returned HTTP 200 after URL, key and grants were corrected. |
| Conversation creation | `/api/eval/conversations` returned HTTP 201 and a conversation ID. |
| Supabase conversation record | The created conversation row was directly verified. |
| Supabase messages | Initial and follow-up messages were directly verified. |
| TMS key storage | Session storage contained a three-part AES-GCM-formatted value and not a plaintext key. |
| Restart continuation | Conversation retrieval and message POST continued after server restart. |
| Duplicate message | An exact repeated message returned “Duplicate message ignored.” |
| Concurrent duplicates | Six concurrent duplicate requests produced one processed message and five duplicate replies. |
| Reattempt | Fresh shipment reattempt was confirmed after final customer confirmation. |
| Address | A fresh address-issue shipment was updated after PIN validation. |
| RTO | A fresh customer-refusal shipment returned TMS-confirmed RTO. |
| Prepaid | A fresh COD-not-ready shipment returned TMS-confirmed prepaid conversion. |
| Opt-out | STOP returned TMS-confirmed opt-out. |
| Human takeover | Abusive messages and human takeover stopped normal automated replies. |
| Dashboard visibility | Conversation lookup returned `exists: true`; repeated dashboard start returned `created: false`. |
| Pagination | `status=all&page=2&per_page=50` returned 50 records and a next page. |
| Build | `npm run build` passed. |

## Known limitations

- Dashboard search/filter scope is the currently loaded page.
- The dashboard currently merges open and closed TMS NDR data, but closed/open status is not presented as a separate business conversation status.
- Reminder metadata exists in the database model, but no reminder worker or one-reminder delivery channel exists.
- Customer-supplied TMS key decryption requires the configured encryption key and server process.
- Supabase persistence requires valid server credentials and the migration/grants to be applied.
- The `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is not required by the current server-only implementation.
- No WhatsApp, SMS or email provider integration is claimed.

## AI usage log

- Gemini is used for server-side intent, language and structured response analysis.
- Structured JSON is preferred for future agent workflows.
- Coding assistants were used to inspect source, implement the Next.js and Supabase integration, and assist with testing and documentation.
- Coding assistants did not replace verification: TMS, Gemini, Supabase and HTTP behavior are recorded only after live or build checks.

## Build

```bash
npm run build
```

A successful build is required before deployment.
