import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../class-search/paper-data");

import { getDataMapInfo, getPlanCourses, getTermCourses, type PaperCourse, type PaperTermCourse } from "../class-search/paper-data";
import type { EligibilityHistoryEntry } from "../../prereqs";
import { ensureParsedPrereqs, evaluateCourseId, readEnrlReq, resetDataLayer } from "./data";

describe("readEnrlReq", () => {
  it("finds the prerequisite clause under every label the registrar uses", () => {
    for (const label of ["Prerequisite:", "Pre-requisites:", "Pre-Req:", "Prereqs:", "Pre-Req.:", "Perquisite:"]) {
      expect(readEnrlReq(`Enrollment Requirements: ${label} CS 208-0 and MATH 240-0.`)).toEqual({
        prereq: "COMP_SCI 208-0 and MATH 240-0",
        restriction: null
      });
    }
    expect(readEnrlReq("Students must have taken RELIGION 250 or obtain instructor consent in order to register for this course.").prereq).toBe(
      "Students must have taken RELIGION 250 or obtain instructor consent in order to register for this course"
    );
    expect(readEnrlReq("(COMP_SCI 150 or GEN_ENG 150) and (STAT 210 or IEMS 201)").prereq).toBe("(COMP_SCI 150 or GEN_ENG 150) and (STAT 210 or IEMS 201)");
  });

  it("keeps apart what else limits who may register", () => {
    expect(readEnrlReq("Registration is reserved for Music Majors Only")).toEqual({ prereq: null, restriction: "Registration is reserved for Music Majors Only" });
    expect(readEnrlReq("Registration in this course is reserved for Data Science Majors only Prerequisites: STAT 301-3 or STAT 303-3")).toEqual({
      prereq: "STAT 301-3 or STAT 303-3",
      restriction: "Registration in this course is reserved for Data Science Majors only"
    });
    expect(
      readEnrlReq("Co-Requisite: Students must also register for VOICE 311-0. Registration is reserved for Music Majors Only Add both classes to the shopping cart and submit together for successful registration.").restriction
    ).toBe("Registration is reserved for Music Majors Only");
  });

  it("does not take a rule between two classes for a restriction", () => {
    for (const text of [
      "Co-Requisite: Students must also register for either Physics 130-2 or Physics 135-2. Add both classes to the shopping cart and submit together for successful registration.",
      "Students must be enrolled in GEN_ENG 205-2 in order to enroll in this session.",
      "Anti-Req: Student may not receive credit for both Legal_St 206 and Sociol 206.",
      "Students who have taken or are taking ECON 310-1 or MMSS 211-1 are not allowed to enroll in this course",
      "Registration is restricted: Students cannot take ENTREP/IEMS 325-0 prior to taking this course. Please contact the department with any further questions."
    ]) {
      expect(readEnrlReq(text)).toEqual({ prereq: null, restriction: null });
    }
  });
});

describe("ensureParsedPrereqs", () => {
  const plan = (id: string, prereqs = ""): PaperCourse => {
    const [subject, catalog] = id.split(" ") as [string, string];
    return { id, subject, catalog, name: id, units: "1", terms: ["5050"], prereqs };
  };
  // One course of the term, with the requirement text of each of its lectures.
  const term = (id: string, ...texts: string[]) => {
    const [subject, catalog] = id.split(" ");
    return { subject, catalog, sections: texts.map((enrl_req) => ({ component: "LEC", enrl_req })) } as unknown as PaperTermCourse;
  };
  const taken = (...ids: string[]) => new Map<string, EligibilityHistoryEntry>(ids.map((id) => [id, { status: "Taken", grade: "A" }]));
  const MAJORS = "Registration is reserved for Music Majors Only";

  beforeEach(() => {
    resetDataLayer();
    vi.mocked(getDataMapInfo).mockResolvedValue({ latest: "5050", plan: "rev", subjects: "", terms: { "5050": { name: "2027 Winter", updated: "" } } });
    vi.mocked(getPlanCourses).mockResolvedValue([plan("PIANO 161-0"), plan("MUSIC 211-1"), plan("MUSIC 211-2", "MUSIC 211-1"), plan("DANCE 101-1")]);
    vi.mocked(getTermCourses).mockResolvedValue([
      term("PIANO 161-0", MAJORS),
      term("MUSIC 211-2", MAJORS),
      term("DANCE 101-1", MAJORS, "")
    ]);
  });

  it("never says met when a restriction is left that it can't check", async () => {
    const parsed = await ensureParsedPrereqs();
    expect(evaluateCourseId("PIANO 161-0", parsed, taken()).state).toBe("unknown");
    // A missing class still says so, and a restriction on some sections only is no restriction on the course.
    expect(evaluateCourseId("MUSIC 211-2", parsed, taken()).state).toBe("blocked");
    expect(evaluateCourseId("MUSIC 211-2", parsed, taken("MUSIC 211-1")).state).toBe("unknown");
    expect(evaluateCourseId("DANCE 101-1", parsed, taken()).state).toBe("ready");
  });
});
