// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const enroll = vi.fn();
vi.mock("@ionic/react", () => ({ useIonToast: () => [vi.fn()] }));
vi.mock("../data/enroll", async () => ({
  ...await import("@ext/content/enroll/flow"),
  enroll: (...args: unknown[]) => enroll(...args)
}));
vi.mock("../platform/sign-in", () => ({ describeError: String }));
vi.mock("./bits", () => ({ Spin: () => null }));

import { useRegister } from "./Register";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
const press = (text: string) => act(async () => button(text).click());

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("keeps CAESAR's answer on screen when it emptied the cart", async () => {
  enroll.mockResolvedValue({
    kind: "done",
    results: [{ label: "COMP_SCI 349-0-1 (20900)", answer: "waitlisted", message: "Student placed on Wait List, position number 1." }]
  });
  function List({ cart }: { cart: string[] }) {
    const register = useRegister("5050", cart);
    return <>{cart.map((n) => <i key={n} onClick={() => register.toggle(n)}>{register.button(n)}</i>)}{register.bar}</>;
  }
  act(() => root.render(<List cart={["20900"]} />));
  await press("Register");
  await act(async () => host.querySelector("i")!.click());
  await press("Register for 1 class");
  act(() => root.render(<List cart={[]} />));
  expect(host.querySelector(".register-panel")?.textContent).toContain(
    "COMP SCI 349-0-1 (20900)On the waitlistStudent placed on Wait List, position number 1."
  );
});
