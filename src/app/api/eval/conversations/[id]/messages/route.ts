import { NextResponse } from "next/server";
import { analyzeCustomerMessage, maskPii, type AgentResponse } from "@/lib/agent";
import {
  addMessage,
  claimCompletedAction,
  completeCompletedAction,
  failCompletedAction,
  claimProcessedMessage,
  releaseProcessedMessage,
  getConversation,
  getConversationTmsApiKey,
  hasProcessedMessage,
  markProcessedMessage,
  messageHash,
  updateConversation,
  withConversationLock,
} from "@/lib/conversation-store";
import {
  confirmRto,
  getPincodeServiceability,
  optOutShipment,
  reattemptShipment,
  updatePaymentMode,
  updateShipmentAddress,
  TmsHttpError,
} from "@/lib/tms";
import {
  duplicateWriteAction,
  isAbusive,
  markWriteAction,
  resolveDeliveryDateIST,
  slotToTmsSlot,
  extractRescheduleDateExpression,
  parseRescheduleSlot,
  isExplicitRescheduleConfirmation,
} from "@/lib/workflows";
import { ConversationStorageError } from "@/lib/conversation-store";
import { SupabaseConfigurationError } from "@/lib/supabase";

function replyLanguage(reply: string, language: string): string {
  void language;
  return reply;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const conversation = await getConversation(id);
  if (!conversation) {
    return NextResponse.json({ success: false, error: "Conversation not found" }, { status: 404 });
  }

  return NextResponse.json({
    success: true,
    conversation_id: conversation.conversationId,
    conversationId: conversation.conversationId,
    awb: conversation.awb,
    ndr_id: conversation.ndrId,
    state: conversation.state,
    language: conversation.language,
    messages: conversation.messages,
    structured_outcome: conversation.structuredOutcome,
    human_takeover: conversation.humanTakeover,
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return withConversationLock(id, () => processPost(request, id));
}

async function processPost(
  request: Request,
  id: string
) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const text = typeof (body as Record<string, unknown>).text === "string"
    ? ((body as Record<string, unknown>).text as string).trim()
    : "";

  const eventId = typeof (body as Record<string, unknown>).event_id === "string"
    ? ((body as Record<string, unknown>).event_id as string).trim()
    : undefined;

  if (!text) {
    return NextResponse.json({ success: false, error: "text is required" }, { status: 400 });
  }

  const conversation = await getConversation(id);
  if (!conversation) {
    return NextResponse.json({ success: false, error: "Conversation not found" }, { status: 404 });
  }

  const apiKey = await getConversationTmsApiKey(id);
  if (!apiKey) {
    return NextResponse.json({ success: false, error: "Conversation session is unavailable. Start it again." }, { status: 409 });
  }

  const hash = messageHash(text, eventId);
  const claimedMessage = await claimProcessedMessage(id, hash);
  if (!claimedMessage) {
    return NextResponse.json({
      success: true,
      conversation_id: conversation.conversationId,
      conversationId: conversation.conversationId,
      state: conversation.state,
      agent_reply: "Duplicate message ignored.",
      agentReply: "Duplicate message ignored.",
      replies: ["Duplicate message ignored."],
      structured_outcome: conversation.structuredOutcome,
      structuredOutcome: conversation.structuredOutcome,
      resolution_confirmation: null,
      resolutionConfirmation: null,
      human_takeover: conversation.humanTakeover,
    });
  }

  addMessage(conversation, "customer", text);

  let reply = "";
  let resolutionConfirmation: Record<string, unknown> | null = null;

  try {
    if (/\b(stupid|idiot|damn|bastard|harami|pagal)\b/i.test(text)) {
      conversation.humanTakeover = true;
      conversation.state = "HUMAN_TAKEOVER";
      reply = "I’m unable to continue this conversation. A human team member will take over.";
    } else if (/^\s*stop\s*[.!]?\s*$|\b(ruk|band|हटा|opt out|unsubscribe)\b/i.test(text)) {
      const key = `opt-out:${conversation.awb}`;
      const executed = await executeCompletedAction(
        id,
        key,
        `optout-${id}`,
        () => optOutShipment(apiKey, conversation.awb, `optout-${id}`)
      );
      if (!executed) {
        reply = "Your opt-out is already recorded.";
      } else {
        markWriteAction(conversation, key);
        conversation.state = "OPTED_OUT";
        conversation.structuredOutcome.outcome = "OPTED_OUT";
        reply = "TMS confirmed that the shipment has been opted out.";
        resolutionConfirmation = { outcome: "OPTED_OUT", tmsConfirmed: true };
      }
    } else if (conversation.humanTakeover) {
      reply = "A human team member has taken over this conversation.";
    } else if (
      conversation.state === "AWAITING_CONFIRMATION" &&
      conversation.structuredOutcome.requestedDate &&
      conversation.structuredOutcome.requestedSlot
    ) {
      if (/^(yes|y|confirm|ok|okay|haan|ha|yes please|हाँ|ठीक है)$/i.test(text.trim())) {
        const date = conversation.structuredOutcome.requestedDate;
        const slot = conversation.structuredOutcome.requestedSlot as "morning" | "afternoon" | "evening";
        const key = `reattempt:${conversation.awb}:${date}:${slot}`;
        const executed = await executeCompletedAction(id, key, `reattempt-${id}`, () => reattemptShipment(apiKey, conversation.awb, date, slot, "Customer confirmed reschedule via AI NDR Rescue", `reattempt-${id}`));

        if (!executed) reply = "This reattempt request is already recorded.";
        else {
          markWriteAction(conversation, key);
          conversation.state = "COMPLETED";
          conversation.structuredOutcome.outcome = "REATTEMPT_SCHEDULED";
          reply = `TMS confirmed reattempt scheduling for ${date} during ${slot}.`;
          resolutionConfirmation = { outcome: "REATTEMPT_SCHEDULED", date, slot, tmsConfirmed: true };
        }
      } else if (/^(no|n|cancel|change|not now|नहीं)$/i.test(text.trim())) {
        conversation.structuredOutcome.requestedSlot = null;
        conversation.state = "AWAITING_SLOT";
        reply = `Please confirm or choose a delivery slot for ${conversation.structuredOutcome.requestedDate}: morning, afternoon, or evening.`;
      } else {
        reply = `Please confirm: should I request delivery on ${conversation.structuredOutcome.requestedDate} during ${conversation.structuredOutcome.requestedSlot}? Reply yes or no.`;
      }
    } else if (conversation.state === "AWAITING_SLOT") {
      const slot = parseRescheduleSlot(text);
      const dateExpression = extractRescheduleDateExpression(text);

      if (dateExpression) {
        const resolved = resolveDeliveryDateIST(dateExpression);
        if (resolved.error || !resolved.date) {
          reply = resolved.error ?? "Please share a valid delivery date.";
        } else {
          conversation.structuredOutcome.requestedDate = resolved.date;
          reply = `Delivery date set to ${resolved.date}. Please choose a delivery slot: morning, afternoon, or evening.`;
        }
      } else if (!slot) {
        reply = "Please choose a delivery slot: morning, afternoon, or evening, or share a complete date such as 28/12/2026.";
      } else {
        conversation.structuredOutcome.requestedSlot = slot;
        conversation.state = "AWAITING_CONFIRMATION";
        reply = `Please confirm: delivery on ${conversation.structuredOutcome.requestedDate} during ${slot}? Reply yes or no.`;
      }
    } else if (conversation.state === "AWAITING_DATE") {
      const expression = extractRescheduleDateExpression(text);
      const slot = parseRescheduleSlot(text);
      if (!expression) reply = "Please share a complete delivery date, for example 28/12/2026, or say tomorrow or parso.";
      else {
        const resolved = resolveDeliveryDateIST(expression);
        if (resolved.error || !resolved.date) reply = resolved.error ?? "Please share a valid delivery date.";
        else {
          conversation.structuredOutcome.requestedDate = resolved.date;
          if (slot) {
            conversation.structuredOutcome.requestedSlot = slot;
            conversation.state = "AWAITING_CONFIRMATION";
            reply = `Please confirm: delivery on ${resolved.date} during ${slot}? Reply yes or no.`;
          } else {
            conversation.state = "AWAITING_SLOT";
            reply = `Delivery date set to ${resolved.date}. Please choose a delivery slot: morning, afternoon, or evening.`;
          }
        }
      }
    } else {
      const analysis: AgentResponse = await analyzeCustomerMessage(
        text,
        conversation.messages,
        { state: conversation.state, language: conversation.language, structuredOutcome: conversation.structuredOutcome }
      );
      if (analysis.language !== "Unknown") conversation.language = analysis.language;

      if (analysis.intent === "HUMAN_REQUEST" || analysis.proposed_action === "HUMAN_HANDOFF") {
        conversation.humanTakeover = true;
        conversation.state = "HUMAN_TAKEOVER";
        conversation.structuredOutcome.outcome = "HUMAN_HANDOFF";
        reply = conversation.language === "Tamil"
          ? "ஒரு மனித உதவி பணியாளர் இந்த உரையாடலை எடுத்துக்கொள்வார்."
          : conversation.language === "Hindi" || conversation.language === "Hinglish"
            ? "Ek human team member ab is conversation ko sambhalega."
            : "A human team member will take over this conversation.";
      } else if (analysis.intent === "CUSTOMER_REFUSED") {
        const confirmed = /\b(yes|haan|ha|haanji|confirm|cancel|rto|ஆம்|சரி)\b/i.test(text);
        if (!confirmed) {
          conversation.state = "AWAITING_CONFIRMATION";
          reply = conversation.language === "Hindi" || conversation.language === "Hinglish"
            ? "Kya aap RTO/cancellation confirm karna chahte hain? Please yes ya no batayein."
            : "Please confirm whether you want RTO/cancellation: yes or no.";
        } else {
          const key = `rto:${conversation.awb}`;
          const executed = await executeCompletedAction(
            id,
            key,
            `rto-${id}`,
            () => confirmRto(apiKey, conversation.awb, "Customer refused delivery", `rto-${id}`)
          );
          if (!executed) {
            reply = "RTO confirmation is already recorded.";
          } else {
            markWriteAction(conversation, key);
            conversation.state = "COMPLETED";
            conversation.structuredOutcome.outcome = "RTO_CONFIRMED";
            reply = "TMS confirmed RTO for this shipment.";
            resolutionConfirmation = { outcome: "RTO_CONFIRMED", tmsConfirmed: true };
          }
        }
      } else if (analysis.intent === "COD_NOT_READY") {
        const confirmed = /\b(yes|haan|ha|prepaid|pay|online|upi|ஆம்|சரி)\b/i.test(text);
        if (!confirmed) {
          conversation.state = "AWAITING_PAYMENT_METHOD";
          reply = conversation.language === "Hindi" || conversation.language === "Hinglish"
            ? "Kya aap payment mode confirm karna chahte hain? Please yes ya no batayein."
            : "Please confirm whether you want to update the payment mode to prepaid: yes or no.";
        } else {
          const key = `prepaid:${conversation.awb}`;
          const executed = await executeCompletedAction(
            id,
            key,
            `prepaid-${id}`,
            () => updatePaymentMode(apiKey, conversation.awb, "prepaid", `prepaid-${id}`)
          );
          if (!executed) {
            reply = "Prepaid conversion is already recorded.";
          } else {
            markWriteAction(conversation, key);
            conversation.state = "COMPLETED";
            conversation.structuredOutcome.outcome = "PREPAID_CONVERSION";
            reply = "TMS confirmed the payment mode update to prepaid.";
            resolutionConfirmation = { outcome: "PREPAID_CONVERSION", tmsConfirmed: true };
          }
        }
      } else if (analysis.intent === "ADDRESS_UPDATE") {
        const pincode = analysis.pincode ?? text.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
        const correctedAddress = analysis.corrected_address ?? text.replace(/\b[1-9]\d{5}\b/g, "").replace(/\b(address|address issue|pata|pincode)\b/gi, "").trim();

        if (!pincode) {
          conversation.state = "AWAITING_ADDRESS";
          conversation.structuredOutcome.correctedAddress = correctedAddress || null;
          reply = "Please share the 6-digit PIN code for the corrected address.";
        } else {
          const serviceability = await getPincodeServiceability(apiKey, pincode) as { serviceable?: boolean };
          if (!serviceability.serviceable) {
            conversation.state = "AWAITING_ADDRESS";
            reply = "This PIN code is not currently serviceable. Please share another valid address and PIN code.";
          } else if (!correctedAddress || correctedAddress.length < 8) {
            conversation.state = "AWAITING_ADDRESS";
            reply = "The PIN code is serviceable. Please share the complete corrected address, including the street and city.";
          } else {
            const parts = correctedAddress.split(",").map((part) => part.trim()).filter(Boolean);
            const line1 = parts[0] || correctedAddress;
            const city = parts.length > 1 ? parts[1] : "";
            if (!city) {
              conversation.state = "AWAITING_ADDRESS";
              reply = "Please include the city in the corrected address.";
            } else {
              const key = `address:${conversation.awb}:${pincode}:${line1}:${city}`;
              const executed = await executeCompletedAction(
                id,
                key,
                `address-${id}`,
                () => updateShipmentAddress(apiKey, conversation.awb, { line1, city, pincode }, `address-${id}`)
              );
              if (!executed) {
                reply = "Address correction is already recorded.";
              } else {
                markWriteAction(conversation, key);
                conversation.state = "COMPLETED";
                conversation.structuredOutcome.outcome = "ADDRESS_UPDATED";
                conversation.structuredOutcome.correctedAddress = correctedAddress;
                conversation.structuredOutcome.pincode = pincode;
                reply = "TMS confirmed that the corrected shipment address has been updated.";
                resolutionConfirmation = { outcome: "ADDRESS_UPDATED", tmsConfirmed: true };
              }
            }
          }
        }
      } else if (analysis.intent === "RESCHEDULE") {
        const expression = extractRescheduleDateExpression(text);
        const slot = parseRescheduleSlot(text);

        if (expression) {
          const resolved = resolveDeliveryDateIST(expression);
          if (resolved.error || !resolved.date) {
            reply = resolved.error ?? "Please share a valid delivery date.";
            conversation.state = "AWAITING_DATE";
          } else {
            conversation.structuredOutcome.requestedDate = resolved.date;
            if (slot) {
              conversation.structuredOutcome.requestedSlot = slot;
              conversation.state = "AWAITING_CONFIRMATION";
              reply = `Please confirm: delivery on ${resolved.date} during ${slot}? Reply yes or no.`;
            } else {
              conversation.state = "AWAITING_SLOT";
              reply = `Delivery date set to ${resolved.date}. Please choose a delivery slot: morning, afternoon, or evening.`;
            }
          }
        } else if (slot) {
          conversation.structuredOutcome.requestedSlot = slot;
          conversation.state = "AWAITING_DATE";
          reply = "Please share a complete delivery date, for example 28/12/2026, or say tomorrow or parso.";
        } else {
          conversation.state = "AWAITING_DATE";
          reply = "Please share a complete delivery date, for example 28/12/2026, or say tomorrow or parso.";
        }
      } else {
        reply = "I'm sorry, I didn't understand that. Can you please rephrase?";
      }
    }
  } catch (error) {
    await releaseProcessedMessage(id, hash).catch(() => undefined);

    if (error instanceof SupabaseConfigurationError || error instanceof ConversationStorageError) {
      return NextResponse.json(
        { success: false, error: error instanceof Error ? error.message : "Supabase persistence unavailable" },
        { status: 503 }
      );
    }

    if (error instanceof TmsHttpError) {
      if (error.status === 401 || error.status === 403) {
        return NextResponse.json({ success: false, error: "TMS authorization failed" }, { status: 401 });
      }
      if (error.status === 429) {
        return NextResponse.json({ success: false, error: "TMS rate limit reached" }, { status: 429 });
      }
      if (error.status === 409) {
        return NextResponse.json({ success: false, error: "TMS action is already completed or conflicts with shipment state" }, { status: 409 });
      }
    }

    return NextResponse.json(
      { success: false, error: "TMS write operation could not be confirmed" },
      { status: 502 }
    );
  }

  reply = replyLanguage(maskPii(reply), conversation.language);
  markProcessedMessage(conversation, hash);
  addMessage(conversation, "agent", reply);

  try {
    await updateConversation(conversation);
  } catch (error) {
    if (error instanceof SupabaseConfigurationError || error instanceof ConversationStorageError) {
      return NextResponse.json(
        { success: false, error: error instanceof Error ? error.message : "Supabase persistence unavailable" },
        { status: 503 }
      );
    }
    throw error;
  }

  return NextResponse.json({
    success: true,
    conversation_id: conversation.conversationId,
    conversationId: conversation.conversationId,
    state: conversation.state,
    agent_reply: reply,
    agentReply: reply,
    replies: [reply],
    structured_outcome: conversation.structuredOutcome,
    structuredOutcome: conversation.structuredOutcome,
    resolution_confirmation: resolutionConfirmation,
    resolutionConfirmation: resolutionConfirmation,
    human_takeover: conversation.humanTakeover,
  });
}

async function executeCompletedAction(
  conversationId: string,
  actionKey: string,
  idempotencyKey: string,
  operation: () => Promise<unknown>
): Promise<boolean> {
  const claimed = await claimCompletedAction(conversationId, actionKey, idempotencyKey);
  if (!claimed) return false;

  try {
    const result = await operation();
    await completeCompletedAction(conversationId, actionKey, {
      confirmed: true,
      result,
    });
    return true;
  } catch (error) {
    await failCompletedAction(conversationId, actionKey);
    throw error;
  }
}
