import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { NdrRecord } from "./tms";
import {
  getSupabaseServerClient,
  SupabaseConfigurationError,
} from "./supabase";

export type ConversationState =
  | "STARTED"
  | "AWAITING_DATE"
  | "AWAITING_SLOT"
  | "AWAITING_ADDRESS"
  | "AWAITING_CONFIRMATION"
  | "AWAITING_PAYMENT_METHOD"
  | "COMPLETED"
  | "OPTED_OUT"
  | "HUMAN_TAKEOVER";

export interface ConversationMessage {
  role: "customer" | "agent" | "system";
  text: string;
  timestamp: string;
}

export interface Conversation {
  conversationId: string;
  awb: string;
  ndrId: string;
  ndrReason: string;
  language: string;
  messages: ConversationMessage[];
  state: ConversationState;
  structuredOutcome: {
    outcome: string | null;
    requestedDate: string | null;
    requestedSlot: string | null;
    pincode: string | null;
    correctedAddress: string | null;
  };
  humanTakeover: boolean;
  reminderSent: boolean;
  reminderCount: number;
  reminderDueAt: string | null;
  reminderLastSentAt: string | null;
  duplicateWriteKeys: string[];
  processedMessageHashes: string[];
  createdAt: string;
  updatedAt: string;
}

export class ConversationStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversationStorageError";
  }
}

function databaseError(error: unknown): ConversationStorageError {
  const message = error && typeof error === "object" && "message" in error
    ? String((error as { message?: unknown }).message)
    : "Unknown Supabase database error";
  return new ConversationStorageError(`Conversation persistence failed: ${message}`);
}

function encryptionKey(): Buffer {
  const configured = process.env.TMS_SESSION_ENCRYPTION_KEY?.trim();
  if (!configured) {
    throw new ConversationStorageError("TMS_SESSION_ENCRYPTION_KEY is not configured");
  }

  try {
    const decoded = Buffer.from(configured, "base64");
    if (decoded.length === 32) return decoded;
  } catch {
    // Fall through to SHA-256 derivation.
  }

  return createHash("sha256").update(configured).digest();
}

function encryptTmsKey(apiKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

function decryptTmsKey(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new ConversationStorageError("Encrypted TMS session data is invalid");
  }

  try {
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const encrypted = Buffer.from(parts[2], "base64");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    throw new ConversationStorageError("Unable to decrypt the TMS session");
  }
}

export async function createConversation(record: NdrRecord, language = "Unknown"): Promise<Conversation> {
  const supabase = getSupabaseServerClient();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  const conversation: Conversation = {
    conversationId: id,
    awb: record.awb,
    ndrId: record.ndr_id,
    ndrReason: record.reason_code,
    language,
    messages: [],
    state: "STARTED",
    structuredOutcome: {
      outcome: null,
      requestedDate: null,
      requestedSlot: null,
      pincode: null,
      correctedAddress: null,
    },
    humanTakeover: false,
    reminderSent: false,
    reminderCount: 0,
    reminderDueAt: null,
    reminderLastSentAt: null,
    duplicateWriteKeys: [],
    processedMessageHashes: [],
    createdAt: now,
    updatedAt: now,
  };

  const { error } = await supabase.from("conversations").insert({
    id,
    awb: conversation.awb,
    ndr_id: conversation.ndrId,
    ndr_reason: conversation.ndrReason,
    language: conversation.language,
    state: conversation.state,
    structured_outcome: conversation.structuredOutcome,
    human_takeover: false,
    reminder_sent: false,
    reminder_count: 0,
    created_at: now,
    updated_at: now,
  });

  if (error) throw databaseError(error);
  return conversation;
}

export async function setConversationTmsApiKey(conversationId: string, apiKey: string): Promise<void> {
  const supabase = getSupabaseServerClient();
  const now = new Date().toISOString();
  const encrypted = encryptTmsKey(apiKey);

  const { error } = await supabase.from("conversation_sessions").upsert({
    conversation_id: conversationId,
    encrypted_tms_api_key: encrypted,
    encryption_key_version: 1,
    updated_at: now,
  });

  if (error) throw databaseError(error);
}

export async function getConversationTmsApiKey(conversationId: string): Promise<string | null> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("conversation_sessions")
    .select("encrypted_tms_api_key")
    .eq("conversation_id", conversationId)
    .maybeSingle();

  if (error) throw databaseError(error);
  if (!data?.encrypted_tms_api_key) return null;

  try {
    return decryptTmsKey(data.encrypted_tms_api_key);
  } catch (error) {
    if (error instanceof ConversationStorageError) throw error;
    throw databaseError(error);
  }
}

export async function getConversation(id: string): Promise<Conversation | null> {
  const supabase = getSupabaseServerClient();
  const [conversationResult, messagesResult, processedResult, actionsResult] = await Promise.all([
    supabase.from("conversations").select("*").eq("id", id).maybeSingle(),
    supabase.from("conversation_messages").select("role,text,timestamp").eq("conversation_id", id).order("timestamp", { ascending: true }),
    supabase.from("processed_messages").select("message_hash").eq("conversation_id", id),
    supabase.from("completed_actions").select("action_key,status").eq("conversation_id", id),
  ]);

  if (conversationResult.error) throw databaseError(conversationResult.error);
  if (messagesResult.error) throw databaseError(messagesResult.error);
  if (processedResult.error) throw databaseError(processedResult.error);
  if (actionsResult.error) throw databaseError(actionsResult.error);
  if (!conversationResult.data) return null;

  const row = conversationResult.data;
  const structured = (row.structured_outcome ?? {}) as Partial<Conversation["structuredOutcome"]>;
  const completedKeys = (actionsResult.data ?? [])
    .filter((action) => action.status === "completed")
    .map((action) => action.action_key);

  return {
    conversationId: row.id,
    awb: row.awb,
    ndrId: row.ndr_id,
    ndrReason: row.ndr_reason,
    language: row.language,
    messages: (messagesResult.data ?? []).map((message) => ({
      role: message.role as ConversationMessage["role"],
      text: message.text,
      timestamp: message.timestamp,
    })),
    state: row.state as ConversationState,
    structuredOutcome: {
      outcome: structured.outcome ?? null,
      requestedDate: structured.requestedDate ?? null,
      requestedSlot: structured.requestedSlot ?? null,
      pincode: structured.pincode ?? null,
      correctedAddress: structured.correctedAddress ?? null,
    },
    humanTakeover: row.human_takeover,
    reminderSent: row.reminder_sent,
    reminderCount: row.reminder_count ?? 0,
    reminderDueAt: row.reminder_due_at,
    reminderLastSentAt: row.reminder_last_sent_at,
    duplicateWriteKeys: completedKeys,
    processedMessageHashes: (processedResult.data ?? []).map((item) => item.message_hash),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function updateConversation(conversation: Conversation): Promise<Conversation> {
  const supabase = getSupabaseServerClient();
  const now = new Date().toISOString();
  conversation.updatedAt = now;

  const { error: conversationError } = await supabase.from("conversations").update({
    language: conversation.language,
    state: conversation.state,
    structured_outcome: conversation.structuredOutcome,
    human_takeover: conversation.humanTakeover,
    reminder_sent: conversation.reminderSent,
    reminder_count: conversation.reminderCount,
    reminder_due_at: conversation.reminderDueAt,
    reminder_last_sent_at: conversation.reminderLastSentAt,
    updated_at: now,
  }).eq("id", conversation.conversationId);

  if (conversationError) throw databaseError(conversationError);

  const messages = conversation.messages.map((message) => ({
    conversation_id: conversation.conversationId,
    role: message.role,
    text: message.text,
    timestamp: message.timestamp,
  }));

  if (messages.length) {
    const { error: messagesError } = await supabase
      .from("conversation_messages")
      .upsert(messages, { onConflict: "conversation_id,role,timestamp,text", ignoreDuplicates: true });
    if (messagesError) throw databaseError(messagesError);
  }

  if (conversation.processedMessageHashes.length) {
    const rows = conversation.processedMessageHashes.map((message_hash) => ({
      conversation_id: conversation.conversationId,
      message_hash,
    }));
    const { error: processedError } = await supabase
      .from("processed_messages")
      .upsert(rows, { onConflict: "conversation_id,message_hash", ignoreDuplicates: true });
    if (processedError) throw databaseError(processedError);
  }

  return conversation;
}

export function addMessage(conversation: Conversation, role: ConversationMessage["role"], text: string): void {
  conversation.messages.push({ role, text, timestamp: new Date().toISOString() });
}

export function messageHash(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex");
}

export function hasProcessedMessage(conversation: Conversation, hash: string): boolean {
  return conversation.processedMessageHashes.includes(hash);
}

export function markProcessedMessage(conversation: Conversation, hash: string): void {
  if (!conversation.processedMessageHashes.includes(hash)) {
    conversation.processedMessageHashes.push(hash);
  }
}

export async function claimProcessedMessage(conversationId: string, hash: string): Promise<boolean> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase.rpc("claim_processed_message", {
    p_conversation_id: conversationId,
    p_message_hash: hash,
  });
  if (error) throw databaseError(error);
  return data === true;
}

export async function claimCompletedAction(
  conversationId: string,
  actionKey: string,
  idempotencyKey: string
): Promise<boolean> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase.rpc("claim_completed_action", {
    p_conversation_id: conversationId,
    p_action_key: actionKey,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw databaseError(error);
  return data === true;
}

export async function completeCompletedAction(
  conversationId: string,
  actionKey: string,
  result: Record<string, unknown> = {}
): Promise<void> {
  const supabase = getSupabaseServerClient();
  const { error } = await supabase.rpc("complete_completed_action", {
    p_conversation_id: conversationId,
    p_action_key: actionKey,
    p_result: result,
  });
  if (error) throw databaseError(error);
}

export async function failCompletedAction(conversationId: string, actionKey: string): Promise<void> {
  const supabase = getSupabaseServerClient();
  const { error } = await supabase.rpc("fail_completed_action", {
    p_conversation_id: conversationId,
    p_action_key: actionKey,
  });
  if (error) throw databaseError(error);
}

export async function releaseProcessedMessage(conversationId: string, hash: string): Promise<void> {
  const supabase = getSupabaseServerClient();
  const { error } = await supabase.rpc("release_processed_message", {
    p_conversation_id: conversationId,
    p_message_hash: hash,
  });
  if (error) throw databaseError(error);
}

const conversationLocks = new Map<string, Promise<void>>();

export async function withConversationLock<T>(conversationId: string, operation: () => Promise<T>): Promise<T> {
  const previous = conversationLocks.get(conversationId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  conversationLocks.set(conversationId, tail);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (conversationLocks.get(conversationId) === tail) conversationLocks.delete(conversationId);
  }
}

export async function findConversationByAwb(awb: string): Promise<Conversation | null> {
  const supabase = getSupabaseServerClient();
  const { data, error } = await supabase
    .from("conversations")
    .select("id")
    .eq("awb", awb)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw databaseError(error);
  if (!data?.id) return null;
  return getConversation(data.id);
}

void SupabaseConfigurationError;
