import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../../peoplesoft/http");

import { fetchPeopleSoft, fetchPeopleSoftGet } from "../../../../peoplesoft/http";
import { runPeopleSoftTask } from "../../../../peoplesoft";
import { CART_LANDING_HTML, CONFIRM_PAGE_WITH_NEXT_HTML } from "../__fixtures__/cart-pages";
import { RELATED_COMPONENT_HTML } from "../__fixtures__/related-component";
import { SEARCH_RESULTS_HTML } from "../__fixtures__/search-results";
import { addSectionToCart } from "../flow";

const SESSION = "<input type='hidden' name='ICSID' value='x'>";
const lecture = { classNumber: "12345", termId: "5050", institution: "NWUNV", subject: "COMP_SCI", bareCatalog: "111" };
let sent: URLSearchParams[];

// CAESAR's pages for a lecture that wants a discussion.
beforeEach(() => {
  sent = [];
  vi.mocked(fetchPeopleSoftGet).mockResolvedValue(`<form name='win0'>${SESSION}</form>`);
  vi.mocked(fetchPeopleSoft).mockImplementation(async (_url, params) => {
    sent.push(params);
    const action = params.get("ICAction") ?? "";
    if (action === "CLASS_SRCH_WRK2_SSR_PB_CLASS_SRCH") return SEARCH_RESULTS_HTML;
    if (action.startsWith("SSR_PB_SELECT")) return RELATED_COMPONENT_HTML.replace("<table>", `${SESSION}<table>`);
    return params.has("SSR_CLS_TBL_R1$sels$0") ? CONFIRM_PAGE_WITH_NEXT_HTML : CART_LANDING_HTML;
  });
});

it("adds a lecture with the discussion that was picked", async () => {
  const pickRelated = vi.fn(async (options: { section: string }[]) => options[1] as never);
  expect(await addSectionToCart({ ...lecture, pickRelated })).toMatchObject({ ok: true, classNumber: "12345" });
  expect(pickRelated).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ section: "61-DIS", status: "Open" }),
    expect.objectContaining({ section: "62-DIS", status: "Wait List" })
  ]);
  expect(sent.map((params) => params.get("SSR_CLS_TBL_R1$sels$0")).filter(Boolean)).toEqual(["1"]);
});

it("adds nothing when the picker is closed", async () => {
  expect(await addSectionToCart({ ...lecture, pickRelated: async () => null })).toMatchObject({ ok: false, canceled: true });
  expect(sent.at(-1)?.get("ICAction")).toBe("SSR_PB_SELECT$0");
});

it("keeps other CAESAR requests waiting while the student picks", async () => {
  const order: string[] = [];
  let other: Promise<void> | undefined;
  await addSectionToCart({
    ...lecture,
    pickRelated: async (options) => {
      other = runPeopleSoftTask("background", async () => void order.push("other request"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("picked");
      return options[0]!;
    }
  });
  await other;
  expect(order).toEqual(["picked", "other request"]);
});
