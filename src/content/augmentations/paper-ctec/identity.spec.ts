import { expect, it } from "vitest";
import { sectionKey } from "./identity";

it("tells a professor's sections of one course apart", () => {
  const key = "COMP_SCI:213:b ghena:computer systems";
  expect(sectionKey({ key, section: "1" })).not.toBe(sectionKey({ key, section: "2" }));
  expect(sectionKey({ key, course: "COMP_SCI 213-0", section: "1" })).not.toBe(sectionKey({ key, course: "COMP_SCI 213-SG", section: "1" }));
  expect(sectionKey({ key })).toBe(key);
});
