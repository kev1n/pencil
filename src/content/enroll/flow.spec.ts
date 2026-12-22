import { describe, expect, it, vi } from "vitest";

vi.mock("../peoplesoft/http");

import { lookupBySignature } from "../cart-cache";
import { fetchPeopleSoft, fetchPeopleSoftGet } from "../peoplesoft/http";
import { cartPage, cartPageKeys, enrollFromCart, loadCartRows } from "./flow";

const page = (termId: string, how: "keys" | "links") =>
  `<input type='hidden' name='ICSID' value='x'>` +
  (how === "keys"
    ? `<script>PIA_KEYSTRUCT = {ACAD_CAREER:"UGRD",INSTITUTION:"NWUNV",STRM:"${termId}"};</script>`
    : `<form action="../c/SA_LEARNER_SERVICES.SSR_SSENRL_CART.GBL?Page=SSR_SSENRL_CART&amp;Action=A"></form><a href="/psc/csnu/EMPLOYEE/SA/c/SA_LEARNER_SERVICES.SSR_SSENRL_CART.GBL?Page=SSR_SSENRL_CART&amp;Action=A&amp;ACAD_CAREER=UGRD&amp;INSTITUTION=NWUNV&amp;STRM=${termId}">Cart</a>`);

describe("cartPage", () => {
  it("reads the term and career from either page layout", () => {
    expect(cartPageKeys(page("5040", "keys"))).toEqual({ career: "UGRD", termId: "5040" });
    expect(cartPageKeys(page("5040", "links"))).toEqual({ career: "UGRD", termId: "5040" });
  });

  it("asks for the named term when CAESAR opens another one", async () => {
    const asked: string[] = [];
    const html = await cartPage("5050", async (url) => {
      asked.push(url);
      return page(url.includes("STRM=5050") ? "5050" : "5040", "links");
    });
    expect(asked).toHaveLength(2);
    expect(cartPageKeys(html).termId).toBe("5050");
  });

  it("never answers with another term's cart", async () => {
    await expect(cartPage("5050", async () => page("5040", "links"))).rejects.toThrow(/this term/);
    await expect(cartPage("5050", async () => `<input name='ICSID'>`)).rejects.toThrow(/this term/);
  });

  it("hands a sign-in page back as it is", async () => {
    expect(await cartPage("5050", async () => "<html>sign in</html>")).toBe("<html>sign in</html>");
  });
});

// CAESAR's pages for a registration, cut down to what the code reads.
const LECTURE = "COMP_SCI 111-0-1<br> (20900)";
const OTHER = "MATH 218-MG-1-01<br> (20950)";

function cartWith(schedule = ""): string {
  const rows = [LECTURE, OTHER].map(
    (name, n) => `<tr bufnum='${n}'>
      <td><input type='checkbox' id='P_SELECT$${n}' name='P_SELECT$${n}' value='Y'><input type='hidden' name='P_SELECT$chk$${n}' value='N'></td>
      <td><div id='win0divP_CLASS_NAME$${n}'>${name}</div></td></tr>`
  );
  return `<form name='win0'>${page("5050", "keys")}<table id='SSR_REGFORM_VW$scroll$0'>${rows.join("")}</table>${schedule}</form>`;
}

function confirmPage(...names: string[]): string {
  // Units as CAESAR prints them; "no units" after a name leaves them blank.
  const rows = names.map(
    (name, n) => `<tr id='trSSR_SS_ERD_VW$0_row${n + 1}'>
      <td><div id='win0divR_CLASS_NAME$${n}'>${name.replace(" no units", "")}</div></td>
      <td><span id='SSR_SS_ERD_VW_UNT_TAKEN$${n}'>${name.endsWith(" no units") ? "" : "1.00"}</span></td></tr>`
  );
  return `<form name='win0'><input type='hidden' name='ICSID' value='x'><table>${rows.join("")}</table><a id='DERIVED_REGFRM1_SSR_PB_SUBMIT'>Finish Enrolling</a></form>`;
}

function resultPage(icon: string, message: string): string {
  return `<PAGE id='SSR_SSENRL_ADD'><FIELD id='win0divPAGECONTAINER'><![CDATA[<table><tr id='trSSR_SS_ERD_ER$0_row1'>
    <td><div id='win0divR_CLASS_NAME$0'>${LECTURE}</div></td>
    <td><div id='win0divDERIVED_REGFRM1_SS_MESSAGE_LONG$0'>${message}</div></td><td><img alt='${icon}'></td></tr></table>]]></FIELD></PAGE>`;
}

const ONWARD =
  "document.location='https://caesar.ent.northwestern.edu/psc/csnu_1/EMPLOYEE/SA/c/SA_LEARNER_SERVICES.SSR_SSENRL_ADD.GBL?Page=X'";

// Answers with these pages and keeps what was sent.
function caesar(confirm: string, result: string): URLSearchParams[] {
  const sent: URLSearchParams[] = [];
  vi.mocked(fetchPeopleSoftGet).mockImplementation(async (url) => (url.includes("SSR_SSENRL_ADD") ? confirm : cartWith()));
  vi.mocked(fetchPeopleSoft).mockImplementation(async (_url, params) => {
    sent.push(params);
    return params.get("ICAction") === "DERIVED_REGFRM1_LINK_ADD_ENRL" ? ONWARD : result;
  });
  return sent;
}
const actions = (sent: URLSearchParams[]) => sent.map((params) => params.get("ICAction"));

describe("enrollFromCart", () => {
  it("ticks only the picked class, submits it, and reads that it went through", async () => {
    const message = "Success: This class has been added to your schedule.";
    const sent = caesar(confirmPage(LECTURE), resultPage("Success", message));
    expect(await enrollFromCart("5050", ["20900"])).toEqual({
      kind: "done",
      results: [{ label: "COMP_SCI 111-0-1 (20900)", answer: "enrolled", message }]
    });
    expect(actions(sent)).toEqual(["DERIVED_REGFRM1_LINK_ADD_ENRL", "DERIVED_REGFRM1_SSR_PB_SUBMIT"]);
    expect([sent[0]!.get("P_SELECT$chk$0"), sent[0]!.get("P_SELECT$chk$1")]).toEqual(["Y", "N"]);
  });

  it("accepts the discussion that comes with the picked lecture", async () => {
    const sent = caesar(confirmPage(LECTURE, "COMP_SCI 111-0-60<br> (20901) no units"), resultPage("Success", "Success"));
    expect(await enrollFromCart("5050", ["20900"])).toMatchObject({ kind: "done" });
    expect(actions(sent)).toHaveLength(2);
  });

  // Northwestern's registration guide: a waitlisted class gets the green check too.
  it("tells the waitlist from enrolled, and a full class from the waitlist", async () => {
    const answerTo = async (icon: string, message: string) => {
      caesar(confirmPage(LECTURE), resultPage(icon, message));
      const outcome = await enrollFromCart("5050", ["20900"]);
      return outcome.kind === "done" ? outcome.results[0]!.answer : outcome.kind;
    };
    expect(await answerTo("Success", "Message: Class 20900 is closed. Student placed on Wait List, position number 1.")).toBe("waitlisted");
    expect(await answerTo("Error", "Error: Class 20900 is full. If you choose to be placed on a wait list, select the Wait List option.")).toBe("refused");
  });

  it("submits nothing when CAESAR's confirm page lists another class", async () => {
    for (const confirm of [confirmPage(OTHER), confirmPage(LECTURE, OTHER), confirmPage(LECTURE, `${OTHER} no units`)]) {
      const sent = caesar(confirm, resultPage("Success", "Success"));
      expect(await enrollFromCart("5050", ["20900"])).toMatchObject({
        kind: "refused",
        message: expect.stringContaining("nothing was sent")
      });
      expect(actions(sent)).toEqual(["DERIVED_REGFRM1_LINK_ADD_ENRL"]);
    }
  });
});

it("saves a waitlisted class apart from the enrolled ones", async () => {
  const row = (n: number, name: string, icon: string) =>
    `<tr bufnum='${n}'><td><div id='win0divE_CLASS_NAME$${n}'>${name}</div></td><td><img alt='${icon}'></td></tr>`;
  const schedule = [
    row(0, "MATH 230-1-41<br> (30001)", "Enrolled"),
    row(1, "STAT 210-0-20<br> (30002)", "Waiting"),
    row(2, "CHEM 152-0-01<br> (30003)", "Dropped")
  ];
  vi.mocked(fetchPeopleSoftGet).mockResolvedValue(cartWith(`<table id='STDNT_ENRL_SSVW$scroll$0'>${schedule.join("")}</table>`));
  await loadCartRows("5050");
  expect(lookupBySignature("5050", "MATH", "230-1", "41-LEC")?.status).toBe("enrolled");
  expect(lookupBySignature("5050", "STAT", "210-0", "20-LEC")?.status).toBe("waitlisted");
  expect(lookupBySignature("5050", "CHEM", "152-0", "1-LEC")).toBeNull();
  expect(lookupBySignature("5050", "COMP_SCI", "111-0", "1-LEC")?.status).toBe("in-cart");
  expect(lookupBySignature("5050", "MATH", "218-MG-1", "01-TUT")?.status).toBe("in-cart");
});
