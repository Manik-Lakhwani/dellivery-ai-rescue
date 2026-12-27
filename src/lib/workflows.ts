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

  const lower = requestedDate?.trim().toLowerCase() ?? "";
  let target: Date | null = null;

  if (/^(today|aaj|आज|eroju|eeroju|ఈరోజు)$/.test(lower)) {
    target = new Date(today);
  } else if (/^(tomorrow|kal|कल|repu|రేపు)$/.test(lower)) {
    target = new Date(today);
    target.setDate(target.getDate() + 1);
  } else if (/^(day after tomorrow|parso|parsu|ellundi|ellundhi|ఎల్లుండి|పరసు|परसों|पर्सो)$/.test(lower)) {
    target = new Date(today);
    target.setDate(target.getDate() + 2);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) {
    target = new Date(`${lower}T12:00:00+05:30`);
  } else if (/^\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}$/.test(lower)) {
    const [day, month, year] = lower.split(/[\/.-]/).map((part) => Number(part));
    const candidate = new Date(Date.UTC(year, month - 1, day));
    if (candidate.getUTCFullYear() === year && candidate.getUTCMonth() === month - 1 && candidate.getUTCDate() === day) {
      target = new Date(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T12:00:00+05:30`);
    }
  } else {
    const monthMatch = lower.match(/^(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?$/);
    if (monthMatch) {
      const day = Number(monthMatch[1]);
      const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
      const monthIndex = monthNames.findIndex((name) => monthMatch[2].startsWith(name));
      const year = monthMatch[3] ? Number(monthMatch[3]) : today.getFullYear();
      const candidate = new Date(Date.UTC(year, monthIndex, day));
      if (monthIndex >= 0 && candidate.getUTCFullYear() === year && candidate.getUTCMonth() === monthIndex && candidate.getUTCDate() === day) {
        target = new Date(`${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}T12:00:00+05:30`);
      }
    } else if (/^(this weekend|weekend)$/i.test(lower)) {
      const daysUntilSaturday = (6 - today.getDay() + 7) % 7;
      target = new Date(today);
      target.setDate(target.getDate() + daysUntilSaturday);
    } else {
      const weekdayMatch = lower.match(/^(next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/);
      if (weekdayMatch) {
        const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
        const wanted = weekdays.indexOf(weekdayMatch[2]);
        let days = (wanted - today.getDay() + 7) % 7;
        if (weekdayMatch[1]) days = days === 0 ? 7 : days;
        target = new Date(today);
        target.setDate(target.getDate() + days);
      }
    }
  }

  if (!target || Number.isNaN(target.getTime())) return { date: null, error: "Please share a complete, valid delivery date." };
  const diffDays = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  if (diffDays < 0 || diffDays > 3) return { date: null, error: "Please choose a date from today to three days ahead." };
  if (target.getDay() === 0) return { date: null, error: "Sunday delivery is not available. Please choose a different date." };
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
  const matches: Array<{ index: number; slot: "morning" | "afternoon" | "evening" }> = [];
  const addMatches = (pattern: RegExp, slot: "morning" | "afternoon" | "evening") => {
    for (const match of lower.matchAll(pattern)) matches.push({ index: match.index ?? 0, slot });
  };
  addMatches(/morning|subah|udayam|ఉదయం/gi, "morning");
  addMatches(/afternoon|dopahar|madhyahnam|మధ్యాహ్నం/gi, "afternoon");
  addMatches(/evening|shaam|sayantram|sayamtram|సాయంత్రం/gi, "evening");
  matches.sort((left, right) => left.index - right.index);
  return matches.length ? matches[matches.length - 1].slot : null;
}

export function extractRescheduleDateExpression(text: string): string | null {
  const lower = text.trim().toLowerCase();

  if (/day after tomorrow|parso|parsu|ellundi|ellundhi|ఎల్లుండి|పరసు|परसों|पर्सो/i.test(lower)) {
    return lower.match(/day after tomorrow|parso|parsu|ellundi|ellundhi|ఎల్లుండి|పరసు|परसों|पर्सो/i)?.[0] ?? "parso";
  }
  if (/tomorrow|kal|repu|రేపు|कल/i.test(lower)) {
    return lower.match(/tomorrow|kal|repu|రేపు|कल/i)?.[0] ?? "tomorrow";
  }
  if (/today|aaj|eeroju|eroju|ఈరోజు|आज/i.test(lower)) {
    return lower.match(/today|aaj|eeroju|eroju|ఈరోజు|आज/i)?.[0] ?? "today";
  }

  const ddmmyyyy = lower.match(/\b(\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4})\b/);
  if (ddmmyyyy) return ddmmyyyy[1];

  const yyyymmdd = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (yyyymmdd) return yyyymmdd[1];

  const monthName = lower.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/);
  if (monthName) return monthName[0].replace(/\s+/g, " ");

  if (/next\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(lower)) {
    return lower.match(/next\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i)?.[0] ?? null;
  }
  if (/this weekend|weekend/i.test(lower)) return "this weekend";

  return null;
}

export function isExplicitRescheduleConfirmation(text: string): boolean {
  return /^(yes|y|confirm|ok|okay|haan|ha|haanji|yes please|हा|हां|हाँ|ठीक है|wahi|haan wahi|haan wahi kar do|हाँ वही कर दो)$/i.test(text.trim());
}
