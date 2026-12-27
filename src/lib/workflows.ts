import type { AgentResponse } from "./agent";
import type { Conversation } from "./conversation-store";

export type WorkflowOutcome =
  | "REATTEMPT_SCHEDULED"
  | "ADDRESS_UPDATED"
  | "PREPAID_CONVERSION"
  | "RTO_CONFIRMED"
  | "OPTED_OUT"
  | "HUMAN_HANDOFF"
  | null;

export function slotToTmsSlot(slot: AgentResponse["requested_slot"]): "morning" | "afternoon" | "evening" | null {
  if (slot === "MORNING") return "morning";
  if (slot === "AFTERNOON") return "afternoon";
  if (slot === "EVENING") return "evening";
  return null;
}

export function resolveDeliveryDateIST(requestedDate: string | null, now = new Date()): { date: string | null; error: string | null } {
  const istFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const parts = istFormatter.formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const today = new Date(`${get("year")}-${get("month")}-${get("day")}T12:00:00+05:30`);

  let target: Date | null = null;
  const lower = requestedDate?.trim().toLowerCase() ?? "";

  if (lower === "tomorrow" || lower === "kal" || lower === "कल") {
    target = new Date(today);
    target.setDate(target.getDate() + 1);
  } else if (/^(day after tomorrow|parso|parsu|परसों|पर्सो)$/.test(lower)) {
    target = new Date(today);
    target.setDate(target.getDate() + 2);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) {
    target = new Date(`${lower}T12:00:00+05:30`);
  } else {
    const ddmmyyyy = lower.match(/^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}$/);
    if (ddmmyyyy) {
      const [day, month, year] = lower.split(/[\/.-]/).map((part) => Number(part));
      const candidate = new Date(Date.UTC(year, month - 1, day));
      if (candidate.getUTCFullYear() === year && candidate.getUTCMonth() === month - 1 && candidate.getUTCDate() === day) {
        target = new Date(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T12:00:00+05:30`);
      }
    }
  }

  if (!target || Number.isNaN(target.getTime())) {
    return { date: null, error: "Please share a delivery date." };
  }

  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  if (diffDays < 0 || diffDays > 3) {
    return { date: null, error: "Please choose a date from today to three days ahead." };
  }

  if (target.getDay() === 0) {
    return { date: null, error: "Sunday delivery is not available. Please choose a different date." };
  }

  return { date: target.toISOString().slice(0, 10), error: null };
}

export function initialMessageForNdr(reasonCode: string, language: string): string {
  const hindi = language === "Hindi" || language === "Hinglish";

  if (reasonCode === "ADDRESS_ISSUE") {
    return hindi
      ? "Namaste! Delivery address mein correction chahiye. Kripya corrected address aur 6-digit PIN code bhejein."
      : "Hello! Please share the corrected address and 6-digit PIN code for this shipment.";
  }

  if (reasonCode === "CUSTOMER_REFUSED") {
    return hindi
      ? "Namaste! Kya aap delivery cancel karna chahte hain? Please yes ya no batayein."
      : "Hello! Would you like us to cancel this delivery and confirm RTO? Please confirm yes or no.";
  }

  if (reasonCode === "COD_NOT_READY") {
    return hindi
      ? "Namaste! COD ready nahi hai? Kya aap prepaid payment mode mein conversion chahenge?"
      : "Hello! If COD is not ready, would you like to convert this shipment to prepaid?";
  }

  return hindi
    ? "Namaste! Delivery ke liye preferred date aur slot batayein: morning, afternoon, ya evening."
    : "Hello! Please share your preferred delivery date and slot: morning, afternoon, or evening.";
}

export function isAbusive(text: string): boolean {
  return /\b(stupid|idiot|damn|bastard|bloody|harami|bakwaas|bakw[a]?s|pagal)\b/i.test(text);
}

export function duplicateWriteAction(conversation: Conversation, key: string): boolean {
  return conversation.duplicateWriteKeys.includes(key);
}

export function markWriteAction(conversation: Conversation, key: string): void {
  if (!conversation.duplicateWriteKeys.includes(key)) {
    conversation.duplicateWriteKeys.push(key);
  }
}

export function parseRescheduleSlot(text: string): "morning" | "afternoon" | "evening" | null {
  const lower = text.toLowerCase();
  if (/\bmorning\b|सुबह/.test(lower)) return "morning";
  if (/\bafternoon\b|दोपहर/.test(lower)) return "afternoon";
  if (/\bevening\b|शाम/.test(lower)) return "evening";
  return null;
}

export function extractRescheduleDateExpression(text: string): string | null {
  const trimmed = text.trim();
  if (/^(tomorrow|kal|कल|day after tomorrow|parso|parsu|परसों|पर्सो)$/i.test(trimmed)) return trimmed;

  const ddmmyyyy = trimmed.match(/\b(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})\b/);
  if (ddmmyyyy) return ddmmyyyy[1];

  const yyyymmdd = trimmed.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (yyyymmdd) return yyyymmdd[1];

  return null;
}
