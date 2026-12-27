import { NextResponse } from "next/server";
import { findNdrByAwb, TmsHttpError } from "@/lib/tms";
import {
  addMessage,
  createConversation,
  findConversationByAwb,
  setConversationTmsApiKey,
  updateConversation,
  ConversationStorageError,
} from "@/lib/conversation-store";
import { initialMessageForNdr } from "@/lib/workflows";
import { SupabaseConfigurationError } from "@/lib/supabase";

export async function GET(request: Request) {
  const awb = new URL(request.url).searchParams.get("awb")?.trim() ?? "";
  if (!awb) {
    return NextResponse.json({ success: false, error: "awb is required" }, { status: 400 });
  }

  try {
    const conversation = await findConversationByAwb(awb);
    if (!conversation) {
      return NextResponse.json({ success: true, exists: false, conversation: null });
    }

    return NextResponse.json({
      success: true,
      exists: true,
      conversation: {
        conversationId: conversation.conversationId,
        state: conversation.state,
        humanTakeover: conversation.humanTakeover,
        structuredOutcome: conversation.structuredOutcome,
      },
    });
  } catch (error) {
    if (error instanceof SupabaseConfigurationError || error instanceof ConversationStorageError) {
      return NextResponse.json({ success: false, error: "Conversation persistence unavailable" }, { status: 503 });
    }
    return NextResponse.json({ success: false, error: "Unable to check conversation status" }, { status: 500 });
  }
}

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

  const awb = typeof (body as Record<string, unknown>).awb === "string"
    ? ((body as Record<string, unknown>).awb as string).trim()
    : "";

  if (!awb) {
    return NextResponse.json({ success: false, error: "awb is required" }, { status: 400 });
  }

  const apiKey = process.env.TMS_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ success: false, error: "TMS API key is not configured for the dashboard" }, { status: 503 });
  }

  try {
    const existing = await findConversationByAwb(awb);
    if (existing) {
      return NextResponse.json({
        success: true,
        created: false,
        conversationId: existing.conversationId,
        state: existing.state,
        humanTakeover: existing.humanTakeover,
        structuredOutcome: existing.structuredOutcome,
      });
    }

    const record = await findNdrByAwb(apiKey, awb);
    if (!record) {
      return NextResponse.json({ success: false, error: "NDR shipment not found" }, { status: 404 });
    }

    const conversation = await createConversation(record);
    await setConversationTmsApiKey(conversation.conversationId, apiKey);

    const initial = initialMessageForNdr(record.reason_code, conversation.language);
    if (record.reason_code === "CUSTOMER_NOT_REACHABLE") conversation.state = "AWAITING_DATE";
    addMessage(conversation, "agent", initial);
    await updateConversation(conversation);

    return NextResponse.json({
      success: true,
      created: true,
      conversationId: conversation.conversationId,
      state: conversation.state,
      humanTakeover: conversation.humanTakeover,
      structuredOutcome: conversation.structuredOutcome,
    }, { status: 201 });
  } catch (error) {
    if (error instanceof TmsHttpError) {
      if (error.status === 401 || error.status === 403) {
        return NextResponse.json({ success: false, error: "TMS authorization failed" }, { status: 502 });
      }
      if (error.status === 429) {
        return NextResponse.json({ success: false, error: "TMS rate limit reached" }, { status: 429 });
      }
      return NextResponse.json({ success: false, error: "TMS request failed" }, { status: 502 });
    }

    if (error instanceof SupabaseConfigurationError || error instanceof ConversationStorageError) {
      return NextResponse.json({ success: false, error: "Conversation persistence unavailable" }, { status: 503 });
    }

    return NextResponse.json({ success: false, error: "Unable to start conversation" }, { status: 500 });
  }
}
