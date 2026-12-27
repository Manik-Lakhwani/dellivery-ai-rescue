import { NextResponse } from "next/server";
import { findNdrByAwb, TmsHttpError } from "@/lib/tms";
import {
  addMessage,
  createConversation,
  setConversationTmsApiKey,
  ConversationStorageError,
} from "@/lib/conversation-store";
import { initialMessageForNdr } from "@/lib/workflows";
import { SupabaseConfigurationError } from "@/lib/supabase";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") {
    return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const awb = typeof input.awb === "string" ? input.awb.trim() : "";
  const apiKey = typeof input.tms_api_key === "string" ? input.tms_api_key.trim() : "";

  if (!awb) {
    return NextResponse.json({ success: false, error: "awb is required" }, { status: 400 });
  }
  if (!apiKey) {
    return NextResponse.json({ success: false, error: "tms_api_key is required" }, { status: 400 });
  }

  try {
    const record = await findNdrByAwb(apiKey, awb);
    if (!record) {
      return NextResponse.json({ success: false, error: "NDR shipment not found" }, { status: 404 });
    }

    const conversation = await createConversation(record);
    await setConversationTmsApiKey(conversation.conversationId, apiKey);

    const initial = initialMessageForNdr(record.reason_code, conversation.language);
    if (record.reason_code === "CUSTOMER_NOT_REACHABLE") conversation.state = "AWAITING_DATE";
    addMessage(conversation, "agent", initial);

    const { updateConversation } = await import("@/lib/conversation-store");
    await updateConversation(conversation);

    return NextResponse.json({
      success: true,
      conversation_id: conversation.conversationId,
      conversationId: conversation.conversationId,
      awb: conversation.awb,
      ndr_id: conversation.ndrId,
      state: conversation.state,
      initial_messages: [initial],
      messages: [initial],
    }, { status: 201 });
  } catch (error) {
    if (error instanceof TmsHttpError) {
      if (error.status === 401 || error.status === 403) {
        return NextResponse.json({ success: false, error: "Invalid TMS API key" }, { status: 401 });
      }
      if (error.status === 429) {
        return NextResponse.json({ success: false, error: "TMS rate limit reached" }, { status: 429 });
      }
      return NextResponse.json({ success: false, error: "TMS request failed" }, { status: 502 });
    }
    if (error instanceof SupabaseConfigurationError || error instanceof ConversationStorageError) {
      return NextResponse.json(
        { success: false, error: error instanceof Error ? error.message : "Supabase persistence unavailable" },
        { status: 503 }
      );
    }

    return NextResponse.json({ success: false, error: "Unable to start conversation" }, { status: 500 });
  }
}
