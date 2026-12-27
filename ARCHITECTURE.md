# Dellivery AI Rescue Architecture

## System overview

Dellivery AI Rescue has five main runtime areas:

1. Next.js operations dashboard and customer chat UI.
2. Server Route Handlers for TMS and evaluation APIs.
3. Gemini intent-analysis client.
4. Supabase PostgreSQL persistence.
5. Dellivery TMS sandbox integration.

```mermaid
flowchart LR
    Browser[Operations dashboard / customer chat] --> App[Next.js Route Handlers]

    App --> TMS[Dellivery TMS sandbox]
    App --> Gemini[Google Gemini API]
    App --> Supabase[(Supabase PostgreSQL)]

    subgraph Dashboard
        NDR[/api/ndr]
        DConv[/api/dashboard/conversations]
    end

    subgraph Evaluation
        Start[/api/eval/conversations]
        Messages[/api/eval/conversations/:id/messages]
    end

    subgraph Persistence
        Conversations[conversations]
        Sessions[conversation_sessions]
        ChatMessages[conversation_messages]
        Processed[processed_messages]
        Actions[completed_actions]
    end

    NDR --> TMS
    DConv --> TMS
    DConv --> Supabase
    Start --> TMS
    Start --> Supabase
    Messages --> Gemini
    Messages --> TMS
    Messages --> Supabase

    Supabase --> Conversations
    Supabase --> Sessions
    Supabase --> ChatMessages
    Supabase --> Processed
    Supabase --> Actions
```

## Component responsibilities

### Operations dashboard

- Displays NDR records and shipment details.
- Uses `/api/ndr` for server-side pagination.
- Filters records loaded on the current page.
- Opens `/chat/[conversationId]` for an existing or newly created conversation.

### Dashboard conversation route

- `GET /api/dashboard/conversations?awb=` checks whether an AWB has a Supabase conversation.
- `POST /api/dashboard/conversations` starts or retrieves a conversation.
- Uses the server-side `TMS_API_KEY`; no customer key is sent from browser components.

### Evaluation conversation routes

- `POST /api/eval/conversations` accepts `awb` and `tms_api_key`.
- It performs an NDR lookup, creates the conversation and persists the initial message.
- `GET /api/eval/conversations/[id]/messages` returns persisted conversation state and messages.
- `POST /api/eval/conversations/[id]/messages` accepts `{ "text": "..." }`, processes the message and persists the reply.

### Gemini client

- `src/lib/gemini.ts` creates a server-only `GoogleGenAI` client.
- Text prompts and JSON-schema prompts are supported.
- API errors are sanitized and timeouts are handled.

### Conversation agent and workflows

- `src/lib/agent.ts` provides language, intent and structured-information extraction.
- `src/lib/workflows.ts` validates delivery dates and slots and provides workflow-specific follow-up rules.
- The route handler remains the central orchestrator; no separate agent hierarchy is used.

### Supabase persistence

- `src/lib/supabase.ts` creates a server-only Supabase client with the service-role secret.
- `src/lib/conversation-store.ts` encrypts/decrypts TMS session keys and persists conversation state.

## Conversation lifecycle

```mermaid
sequenceDiagram
    participant User
    participant Dashboard
    participant EvalAPI as Conversation API
    participant TMS
    participant Gemini
    participant Supabase

    User->>Dashboard: Select AWB
    Dashboard->>Supabase: Check existing conversation

    alt Existing conversation
        Dashboard->>User: View Conversation
    else No conversation
        Dashboard->>EvalAPI: POST awb + server/customer key
        EvalAPI->>TMS: Find open NDR by AWB
        TMS-->>EvalAPI: NDR record
        EvalAPI->>Supabase: Insert conversation
        EvalAPI->>Supabase: Encrypt and store TMS session
        EvalAPI->>Supabase: Store initial message
        EvalAPI-->>Dashboard: Conversation ID
    end

    User->>EvalAPI: POST customer text
    EvalAPI->>Supabase: Load conversation and session
    EvalAPI->>Gemini: Structured intent analysis
    Gemini-->>EvalAPI: Language, intent, date, slot and missing fields
    EvalAPI->>EvalAPI: Validate state and backend action

    alt TMS write required
        EvalAPI->>TMS: Idempotent POST write
        TMS-->>EvalAPI: Confirmed or error response
        EvalAPI->>Supabase: Store completed action only on confirmation
    end

    EvalAPI->>Supabase: Store customer/agent messages and state
    EvalAPI-->>User: Agent reply and optional resolution confirmation
```

## Reattempt state lifecycle

A `CUSTOMER_NOT_REACHABLE` conversation is initialized as `AWAITING_DATE`.

1. The customer supplies a natural or formatted date.
2. The backend resolves it to an IST `YYYY-MM-DD` date.
3. Dates outside today through three days ahead are rejected.
4. Sunday dates are rejected.
5. The collected date is stored in `structuredOutcome.requestedDate`.
6. The conversation enters `AWAITING_SLOT`.
7. The customer supplies morning, afternoon or evening.
8. The slot is stored in `structuredOutcome.requestedSlot`.
9. The conversation enters `AWAITING_CONFIRMATION`.
10. A TMS reattempt POST occurs only after customer confirmation.
11. Resolution is marked successful only after TMS confirmation.

The server does not execute the reattempt merely because a date and slot were mentioned.

## Database persistence

The migration defines:

- `conversations`: AWB, NDR ID/reason, language, state, structured outcome, takeover and reminder metadata.
- `conversation_sessions`: encrypted TMS key, key version and timestamps.
- `conversation_messages`: role, text and timestamp for customer, agent or system messages.
- `processed_messages`: conversation/message-hash primary key for duplicate detection.
- `completed_actions`: conversation/action primary key, status, idempotency key and result.

Relationships:

- One conversation has one optional TMS session.
- One conversation has many messages.
- One conversation has many processed-message hashes.
- One conversation has many completed-action claims.

Cascade delete removes related session, message and action rows when a conversation is deleted.

The migration enables RLS and defines PostgreSQL RPC claims for processed messages and completed actions.

## TMS integration

The TMS client provides:

- 30-request-per-minute shared throttling.
- Exponential backoff for network errors and eligible HTTP responses.
- Retry-After support.
- Permanent HTTP 4xx handling without retry.
- 10-second request timeout.
- Server-side API key handling.

Documented write operations are:

- `POST /v1/shipments/{awb}/reattempt`
- `POST /v1/shipments/{awb}/address`
- `POST /v1/shipments/{awb}/payment-mode`
- `POST /v1/shipments/{awb}/rto`
- `POST /v1/shipments/{awb}/opt-out`
- `GET /v1/pincodes/{pincode}`

Write operations use TMS `Idempotency-Key` headers. Database completed-action claims provide a second duplicate-action guard. A failed write removes or releases the local database claim so retry may be attempted, while completed actions remain recorded.

## Gemini integration

Gemini receives only the server-side prompt and masked customer text. It supports English, Hindi, Hinglish and Tamil through structured JSON extraction.

Structured fields include:

- language
- intent
- requested date
- requested slot
- corrected address
- PIN code
- missing information
- proposed action

Backend code treats Gemini output as an input for workflow logic, not as an authority to perform writes. The central route validates date, slot, state, confirmation, PIN serviceability and duplicate-action state before TMS calls.

## Security and PII handling

- Supabase service-role and TMS/Gemini credentials remain server-side.
- Supabase TMS sessions use AES-256-GCM with a 12-byte random IV and authentication tag.
- API response bodies do not intentionally include the Supabase or TMS keys.
- Dashboard and chat do not contain credential values.
- Customer phone numbers are masked in the dashboard.
- Email, phone and six-digit PIN patterns are masked before Gemini prompts where matched.
- Conversation logs should still be treated as potentially sensitive operational data.
- RLS is enabled by the migration; database grants must remain intentionally configured for `service_role`.

## Dashboard separation

Shipment status and conversation status are separate concepts:

- NDR shipment status comes from TMS.
- Conversation state comes from Supabase.
- Updating or resolving a conversation does not remove the AWB from the NDR source.
- The dashboard requests open and closed NDR data for overall discoverability.

## Technical trade-offs

- Supabase provides persistent, restart-safe conversation state and encrypted session keys.
- Database RPC claims reduce cross-request duplicate messages and writes.
- Process-local locking remains an additional same-instance guard, while database claims provide cross-request persistence.
- The dashboard currently searches and filters only records loaded on the current page.
- Reminder metadata is persisted, but no reminder worker or delivery channel is implemented.
- No actual WhatsApp or SMS gateway is integrated.

## Known limitations

- No production authentication/evaluator login implementation.
- Reminder metadata is not automatically sent.
- Dashboard search/filter scope is the current page.
- Supabase and Gemini availability depends on deployment environment variables and service quotas.
- Server-side TMS key availability is required for TMS write operations.
- A valid Sunday or out-of-window date must be rejected rather than written.
