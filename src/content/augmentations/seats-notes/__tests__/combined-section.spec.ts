import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolvePerSectionSeats } from "../combined-section";
import type { SeatsNotesSuccess } from "../types";

const getTermCoursesMock = vi.fn();

vi.mock("../../class-search/paper-data", () => ({
  getTermCourses: (...args: unknown[]) => getTermCoursesMock(...args)
}));

// The term's catalog: COMP_SCI 346-0 with these sections.
function catalog(sections: Array<Record<string, string>>): void {
  getTermCoursesMock.mockResolvedValue([{ sections: sections.map((s) => ({ subject: "COMP_SCI", catalog: "346-0", ...s })) }]);
}

function makeCombinedResult(overrides: Partial<SeatsNotesSuccess> = {}): SeatsNotesSuccess {
  return {
    ok: true,
    requestedClassNumber: "16045",
    criteriaClassNumber: "16045",
    classCapacity: "60",
    enrollmentTotal: "20",
    availableSeats: "40",
    waitListCapacity: "0",
    waitListTotal: "0",
    classAttributes: null,
    enrollmentRequirements: null,
    classNotes: null,
    isCombinedSection: true,
    combinedSectionRows: [
      {
        classNumber: "12187",
        label: "COMP_ENG 346-0-1",
        component: "LEC",
        status: "Open",
        enrolled: "0",
        waitlist: "0"
      },
      {
        classNumber: "16045",
        label: "COMP_SCI 346-0-1",
        component: "LEC",
        status: "Closed",
        enrolled: "20",
        waitlist: "0"
      }
    ],
    ...overrides
  };
}

beforeEach(() => {
  getTermCoursesMock.mockReset();
});

describe("resolvePerSectionSeats", () => {
  it("returns null for non-combined sections without fetching paper.nu data", async () => {
    const result = await resolvePerSectionSeats(
      makeCombinedResult({ isCombinedSection: false, combinedSectionRows: [] }),
      "4720"
    );
    expect(result).toBeNull();
    expect(getTermCoursesMock).not.toHaveBeenCalled();
  });

  it("returns null when termId is missing", async () => {
    const result = await resolvePerSectionSeats(makeCombinedResult(), null);
    expect(result).toBeNull();
    expect(getTermCoursesMock).not.toHaveBeenCalled();
  });

  const listedAs = (capacity: string) =>
    catalog([{ section: "1", component: "LEC", capacity }, { section: "20", component: "LAB", capacity: "30" }]);
  const withRow = (row: { status: string; enrolled: string }, shared: string) => {
    const result = makeCombinedResult({ availableSeats: shared });
    return { ...result, combinedSectionRows: result.combinedSectionRows.map((r) => (r.classNumber === "16045" ? { ...r, ...row } : r)) };
  };

  it("computes per-section seats when paper.nu cap + grid enrolled both resolve", async () => {
    listedAs("30");
    const result = await resolvePerSectionSeats(withRow({ status: "Open", enrolled: "20" }, "40"), "4720");
    expect(result).toEqual({
      capacity: 30,
      enrolled: 20,
      available: 10,
      waitlist: 0,
      status: "Open",
      label: "COMP_SCI 346-0-1"
    });
    expect(getTermCoursesMock).toHaveBeenCalledWith("4720");
  });

  it("finds a section Paper.nu files under another number", async () => {
    catalog([{ catalog: "246-0", number: "246-0", section: "1", component: "LEC", capacity: "99" }, { catalog: "246-0", number: "346-0", section: "1", component: "LEC", capacity: "20" }]);
    expect(await resolvePerSectionSeats(makeCombinedResult(), "4720")).toMatchObject({ capacity: 20, available: 0 });
  });

  it("never gives a section more seats than the shared room has left", async () => {
    listedAs("180");
    expect((await resolvePerSectionSeats(withRow({ status: "Open", enrolled: "20" }, "7"), "4720"))?.available).toBe(7);
  });

  it("gives none once CAESAR has closed the section, whatever the catalog says", async () => {
    listedAs("30");
    expect((await resolvePerSectionSeats(withRow({ status: "Closed", enrolled: "20" }, "40"), "4720"))?.available).toBe(0);
  });

  it("returns null when the section row doesn't match the requested class number", async () => {
    const result = await resolvePerSectionSeats(
      makeCombinedResult({ requestedClassNumber: "99999" }),
      "4720"
    );
    expect(result).toBeNull();
  });

  it("returns null when paper.nu has the course but no capacity field on the section", async () => {
    catalog([{ section: "1", component: "LEC" }]);
    const result = await resolvePerSectionSeats(makeCombinedResult(), "4720");
    expect(result).toBeNull();
  });
});
