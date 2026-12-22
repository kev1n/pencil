import {
  addSectionToCart,
  matchCaesarGroup,
  matchCaesarSection,
  normalizeSectionNumber,
  searchCaesarCatalog,
  type RelatedSectionOption
} from "../class-search/caesar-search";
import { askRelatedSection } from "../class-search/controllers/related-picker";
import { CaesarAuthRequiredError, isCaesarAuthRequiredError } from "../class-search/caesar-search/types";
import {
  withAuthRecovery,
  type AuthRecovery
} from "../class-search/auth-recovery";
import { bareCatalogNumber, formatCatalogForDisplay } from "../class-search/catalog-format";
import {
  getDataMapInfo,
  getTermCourses,
  refreshTermCourses,
  type PaperTermCourse,
  type PaperSection
} from "../class-search/paper-data";
import { parseInstructorNames } from "../ctec-links/helpers";
import type { LookupClassMessage, LookupClassResponse } from "../../../shared/messages";
import { isRetryablePeopleSoftTaskError, lookupClass, waitForPeopleSoftIdle } from "../../peoplesoft";
import { initCartCache, lookupBySignature } from "../../cart-cache";
import { withOwnSeats } from "../seats-notes/combined-section";
import { toSeatsNotesResult } from "../seats-notes/parser";
import {
  initStorage as initSeatsNotesStorage,
  knownClassNumber,
  readCachedEntry,
  rememberClassNumber,
  writeCachedEntry
} from "../seats-notes/storage";
import type { SeatsNotesSuccess } from "../seats-notes/types";
import { isFreshSeatCount } from "../seats-notes/urgency";
import type { CtecLinkParams } from "../ctec-links/types";
import { readPaperScheduleSnapshot } from "../paper-combos/data";
import { getActivePaperTermId, readActiveTermNameFromDom } from "./paper-active-term";

export type CartChipResult =
  | {
      ok: true;
      classNumber: string;
      sectionLabel: string;
      termId: string;
      // The discussion or lab that went into the cart with it, as "61-DIS".
      related?: string;
    }
  | {
      ok: false;
      error: string;
      // The student closed the discussion or lab picker.
      canceled?: boolean;
      alreadyInCart?: boolean;
      classNumber?: string;
      termId?: string;
      sectionLabel?: string;
    };

const INSTITUTION_DEFAULT = "NWUNV";

// What a button on Paper.nu stands for. A schedule card shows only the
// course, its title and the professor. The Section Info panel also names the
// exact section, and that decides whenever it is there: one professor can
// teach several sections of a course.
export type ChipSource = {
  params: CtecLinkParams;
  titleHint: string;
  section?: string;
};

type ResolvedSection = { termId: string; termName: string; section: PaperSection };

function resolveChip(source: ChipSource, refreshOnMiss = false): Promise<ResolvedSection> {
  return source.section
    ? resolvePanelSection(source.params, source.section, refreshOnMiss)
    : resolveScheduledChip(source.params, source.titleHint, refreshOnMiss);
}

// Find the section before contacting CAESAR. A sign-in retry keeps the
// original selection even if the user opens another term.
export async function addChipSectionToCart(
  authRecovery: AuthRecovery,
  source: ChipSource,
  onProgress?: (message: string) => void
): Promise<CartChipResult> {
  const { params } = source;
  try {
    onProgress?.("Loading paper.nu term data…");
    const { termId, termName, section } = await resolveChip(source, true);
    const result = await withAuthRecovery(
      authRecovery,
      isCaesarAuthRequiredError,
      () => addChipSectionToCartCore(params, termId, termName, section, onProgress)
    );
    if (result === null) {
      // User canceled the popup or it couldn't open — withAuthRecovery
      // already toasted; surface a clean error so the chip resets.
      return { ok: false, error: "CAESAR sign-in was canceled." };
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function addChipSectionToCartCore(
  params: CtecLinkParams,
  termId: string,
  termName: string,
  match: PaperSection,
  onProgress?: (message: string) => void
): Promise<CartChipResult> {
  onProgress?.(`Searching CAESAR for ${params.subject} ${params.catalogNumber}…`);
  const search = await searchCaesarCatalog({
    termId,
    institution: INSTITUTION_DEFAULT,
    subject: params.subject,
    bareCatalog: bareCatalogNumber(params.catalogNumber)
  });

  // Cross-listed sections can carry a different catalog from their parent course.
  const group = matchCaesarGroup(search.groups, match.number ?? match.catalog);
  const caesarSection = group
    ? matchCaesarSection(group, match.section, match.component)
    : null;
  if (!caesarSection) {
    return {
      ok: false,
      error: `CAESAR didn't return section ${match.section}-${match.component} for ${params.subject} ${params.catalogNumber} in ${termName}.`
    };
  }

  onProgress?.(`Adding #${caesarSection.classNumber}…`);
  let related = "";
  const result = await addSectionToCart({
    classNumber: caesarSection.classNumber,
    termId,
    institution: INSTITUTION_DEFAULT,
    subject: params.subject,
    bareCatalog: bareCatalogNumber(params.catalogNumber),
    pickRelated: async (options) => {
      const option =
        (await plannedRelated(options, match, termId)) ??
        (await askRelatedSection(`${params.subject} ${params.catalogNumber}`, options));
      related = option?.section ?? "";
      return option;
    }
  });

  if (result.ok) {
    return {
      ok: true,
      classNumber: result.classNumber,
      sectionLabel: result.sectionLabel,
      termId,
      related
    };
  }
  return {
    ok: false,
    error: result.error,
    canceled: result.canceled,
    alreadyInCart: result.alreadyInCart,
    classNumber: result.classNumber ?? caesarSection.classNumber,
    termId,
    sectionLabel: caesarSection.sectionLabel
  };
}

// The discussion or lab to take without asking: the one of this class on the
// student's schedule, or the only one there is, as long as it has seats.
async function plannedRelated(
  options: RelatedSectionOption[],
  lecture: PaperSection,
  termId: string
): Promise<RelatedSectionOption | null> {
  const schedule = await readPaperScheduleSnapshot();
  const scheduled = new Set(schedule?.termId === termId ? schedule.sectionIds : []);
  const labels = new Set(
    (await getTermCourses(termId))
      .flatMap((course) => course.sections)
      .filter((section) => section.course_id === lecture.course_id && scheduled.has(section.section_id))
      .map((section) => normalizeSectionNumber(`${section.section}-${section.component}`))
  );
  const planned = options.filter((option) => labels.has(normalizeSectionNumber(option.section)));
  const [only, ...others] = planned.length > 0 ? planned : options;
  return only?.status === "Open" && others.length === 0 ? only : null;
}

// The section Paper.nu's Section Info panel names, whether or not the class
// is on the schedule. Within a term a course has each section number once.
async function resolvePanelSection(
  params: CtecLinkParams,
  number: string,
  refreshOnMiss: boolean
): Promise<ResolvedSection> {
  const { termId, source } = await getActivePaperTermId(document);
  const termName = readActiveTermNameFromDom(document);
  if (source !== "dom" || !termName) {
    throw new Error("Couldn't tell which term Paper.nu is showing. Reload Paper.nu and try again.");
  }
  const wantCatalog = formatCatalogForDisplay(params.catalogNumber);
  const find = (courses: PaperTermCourse[]): PaperSection[] =>
    courses
      .flatMap((course) => course.sections)
      .filter(
        (section) =>
          section.subject === params.subject &&
          formatCatalogForDisplay(section.number ?? section.catalog) === wantCatalog &&
          section.section === number
      );
  let matches = find(await getTermCourses(termId));
  if (matches.length === 0 && refreshOnMiss) matches = find(await refreshTermCourses(termId));
  const [section] = matches;
  if (matches.length !== 1 || !section) {
    throw new Error(`Couldn't find section ${number} of ${params.subject} ${params.catalogNumber} in ${termName}.`);
  }
  return { termId, termName, section };
}

export type SavedClassDetails = { details: SeatsNotesSuccess; fetchedAt: number };
export type ChipClassDetails = ({ ok: true } & SavedClassDetails) | { ok: false; error: string };

// Set once the quiet ways back into CAESAR have failed, so that opening more
// classes does not try them over and over.
let signedOut = false;

// CAESAR's own page for the section a chip or panel stands for, in the term
// being planned: units, grading basis, seats, requirements, notes. A copy
// saved on an earlier visit goes to `onSaved` at once, and CAESAR is asked
// again because seats change by the minute. `asked` means the student pressed
// Refresh; otherwise a class with a saved copy never opens a sign-in page.
export async function loadChipClassDetails(
  authRecovery: AuthRecovery,
  source: ChipSource,
  { asked, onSaved }: { asked: boolean; onSaved(saved: SavedClassDetails): void }
): Promise<ChipClassDetails> {
  const { params } = source;
  try {
    const { termId, termName, section } = await resolveChip(source, true);
    const bare = bareCatalogNumber(params.catalogNumber);
    await Promise.all([initSeatsNotesStorage(), initCartCache()]);
    let classNumber =
      knownClassNumber(termId, section.section_id) ??
      lookupBySignature(termId, section.subject, section.number ?? section.catalog, `${section.section}-${section.component}`)?.entry.classNumber;
    const entry = classNumber ? readCachedEntry(classNumber) : null;
    const saved = entry?.result.ok && entry.result.facts
      ? { details: await withOwnSeats(entry.result, termId), fetchedAt: entry.fetchedAt }
      : null;
    if (saved && !asked && isFreshSeatCount(saved.fetchedAt)) return { ok: true, ...saved };
    if (saved) onSaved(saved);

    const load = async (): Promise<ChipClassDetails> => {
      // Finding the class number costs a catalog search, so it is remembered.
      if (!classNumber) {
        const search = await searchCaesarCatalog({ termId, institution: INSTITUTION_DEFAULT, subject: params.subject, bareCatalog: bare });
        const group = matchCaesarGroup(search.groups, section.number ?? section.catalog);
        classNumber = (group ? matchCaesarSection(group, section.section, section.component) : null)?.classNumber;
        if (!classNumber) throw new Error(`CAESAR didn't return this section in ${termName}.`);
        rememberClassNumber(termId, section.section_id, classNumber);
      }
      const response = await lookupInTurn({
        type: "lookup-class",
        classNumber,
        careerHint: Number.parseInt(bare, 10) >= 400 ? "TGS" : "UGRD",
        termId
      });
      if (!response.ok && response.signedOut) throw new CaesarAuthRequiredError();
      const result = toSeatsNotesResult(response);
      if (!result.ok) return { ok: false, error: result.error };
      const fetchedAt = Date.now();
      writeCachedEntry(classNumber, { result, fetchedAt });
      signedOut = false;
      return { ok: true, details: await withOwnSeats(result, termId), fetchedAt };
    };
    const quiet = saved !== null && !asked;
    const answer = quiet && signedOut
      ? await load().catch((error: unknown) => { if (isCaesarAuthRequiredError(error)) return null; throw error; })
      : await withAuthRecovery(authRecovery, isCaesarAuthRequiredError, load, { confirmBeforePopup: async () => !quiet });
    if (answer) return answer;
    signedOut = quiet;
    return { ok: false, error: quiet ? "You’re signed out of CAESAR. Refresh to sign in." : "CAESAR sign-in was canceled." };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// Pressing Add to cart or Register sets a class page that is loading aside.
// It is asked for again once CAESAR is free.
async function lookupInTurn(message: LookupClassMessage): Promise<LookupClassResponse> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await lookupClass(message, {
        priority: "background",
        owner: "paper-ctec-class-info",
        label: `Class details for ${message.classNumber}`
      });
    } catch (error) {
      if (!isRetryablePeopleSoftTaskError(error)) throw error;
      if (attempt === 4) throw new Error("CAESAR is busy. Try again.");
      await waitForPeopleSoftIdle();
    }
  }
}

export type ResolvedChipSection = {
  termId: string;
  subject: string;
  catalog: string;
  sectionLabel: string;
};

export async function resolveChipSection(source: ChipSource): Promise<ResolvedChipSection | null> {
  try {
    const { termId, section } = await resolveChip(source);
    return {
      termId,
      subject: section.subject,
      catalog: section.number ?? section.catalog,
      sectionLabel: `${section.section}-${section.component}`
    };
  } catch {
    return null;
  }
}

async function resolveScheduledChip(
  params: CtecLinkParams,
  titleHint: string,
  refreshOnMiss: boolean
): Promise<ResolvedSection> {
  // The saved schedule is shared across tabs. Verify that it belongs to
  // the term displayed in this tab before looking up any section.
  const activeTerm = readActiveTermNameFromDom(document);
  if (!activeTerm) {
    throw new Error("Couldn't verify the schedule's term. Open Search in Paper.nu and try again.");
  }
  const schedule = await readPaperScheduleSnapshot();
  if (!schedule) {
    throw new Error("Couldn't read the active paper.nu schedule. Reload Paper.nu and try again.");
  }
  const { termId, sectionIds } = schedule;
  const info = await getDataMapInfo(termId);
  const termName = info.terms[termId]?.name;
  if (!termName) {
    throw new Error("Paper.nu hasn't published course data for this schedule's term.");
  }
  if (activeTerm !== termName) {
    throw new Error("The saved schedule doesn't match this tab's term. Reload Paper.nu and try again.");
  }
  if (sectionIds.length === 0) {
    throw new Error("Paper.nu hasn't saved any sections for this schedule yet. Wait a moment and try again.");
  }

  const scheduled = new Set(sectionIds);
  let matches = matchingScheduledSections(await getTermCourses(termId), scheduled, params, titleHint);
  // Paper.nu may have loaded a newer catalog than Pencil has cached.
  // Refresh only on a user click and continue to require a unique match.
  if (matches.length === 0 && refreshOnMiss) {
    matches = matchingScheduledSections(await refreshTermCourses(termId), scheduled, params, titleHint);
  }
  if (readActiveTermNameFromDom(document) !== activeTerm) {
    throw new Error("Paper.nu is switching terms. Wait for the schedule to load and try again.");
  }
  const [section] = matches;
  if (matches.length !== 1 || !section) {
    throw new Error(`Couldn't tell which section of ${params.subject} ${params.catalogNumber} this is. Open the class and add it there.`);
  }
  return { termId, termName, section };
}

function matchingScheduledSections(
  courses: PaperTermCourse[],
  scheduled: ReadonlySet<string>,
  params: CtecLinkParams,
  titleHint: string
): PaperSection[] {
  const wantCatalog = formatCatalogForDisplay(params.catalogNumber);
  const wantTitle = normalizeTitle(titleHint);
  const matches = new Map<string, PaperSection>();
  for (const course of courses) {
    for (const section of course.sections) {
      if (!scheduled.has(section.section_id) || section.subject !== params.subject) continue;
      if (formatCatalogForDisplay(section.number ?? section.catalog) !== wantCatalog) continue;
      const title = section.topic ? `${section.topic} - ${section.title}` : section.title;
      if (normalizeTitle(title) !== wantTitle) continue;
      matches.set(section.section_id, section);
    }
  }

  const candidates = [...matches.values()];
  if (candidates.length <= 1) return candidates;

  // Instructor text can differ between Paper.nu's card ("Smith", or the full
  // name once Pencil has looked it up) and the cached catalog. Use it only to
  // disambiguate multiple saved sections, such as a lecture and its discussion.
  const want = parseInstructorNames(params.instructor);
  const withMatchingInstructor = candidates.filter((section) => {
    const names = parseInstructorNames((section.instructors ?? []).map((i) => i.name ?? "").join(","));
    return (
      names.length === want.length &&
      want.every(({ last, firstInitial }) =>
        names.some((name) => name.last === last && (!firstInitial || !name.firstInitial || name.firstInitial === firstInitial))
      )
    );
  });
  return withMatchingInstructor.length ? withMatchingInstructor : candidates;
}

function normalizeTitle(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}
