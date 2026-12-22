import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../class-search/paper-data");
vi.mock("../../peoplesoft", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../peoplesoft")>(),
  lookupClass: vi.fn(),
  waitForPeopleSoftIdle: vi.fn(async () => undefined)
}));
vi.mock("../paper-combos/data");
vi.mock("../class-search/controllers/related-picker");
vi.mock("../class-search/caesar-search", async (importOriginal) => ({
  ...await importOriginal<typeof import("../class-search/caesar-search")>(),
  searchCaesarCatalog: vi.fn(),
  addSectionToCart: vi.fn()
}));

import { addSectionToCart, searchCaesarCatalog, type CaesarCourseGroup, type RelatedSectionOption } from "../class-search/caesar-search";
import { askRelatedSection } from "../class-search/controllers/related-picker";
import { getDataMapInfo, getTermCourses, refreshTermCourses, type PaperSection } from "../class-search/paper-data";
import { readPaperScheduleSnapshot } from "../paper-combos/data";
import { lookupClass } from "../../peoplesoft";
import { PeopleSoftTaskCancelledError } from "../../peoplesoft/traffic";
import { readCachedEntry, rememberClassNumber, writeCachedEntry } from "../seats-notes/storage";
import type { SeatsNotesSuccess } from "../seats-notes/types";
import { seatUrgency } from "../seats-notes/urgency";
import { addChipSectionToCart, loadChipClassDetails, resolveChipSection } from "./cart-flow";

const auth = { ensure: vi.fn(), dispose: vi.fn() };
const params = { subject: "COMP_SCI", catalogNumber: "211", instructor: "Example" };
// What a schedule card tells about itself.
const card = { params, titleHint: "Systems" };
const section: PaperSection = {
  section_id: "COMP_SCI;winter-2", course_id: "COMP_SCI;211-0",
  subject: "COMP_SCI", catalog: "211-0", title: "Systems", section: "2", component: "LEC",
  instructors: [{ name: "Alex Example" }], meeting_days: [], start_time: [], end_time: [], room: []
};
const otherSection = { ...section, section_id: "COMP_SCI;winter-1", section: "1" };
const course = {
  course_id: section.course_id, subject: section.subject, catalog: section.catalog,
  title: section.title, sections: [section, otherSection]
};
const groups: CaesarCourseGroup[] = [{
  courseId: "COMP_SCI 211-0 - Systems", catalog: "211-0", title: "Systems",
  sections: [{
    classNumber: "24943", sectionLabel: "2-LEC", sectionNumber: "2", component: "LEC",
    instructor: "Alex Example", status: "Open", selectActionId: "SSR_PB_SELECT$0",
    selectAvailable: true, daysTime: "", room: "", meetingDates: "", grading: ""
  }, {
    classNumber: "24942", sectionLabel: "1-LEC", sectionNumber: "1", component: "LEC",
    instructor: "Alex Example", status: "Open", selectActionId: "SSR_PB_SELECT$1",
    selectAvailable: true, daysTime: "", room: "", meetingDates: "", grading: ""
  }]
}];

beforeEach(() => {
  vi.resetAllMocks();
  document.body.innerHTML = '<div class="hidden"><button>2027 Winter<div class="absolute hidden">Change term</div></button></div>';
  vi.mocked(getDataMapInfo).mockResolvedValue({
    latest: "5040", plan: "", subjects: "",
    terms: { "5040": { name: "2026 Fall", updated: "" }, "5050": { name: "2027 Winter", updated: "" } }
  });
  vi.mocked(getTermCourses).mockResolvedValue([course]);
  vi.mocked(readPaperScheduleSnapshot).mockResolvedValue({ termId: "5050", sectionIds: [section.section_id] });
  vi.mocked(searchCaesarCatalog).mockResolvedValue({ groups });
  vi.mocked(addSectionToCart).mockResolvedValue({
    ok: true, classNumber: "24943", sectionLabel: "2-LEC", courseTitle: "Systems", searchGroups: groups
  });
});

it("uses the saved Winter term and exact scheduled section with the Search pane hidden", async () => {
  expect(await addChipSectionToCart(auth, card)).toMatchObject({
    ok: true, classNumber: "24943", section: { termId: "5050", catalog: "211-0", sectionLabel: "2-LEC" }
  });
  expect(searchCaesarCatalog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ termId: "5050" }));
  expect(addSectionToCart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    termId: "5050", classNumber: "24943"
  }));
});

it("reads the Winter search placeholder and refreshes a catalog missing the scheduled section", async () => {
  document.body.innerHTML = '<input placeholder="Search 2027 Winter..." value="comp_sci 211">';
  vi.mocked(getTermCourses).mockResolvedValueOnce([{ ...course, sections: [otherSection] }]);
  vi.mocked(refreshTermCourses).mockResolvedValueOnce([course]);

  expect(await addChipSectionToCart(auth, card)).toMatchObject({
    ok: true, classNumber: "24943", section: { termId: "5050" }
  });
  expect(refreshTermCourses).toHaveBeenCalledExactlyOnceWith("5050");
  expect(addSectionToCart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    termId: "5050", classNumber: "24943"
  }));
});

it("uses a unique saved section even when the catalog instructor differs from the card", async () => {
  vi.mocked(getTermCourses).mockResolvedValueOnce([{
    ...course,
    sections: [{ ...section, instructors: [{ name: "Earlier Instructor" }] }, otherSection]
  }]);

  expect(await addChipSectionToCart(auth, card)).toMatchObject({
    ok: true, classNumber: "24943", section: { termId: "5050" }
  });
  expect(addSectionToCart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    termId: "5050", classNumber: "24943"
  }));
});

it("makes no CAESAR requests when the visible term disagrees with the saved schedule", async () => {
  document.body.innerHTML = '<button>2026 Fall<div class="absolute hidden">Change term</div></button>';
  expect(await addChipSectionToCart(auth, card)).toMatchObject({ ok: false, error: expect.stringContaining("doesn't match this tab's term") });
  expect(searchCaesarCatalog).not.toHaveBeenCalled();
  expect(addSectionToCart).not.toHaveBeenCalled();
});

it("makes no CAESAR requests when the tab's term can't be verified", async () => {
  document.body.replaceChildren();
  expect((await addChipSectionToCart(auth, card)).ok).toBe(false);
  expect(searchCaesarCatalog).not.toHaveBeenCalled();
  expect(addSectionToCart).not.toHaveBeenCalled();
});

it("makes no CAESAR requests when the schedule is missing or the card is ambiguous", async () => {
  vi.mocked(readPaperScheduleSnapshot).mockResolvedValueOnce(null);
  expect((await addChipSectionToCart(auth, card)).ok).toBe(false);
  vi.mocked(readPaperScheduleSnapshot).mockResolvedValueOnce({
    termId: "5050", sectionIds: [section.section_id, otherSection.section_id]
  });
  expect((await addChipSectionToCart(auth, card)).ok).toBe(false);
  expect(searchCaesarCatalog).not.toHaveBeenCalled();
  expect(addSectionToCart).not.toHaveBeenCalled();
});

// What the Section Info panel tells about itself.
const panel = (number: string, course = "COMP_SCI 211-0") => ({ ...card, section: number, course });

// Alex Example teaches sections 1 and 2; only section 2 is on the schedule.
it("adds the section the open panel names, not the professor's other one on the schedule", async () => {
  await addChipSectionToCart(auth, panel("1"));
  expect(addSectionToCart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ termId: "5050", classNumber: "24942" }));
});

it("adds a class opened from search that is not on the schedule", async () => {
  vi.mocked(readPaperScheduleSnapshot).mockResolvedValue({ termId: "5050", sectionIds: [] });
  expect(await addChipSectionToCart(auth, panel("2"))).toMatchObject({ ok: true, classNumber: "24943" });
});

// "GEN_ENG 211-SG" section 01 is a study group, "GEN_ENG 211-0" section 01 the lecture.
it("tells a panel's course from another with the same number and section", async () => {
  const group = { ...section, section_id: "COMP_SCI;winter-sg", catalog: "211-SG", number: "211-SG", component: "TUT" };
  vi.mocked(getTermCourses).mockResolvedValue([course, { ...course, course_id: "COMP_SCI;211-SG", catalog: "211-SG", sections: [group] }]);
  expect(await resolveChipSection(panel("2", "COMP_SCI 211-SG"))).toMatchObject({ catalog: "211-SG", sectionLabel: "2-TUT" });
  expect(await resolveChipSection(panel("2"))).toMatchObject({ catalog: "211-0", sectionLabel: "2-LEC" });
});

it("makes no CAESAR requests for a panel whose term or section can't be told", async () => {
  expect((await addChipSectionToCart(auth, panel("9"))).ok).toBe(false);
  document.body.replaceChildren();
  expect((await addChipSectionToCart(auth, panel("2"))).ok).toBe(false);
  expect(searchCaesarCatalog).not.toHaveBeenCalled();
});

describe("a lecture CAESAR wants a discussion with", () => {
  const option = (rowIndex: number, status: RelatedSectionOption["status"] = "Open"): RelatedSectionOption => ({
    rowIndex, status, section: `6${rowIndex}-DIS`, classNumber: `3000${rowIndex}`, schedule: "Tu 4:00PM - 4:50PM", room: "", instructor: "Staff"
  });
  // 60 and 61 as Paper.nu lists them.
  const discussions = [0, 1].map((n) => ({ ...section, section_id: `COMP_SCI;winter-6${n}`, section: `6${n}`, component: "DIS", instructors: [] }));

  // Presses Add to cart with these classes on the schedule and these
  // discussions offered. Answers with the one that was taken.
  async function add(scheduled: PaperSection[], options: RelatedSectionOption[]): Promise<string | undefined> {
    vi.mocked(getTermCourses).mockResolvedValue([{ ...course, sections: [...course.sections, ...discussions] }]);
    vi.mocked(readPaperScheduleSnapshot).mockResolvedValue({ termId: "5050", sectionIds: scheduled.map((s) => s.section_id) });
    vi.mocked(addSectionToCart).mockImplementation(async (input) =>
      (await input.pickRelated!(options))
        ? { ok: true, classNumber: "24943", sectionLabel: "2-LEC", courseTitle: "Systems", searchGroups: groups }
        : { ok: false, error: "Nothing was added.", canceled: true }
    );
    const result = await addChipSectionToCart(auth, card);
    return result.ok ? result.related : undefined;
  }

  it("takes the one on the schedule", async () => {
    expect(await add([section, discussions[1]!], [option(0), option(1)])).toBe("61-DIS");
    expect(askRelatedSection).not.toHaveBeenCalled();
  });

  it("knows the lecture's card from the discussion, by either form of the professor's name", async () => {
    vi.mocked(getTermCourses).mockResolvedValue([{ ...course, sections: [...course.sections, ...discussions] }]);
    vi.mocked(readPaperScheduleSnapshot).mockResolvedValue({ termId: "5050", sectionIds: [section.section_id, discussions[1]!.section_id] });
    for (const instructor of ["Example", "Alex Example", "A Example"]) {
      expect(await resolveChipSection({ params: { ...params, instructor }, titleHint: "Systems" })).toMatchObject({ sectionLabel: "2-LEC" });
    }
  });

  it("takes the only one there is", async () => {
    expect(await add([section], [option(0)])).toBe("60-DIS");
    expect(askRelatedSection).not.toHaveBeenCalled();
  });

  it("asks when none or several are on the schedule, or the planned one is full", async () => {
    vi.mocked(askRelatedSection).mockImplementation(async (_course, options) => options[0]!);
    expect(await add([section], [option(0), option(1)])).toBe("60-DIS");
    expect(await add([section, ...discussions], [option(0), option(1)])).toBe("60-DIS");
    expect(await add([section, discussions[1]!], [option(0), option(1, "Closed")])).toBe("60-DIS");
    expect(askRelatedSection).toHaveBeenCalledTimes(3);
    expect(askRelatedSection).toHaveBeenCalledWith("COMP_SCI 211", [option(0), option(1)]);
  });

  it("adds nothing when the student closes the question", async () => {
    vi.mocked(askRelatedSection).mockResolvedValue(null);
    await add([section], [option(0), option(1)]);
    expect(await addChipSectionToCart(auth, card)).toMatchObject({ ok: false, canceled: true });
  });
});

describe("seat counts of a class opened before", () => {
  const opened = panel("2");
  const seats = (open: number): SeatsNotesSuccess => ({
    ok: true, requestedClassNumber: "24943", criteriaClassNumber: "24943",
    classCapacity: "140", enrollmentTotal: String(140 - open), availableSeats: String(open), waitListCapacity: null, waitListTotal: null,
    classAttributes: null, enrollmentRequirements: null, classNotes: null, isCombinedSection: false, combinedSectionRows: [], facts: {}
  });
  // CAESAR's class page with this many seats left.
  const answer = (open: number) => ({
    ok: true as const, requestedClassNumber: "24943", criteriaClassNumber: "24943", firstResultClassNumber: "24943", nextActionForDetails: null,
    detailPageId: "SSR_CLSRCH_DTL",
    detailResponseText: `<span id='SSR_CLS_DTL_WRK_ENRL_CAP'>140</span><span id='SSR_CLS_DTL_WRK_ENRL_TOT'>${140 - open}</span><span id='SSR_CLS_DTL_WRK_AVAILABLE_SEATS'>${open}</span>`
  });
  const DAY = 86_400_000;
  const saveCount = (open: number, age: number) => {
    rememberClassNumber("5050", section.section_id, "24943");
    writeCachedEntry("24943", { result: seats(open), fetchedAt: Date.now() - age });
  };

  it("shows the saved count at once and asks CAESAR again", async () => {
    saveCount(40, 3 * DAY);
    vi.mocked(lookupClass).mockResolvedValue(answer(0));
    const onSaved = vi.fn();
    const result = await loadChipClassDetails(auth, opened, { asked: false, onSaved });
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ details: expect.objectContaining({ availableSeats: "40" }) }));
    expect(result).toMatchObject({ ok: true, details: { availableSeats: "0" } });
    expect(readCachedEntry("24943")?.result).toMatchObject({ availableSeats: "0" });
  });

  it("leaves CAESAR alone for a count under a minute old, unless the student asks", async () => {
    saveCount(40, 20_000);
    vi.mocked(lookupClass).mockResolvedValue(answer(39));
    expect(await loadChipClassDetails(auth, opened, { asked: false, onSaved: vi.fn() })).toMatchObject({ details: { availableSeats: "40" } });
    expect(lookupClass).not.toHaveBeenCalled();
    expect(await loadChipClassDetails(auth, opened, { asked: true, onSaved: vi.fn() })).toMatchObject({ details: { availableSeats: "39" } });
  });

  it("asks again when adding to the cart set the first request aside", async () => {
    saveCount(40, DAY);
    vi.mocked(lookupClass).mockRejectedValueOnce(new PeopleSoftTaskCancelledError()).mockResolvedValue(answer(12));
    expect(await loadChipClassDetails(auth, opened, { asked: false, onSaved: vi.fn() })).toMatchObject({ ok: true, details: { availableSeats: "12" } });
  });

  it("counts a cross-listed section's own seats, not the room it shares", async () => {
    vi.mocked(getTermCourses).mockResolvedValue([{ ...course, sections: [{ ...section, capacity: "20" }] }]);
    const grid = "<span id='CLASS_NAME$0'>COMP_SCI 211-0-2 LEC (24943)</span><div id='win0divSTATUS$0'><img alt='Closed'></div><span id='DERIVED_CLS_CMB_ENRL_TOT$0'>20</span>";
    const page = answer(120);
    vi.mocked(lookupClass).mockResolvedValue({ ...page, detailResponseText: `Combined Section Capacity ${page.detailResponseText}${grid}` });
    const full = { headline: "Full", detail: "20 of 20 enrolled" };
    saveCount(120, 0);
    const first = await loadChipClassDetails(auth, opened, { asked: true, onSaved: vi.fn() });
    expect(first.ok && seatUrgency(first.details)).toMatchObject(full);
    // And the same from the saved copy.
    const second = await loadChipClassDetails(auth, opened, { asked: false, onSaved: vi.fn() });
    expect(second.ok && seatUrgency(second.details)).toMatchObject(full);
    expect(lookupClass).toHaveBeenCalledOnce();
  });

  it("opens a sign-in page only when the student pressed Refresh", async () => {
    saveCount(40, DAY);
    vi.mocked(lookupClass).mockResolvedValue({ ok: false, error: "session expired", signedOut: true });
    expect(await loadChipClassDetails(auth, opened, { asked: false, onSaved: vi.fn() })).toMatchObject({ ok: false, error: expect.stringContaining("Refresh to sign in") });
    expect(auth.ensure).not.toHaveBeenCalled();
    await loadChipClassDetails(auth, opened, { asked: true, onSaved: vi.fn() });
    expect(auth.ensure).toHaveBeenCalledOnce();
  });
});
