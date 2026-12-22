// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const refreshCart = vi.fn();
let cart: { byTerm: Record<string, { refreshedAt: number }> } | null = null;
vi.mock("../data/caesar", () => ({ useCart: () => cart, refreshCart: (termId: string) => refreshCart(termId) }));

import { useCartCheck } from "./useCartCheck";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Lists({ termId, signedIn = true }: { termId: string; signedIn?: boolean }) {
  const check = useCartCheck(termId, signedIn);
  return <p onClick={() => void check.refresh().catch(() => undefined)}>{check.checkedAt ? "checked" : check.checking ? "checking" : "not checked"}</p>;
}

it("asks CAESAR about each quarter the first time it is shown", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const show = (termId: string, signedIn?: boolean) => act(async () => root.render(<Lists termId={termId} signedIn={signedIn} />));
  let answer: () => void = () => undefined;
  refreshCart.mockImplementation((termId: string) => new Promise<void>((resolve) => {
    answer = () => {
      cart = { byTerm: { ...cart?.byTerm, [termId]: { refreshedAt: 1 } } };
      resolve();
    };
  }));

  await show("5050", false);
  expect(refreshCart).not.toHaveBeenCalled();
  await show("5050");
  expect(host.textContent).toBe("checking");
  // A press on Refresh while it runs asks once.
  await act(async () => host.querySelector("p")!.click());
  expect(refreshCart).toHaveBeenCalledTimes(1);
  await act(async () => answer());
  expect(host.textContent).toBe("checked");

  // Another quarter is not known because this one is.
  await show("5040");
  expect(refreshCart).toHaveBeenLastCalledWith("5040");
  expect(host.textContent).toBe("checking");
  await act(async () => answer());
  await show("5050");
  expect(host.textContent).toBe("checked");
  expect(refreshCart).toHaveBeenCalledTimes(2);

  // CAESAR has no cart for a quarter that is not open yet.
  refreshCart.mockRejectedValue(new Error("no cart"));
  await show("5060");
  expect(host.textContent).toBe("not checked");
  act(() => root.unmount());
});
