import test from "node:test";
import assert from "node:assert/strict";
import {
  extractRescheduleDateExpression,
  parseRescheduleSlot,
  resolveDeliveryDateIST,
  isExplicitRescheduleConfirmation,
} from "../src/lib/workflows.ts";

const fixedNow = new Date("2026-12-27T06:00:00+05:30");

test("extracts relative, absolute and mixed-language reschedule dates", () => {
  assert.equal(extractRescheduleDateExpression("Parso"), "parso");
  assert.equal(extractRescheduleDateExpression("మ 30 December ko morning mein"), "30 december");
  assert.equal(extractRescheduleDateExpression("30 December 2026 na udayam cheyali"), "30 december 2026");
  assert.equal(extractRescheduleDateExpression("రేపు ఉదయం డెలివరీ చేయండి"), "రేపు");
  assert.equal(extractRescheduleDateExpression("Repu udayam delivery cheyandi"), "repu");
  assert.equal(extractRescheduleDateExpression("30/12/2026"), "30/12/2026");
});

test("resolves English, Hindi, Telugu and absolute dates in IST window", () => {
  assert.equal(resolveDeliveryDateIST("tomorrow", fixedNow).date, "2026-12-28");
  assert.equal(resolveDeliveryDateIST("kal", fixedNow).date, "2026-12-28");
  assert.equal(resolveDeliveryDateIST("parso", fixedNow).date, "2026-12-29");
  assert.equal(resolveDeliveryDateIST("ellundi", fixedNow).date, "2026-12-29");
  assert.equal(resolveDeliveryDateIST("repu", fixedNow).date, "2026-12-28");
  assert.equal(resolveDeliveryDateIST("28/12/2026", fixedNow).date, "2026-12-28");
  assert.equal(resolveDeliveryDateIST("30 December 2026", fixedNow).date, "2026-12-30");
});

test("rejects invalid and Sunday dates", () => {
  assert.equal(resolveDeliveryDateIST("31/02/2026", fixedNow).date, null);
  assert.equal(resolveDeliveryDateIST("27/12/2026", fixedNow).date, null);
  assert.match(resolveDeliveryDateIST("27/12/2026", fixedNow).error ?? "", /Sunday delivery/);
});

test("maps Telugu and Hinglish slots and chooses corrected slot", () => {
  assert.equal(parseRescheduleSlot("udayam"), "morning");
  assert.equal(parseRescheduleSlot("ఉదయం"), "morning");
  assert.equal(parseRescheduleSlot("madhyahnam"), "afternoon");
  assert.equal(parseRescheduleSlot("సాయంత్రం"), "evening");
  assert.equal(parseRescheduleSlot("morning nahi, evening mein karna"), "evening");
});

test("recognizes explicit confirmations and retains ambiguity", () => {
  assert.equal(isExplicitRescheduleConfirmation("haan wahi kar do"), true);
  assert.equal(isExplicitRescheduleConfirmation("haan, confirm"), false);
  assert.equal(isExplicitRescheduleConfirmation("yes"), true);
  assert.equal(isExplicitRescheduleConfirmation("maybe"), false);
});
