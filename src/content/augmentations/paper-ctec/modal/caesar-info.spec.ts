import { render } from "lit-html";
import { expect, it } from "vitest";

import type { SeatsNotesSuccess } from "../../seats-notes/types";
import { renderCaesarBody, renderFoot, type CaesarInfo } from "./caesar-info";

const details = {
  ok: true, requestedClassNumber: "20900", criteriaClassNumber: "20900",
  classCapacity: "230", enrollmentTotal: "190", availableSeats: "40", waitListCapacity: null, waitListTotal: null,
  classAttributes: null, enrollmentRequirements: "Prerequisite: COMP_SCI 208.", classNotes: null,
  isCombinedSection: false, combinedSectionRows: [], facts: { grading: "Student Option", units: "1 units" }
} satisfies SeatsNotesSuccess;
const threeDaysOld: CaesarInfo = { loading: true, details, fetchedAt: Date.now() - 3 * 86_400_000 };
const register = { note: null, label: "Register", busy: false, onClick: () => undefined };

function draw(template: unknown): HTMLElement {
  const host = document.createElement("div");
  render(template, host);
  return host;
}

it("shows an old count beside Register grey and with its age, a new one in colour", () => {
  const old = draw(renderFoot(register, threeDaysOld));
  expect(old.querySelector<HTMLElement>(".bc-seat")?.dataset.tone).toBe("old");
  expect(old.querySelector("small")?.textContent).toBe("3 days ago · Student Option · 1 unit");
  const now = draw(renderFoot(register, { loading: false, details, fetchedAt: Date.now() }));
  expect(now.querySelector<HTMLElement>(".bc-seat")?.dataset.tone).toBe("filling");
  expect(now.querySelector("small")?.textContent).toBe("Student Option · 1 unit");
});

it("keeps the saved facts on screen while CAESAR is asked again, and says why that failed", () => {
  const text = (info: CaesarInfo) => draw(renderCaesarBody(info, () => undefined)).textContent?.replace(/\s+/g, " ");
  expect(text(threeDaysOld)).toContain("Prerequisite: COMP_SCI 208.");
  expect(text(threeDaysOld)).toContain("Checked 3 days ago. Checking again…");
  expect(text({ ...threeDaysOld, loading: false, error: "Can’t reach CAESAR." })).toContain("Checked 3 days ago Refresh Can’t reach CAESAR.");
});
