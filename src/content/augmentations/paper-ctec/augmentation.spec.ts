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
import { PaperCtecAugmentation } from "./augmentation";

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
