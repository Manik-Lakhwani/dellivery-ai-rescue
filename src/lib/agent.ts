import { sendGeminiJson } from "./gemini";

export type AgentIntent =
  | "RESCHEDULE"
  | "ADDRESS_UPDATE"
  | "CUSTOMER_REFUSED"
  | "COD_NOT_READY"
  | "STOP"
  | "HUMAN_REQUEST"
  | "UNKNOWN";

export type DeliverySlot = "MORNING" | "AFTERNOON" | "EVENING" | null;

export interface AgentResponse {
  language: "English" | "Hindi" | "Hinglish" | "Tamil" | "Unknown";
  intent: AgentIntent;
  requested_date: string | null;
  requested_slot: DeliverySlot;
  corrected_address: string | null;
  pincode: string | null;
  missing_information: string[];
  proposed_action:
    | "ASK_CLARIFICATION"
    | "VALIDATE_DATE"
    | "VALIDATE_ADDRESS"
    | "EXECUTE_REATTEMPT"
    | "EXECUTE_ADDRESS_UPDATE"
    | "EXECUTE_RTO"
    | "EXECUTE_PREPAID_CONVERSION"
    | "EXECUTE_OPTOUT"
    | "HUMAN_HANDOFF";
}

export function maskPii(text: string): string {
  return text
    .replace(/\b(?:\+?91[-\s]?)?[6-9]\d{9}\b/g, "[PHONE]")
    .replace(/\b\d{6}\b/g, "[PINCODE]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]");
}

const emptyResponse: AgentResponse = {
  language: "Unknown",
  intent: "UNKNOWN",
  requested_date: null,
  requested_slot: null,
  corrected_address: null,
  pincode: null,
  missing_information: [],
  proposed_action: "ASK_CLARIFICATION",
};

const ABUSIVE_PATTERN = /\b(stupid|idiot|damn|bastard|bloody|harami|bakwaas|bakw[a]?s|pagal|#\*\*)\b/i;

function heuristicAnalyze(text: string): AgentResponse {
  const lower = text.toLowerCase();
  const lowerText = lower;
  const result: AgentResponse = { ...emptyResponse };

  if (/\bstop\b|बंद|रुक/i.test(text)) {
    result.intent = "STOP";
    result.proposed_action = "EXECUTE_OPTOUT";
  } else if (/\b(abusive placeholder)\b/i.test(text) || ABUSIVE_PATTERN.test(text)) {
    result.intent = "HUMAN_REQUEST";
    result.proposed_action = "HUMAN_HANDOFF";
  } else if (/talk.*human|human|agent|representative|manager|madad|सहायता|koi aadmi/i.test(lowerText)) {
    result.intent = "HUMAN_REQUEST";
    result.proposed_action = "HUMAN_HANDOFF";
  } else if (/cancel|return|rto|refuse|nahin|nahi|don't want|do not want|वापस|रद्द/i.test(lowerText)) {
    result.intent = "CUSTOMER_REFUSED";
    result.proposed_action = "EXECUTE_RTO";
  } else if (/prepaid|advance|upi|pay.*now|प्रीम?पेड/i.test(lowerText)) {
    result.intent = "COD_NOT_READY";
    result.proposed_action = "EXECUTE_PREPAID_CONVERSION";
  } else if (/address|पता|pata|ghar|घर|pincode|pin code/i.test(lowerText)) {
    result.intent = "ADDRESS_UPDATE";
    result.proposed_action = "VALIDATE_ADDRESS";
  } else if (/tomorrow|kal|कल|day after|parso|delivery|deliver|reschedule|date|slot|morning|afternoon|evening|सुबह|शाम|दोपहर/i.test(lowerText)) {
    result.intent = "RESCHEDULE";
    result.proposed_action = "VALIDATE_DATE";
  }

  const tamilPattern = /[஀-ி]/;
  const devanagariPattern = /[ऀ-ॿ]/;
  if (tamilPattern.test(text)) result.language = "Tamil";
  else if (devanagariPattern.test(text)) result.language = /\b(hai|nahi|kal|mera|mera|par|ka|ko|se)\b/i.test(text) ? "Hinglish" : "Hindi";
  else if (/\b(hai|nahi|kal|parso|mera|bhai|please|kya|aaj|tomorrow)\b/i.test(lowerText)) result.language = "Hinglish";
  else result.language = "English";

  if (/tomorrow|kal|कल/i.test(lowerText)) result.requested_date = "TOMORROW";
  if (/morning|सुबह/i.test(lowerText)) result.requested_slot = "MORNING";
  if (/afternoon|दोपहर/i.test(lowerText)) result.requested_slot = "AFTERNOON";
  if (/evening|शाम/i.test(lowerText)) result.requested_slot = "EVENING";

  const pincode = text.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
  result.pincode = pincode;

  if (result.intent === "RESCHEDULE") {
    if (result.requested_date === null) result.missing_information.push("requested_date");
  }

  if (result.intent === "ADDRESS_UPDATE") {
    if (result.pincode === null) result.missing_information.push("pincode");
  }

  return result;
}

export async function analyzeCustomerMessage(text: string): Promise<AgentResponse> {
  const safeText = maskPii(text);

  if (ABUSIVE_PATTERN.test(safeText)) {
    return {
      ...emptyResponse,
      intent: "HUMAN_REQUEST",
      proposed_action: "HUMAN_HANDOFF",
    };
  }

  const schema = {
    type: "object",
    properties: {
      language: { type: "string", enum: ["English", "Hindi", "Hinglish", "Tamil", "Unknown"] },
      intent: { type: "string", enum: ["RESCHEDULE", "ADDRESS_UPDATE", "CUSTOMER_REFUSED", "COD_NOT_READY", "STOP", "HUMAN_REQUEST", "UNKNOWN"] },
      requested_date: { type: ["string", "null"] },
      requested_slot: { type: ["string", "null"], enum: ["MORNING", "AFTERNOON", "EVENING", null] },
      corrected_address: { type: ["string", "null"] },
      pincode: { type: ["string", "null"] },
      missing_information: { type: "array", items: { type: "string" } },
      proposed_action: { type: "string", enum: ["ASK_CLARIFICATION", "VALIDATE_DATE", "VALIDATE_ADDRESS", "EXECUTE_REATTEMPT", "EXECUTE_ADDRESS_UPDATE", "EXECUTE_RTO", "EXECUTE_PREPAID_CONVERSION", "EXECUTE_OPTOUT", "HUMAN_HANDOFF"] },
    },
    required: ["language", "intent", "requested_date", "requested_slot", "corrected_address", "pincode", "missing_information", "proposed_action"],
  };

  const prompt = `Analyze this masked customer delivery message. Do not assume missing information. Return only JSON matching the schema. Understand English, Hindi, Hinglish and Tamil.\nMessage: ${safeText}`;

  try {
    const parsed = await sendGeminiJson<AgentResponse>(prompt, {
      timeoutMs: 15_000,
      temperature: 0,
      jsonSchema: schema,
    });

    return {
      ...emptyResponse,
      ...parsed,
      ...(parsed.intent === "UNKNOWN" ? heuristicAnalyze(text) : {}),
      missing_information: Array.isArray(parsed.missing_information) ? parsed.missing_information : [],
    };
  } catch {
    return heuristicAnalyze(text);
  }
}
