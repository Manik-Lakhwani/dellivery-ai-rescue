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
  language: "English" | "Hindi" | "Hinglish" | "Telugu" | "Tamil" | "Unknown";
  intent: AgentIntent;
  requested_date: string | null;
  requested_slot: DeliverySlot;
  corrected_address: string | null;
  pincode: string | null;
  missing_information: string[];
  confidence: number;
  ambiguity: string[];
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
  confidence: 0,
  ambiguity: [],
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
  } else if (/tomorrow|kal|कल|repu|రేపు/i.test(lowerText)) {
    result.intent = "RESCHEDULE";
    result.proposed_action = "VALIDATE_DATE";
  } else if (/day after tomorrow|parso|parsu|ellundi|ఎల్లుండి|పరసు/i.test(lowerText)) {
    result.intent = "RESCHEDULE";
    result.proposed_action = "VALIDATE_DATE";
  }

  const ddmmyyyy = lowerText.match(/\b(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})\b/);
  if (ddmmyyyy) result.requested_date = ddmmyyyy[1];
  if (/morning|सुबह|udayam|ఉదయం/i.test(lowerText)) result.requested_slot = "MORNING";
  if (/afternoon|दोपहर|madhyahnam|మధ్యాహ్నం/i.test(lowerText)) result.requested_slot = "AFTERNOON";
  if (/evening|शाम|saayantram|sayamtram|సాయంత్రం/i.test(lowerText)) result.requested_slot = "EVENING";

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

export async function analyzeCustomerMessage(
  text: string,
  history: Array<{ role: "customer" | "agent" | "system"; text: string }> = [],
  state: Record<string, unknown> = {}
): Promise<AgentResponse> {
  const safeText = maskPii(text);

  if (ABUSIVE_PATTERN.test(safeText)) {
    return {
      ...emptyResponse,
      intent: "HUMAN_REQUEST",
      proposed_action: "HUMAN_HANDOFF",
    };
  }

  const recentHistory = history.slice(-8).map((message) => `${message.role}: ${maskPii(message.text)}`).join("\n");
  const stateJson = JSON.stringify(state);
  const prompt = `Analyze the latest masked customer message using the recent conversation history and existing structured state. Do not assume missing information. Preserve previously supplied date, slot, address and PIN unless the customer explicitly replaces or corrects them. Understand English, Hindi, Devanagari, Hinglish, Telugu script, Romanized Telugu and mixed-language messages. Resolve references such as "wahi", "haan" and "same as before" only from context. Return only JSON matching the schema.\nExisting state: ${stateJson}\nRecent history:\n${recentHistory || "none"}\nLatest message: ${safeText}`;

  const schema = {
    type: "object",
    properties: {
      language: { type: "string", enum: ["English", "Hindi", "Hinglish", "Telugu", "Tamil", "Unknown"] },
      intent: { type: "string", enum: ["RESCHEDULE", "ADDRESS_UPDATE", "CUSTOMER_REFUSED", "COD_NOT_READY", "STOP", "HUMAN_REQUEST", "UNKNOWN"] },
      requested_date: { type: ["string", "null"] },
      requested_slot: { type: ["string", "null"], enum: ["MORNING", "AFTERNOON", "EVENING", null] },
      corrected_address: { type: ["string", "null"] },
      pincode: { type: ["string", "null"] },
      missing_information: { type: "array", items: { type: "string" } },
      confidence: { type: "number", minimum: 0, maximum: 1 },
      ambiguity: { type: "array", items: { type: "string" } },
      proposed_action: { type: "string", enum: ["ASK_CLARIFICATION", "VALIDATE_DATE", "VALIDATE_ADDRESS", "EXECUTE_REATTEMPT", "EXECUTE_ADDRESS_UPDATE", "EXECUTE_RTO", "EXECUTE_PREPAID_CONVERSION", "EXECUTE_OPTOUT", "HUMAN_HANDOFF"] },
    },
    required: ["language", "intent", "requested_date", "requested_slot", "corrected_address", "pincode", "missing_information", "confidence", "ambiguity", "proposed_action"],
  };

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
      confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0,
      ambiguity: Array.isArray(parsed.ambiguity) ? parsed.ambiguity : [],
    };
  } catch {
    return heuristicAnalyze(text);
  }
}
