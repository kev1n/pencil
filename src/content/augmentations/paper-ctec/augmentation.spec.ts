// @vitest-environment-options {"url":"https://www.paper.nu/"}

import { expect, it, vi } from "vitest";

const TERM_IDS: Record<string, string> = { "2027 Winter": "5050", "2026 Fall": "5040" };
vi.mock("./cart-flow", async () => {
  const { readActiveTermNameFromDom } = await import("./paper-active-term");
  return {
    resolveChipSection: async () => ({
      termId: TERM_IDS[readActiveTermNameFromDom(document)!],
      subject: "COMP_SCI",
      catalog: "349-0",
      sectionLabel: "1-LEC"
    }),
    addChipSectionToCart: vi.fn(),
    loadChipClassDetails: vi.fn()
  };
});
vi.mock("./instructor-enrichment", () => ({
  enrichParams: async (params: unknown) => params,
  peekEnrichedParams: (params: unknown) => params
}));

// jsdom has no CSS.escape.
vi.stubGlobal("CSS", { escape: (text: string) => text.replace(/[^\w-]/g, (c) => `\\${c}`) });

import { recordOptimisticAdd } from "../../cart-cache";
import type { SeatsNotesSuccess } from "../seats-notes/types";
import { PaperCtecAugmentation } from "./augmentation";
import { loadChipClassDetails, type ChipClassDetails } from "./cart-flow";

// Paper.nu showing one class on the schedule of a quarter.
function show(term: string): void {
  document.body.innerHTML = `
    <button>${term}<div class="absolute hidden">Change term</div></button>
    <div class="schedule-grid-cols"><div></div><div>
      <div class="absolute z-10 rounded-lg"><div class="relative"><div>
        <p>COMP_SCI 349-0</p><p>Machine Learning</p><p>Wood-Doughty</p>
      </div></div></div>
    </div></div>`;
}

it("does not carry a class's cart state into another quarter", async () => {
  const pencil = new PaperCtecAugmentation();
  const cardState = async (term: string) => {
    show(term);
    pencil.run(document);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return document.querySelector<HTMLElement>(".bc-paper-ctec-cart-btn")?.dataset.cartState;
  };
  recordOptimisticAdd("5050", { classNumber: "20900", subject: "COMP_SCI", catalog: "349-0", sectionLabel: "1-LEC", capturedAt: 0 });
  expect(await cardState("2027 Winter")).toBe("in-cart");
  expect(await cardState("2026 Fall")).toBeUndefined();
  expect(await cardState("2027 Winter")).toBe("in-cart");
  pencil.cleanup(document);
});

it("does not show the last quarter's seats when they come in late", async () => {
  const seats = (open: string): ChipClassDetails => ({
    ok: true,
    fetchedAt: Date.now(),
    details: { ok: true, classCapacity: "100", enrollmentTotal: null, availableSeats: open, waitListTotal: null } as SeatsNotesSuccess
  });
  let winter: (answer: ChipClassDetails) => void = () => undefined;
  vi.mocked(loadChipClassDetails)
    .mockReturnValueOnce(new Promise((resolve) => { winter = resolve; }))
    .mockResolvedValueOnce(seats("60"));

  // The Section Info panel on the same class, in one quarter and then the other.
  const pencil = new PaperCtecAugmentation();
  const item = (label: string, value: string) =>
    `<div class="my-4 rounded-lg bg-gray-50 p-2 shadow-sm"><div><p class="tracking-wider">${label}</p></div><div>${value}</div></div>`;
  const open = async (term: string) => {
    show(term);
    document.body.insertAdjacentHTML("beforeend", `<div class="fixed right-0 top-0 h-screen w-screen"><div class="rounded-xl p-4 shadow-xl">
      <div class="mb-6 flex w-full items-center gap-2"><p class="flex-grow text-sm font-bold">SECTION INFO</p></div>
      <p class="text-2xl font-bold">COMP_SCI 349-0</p><p class="text-lg font-light">Machine Learning</p>
      ${item("INSTRUCTOR", "<button>Zach Wood-Doughty</button>")}${item("SECTION NUMBER", "1")}</div></div>`);
    pencil.run(document);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const foot = () => document.querySelector(".bc-sheet-foot")?.textContent;
  await open("2027 Winter");
  document.body.replaceChildren();
  pencil.run(document);
  await open("2026 Fall");
  expect(foot()).toContain("60 seats open");
  winter(seats("0"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  pencil.run(document);
  expect(foot()).toContain("60 seats open");
  pencil.cleanup(document);
});
