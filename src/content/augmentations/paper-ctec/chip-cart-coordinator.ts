// Coordinator for the per-chip "+ Cart" sub-machine on paper.nu schedule
// cards. Owns:
//   - cartStates / cartInFlight / cartResetTimers / chipSections maps
//   - the cart-cache subscription lifecycle (start/stop)
//   - the optimistic-write path into cart-cache
//
// Extracted from PaperCtecAugmentation (Wave 6a). The augmentation hands
// the coordinator a chip key + identity (params, titleHint) and the
// coordinator drives the rest. The prior synthesized-target hack — which
// wrapped an AnalyticsModalSource into a fake PaperCtecTarget with
// `card: document.body, widget: document.body` — is gone: the coordinator
// never needed those DOM refs in the first place.
//
// The augmentation supplies an `attachToWidgets(key, state, onClick)`
// callback so the coordinator can re-render whichever live widget(s)
// currently represent a key (paper.nu remounts cards on every drag/scroll).
//
// Cart-cache reads/writes flow through injected deps so this file stays
// fully testable in jsdom without chrome.storage.

import type { CartAnchorState } from "./schedule-ui";
import type { CartChipResult, ChipSource, ResolvedChipSection } from "./cart-flow";
import type { CartEntry, CartLookupHit } from "../../cart-cache";
import { isDoubleClick } from "../../enroll/flow";
import type { EnrollSaid } from "../../enroll/register-button";

const CART_URL =
  "https://caesar.ent.northwestern.edu/psc/csnu/EMPLOYEE/SA/c/SA_LEARNER_SERVICES.SSR_SSENRL_CART.GBL?Page=SSR_SSENRL_CART&Action=A";
const CART_SUCCESS_RESET_MS = 10_000;
// How long "Confirm: enroll me" waits for the second press.
const CONFIRM_MS = 6000;
// A card names no section, so after the student swaps one section for another
// of the same professor it looks the same. What a card stands for is looked up
// again after this long, and whenever its button is about to enroll.
const REVALIDATE_MS = 5000;

export type ChipIdentity = ChipSource & { key: string };

export type ToastTone = "info" | "warn" | "success" | "error";

export type ToastOptions = {
  tone?: ToastTone;
  durationMs?: number;
  action?: { label: string; run: () => void };
};

export type ChipCartCoordinatorDeps = {
  /**
   * PS credit pool gate. tryConsume → returns whether the call may
   * proceed; format → returns the soft warning string for the success
   * toast (or null when above threshold); formatLimitReached → the toast
   * text shown when the gate blocks.
   */
  psCreditPool: {
    tryConsume(owner?: string): { allowed: boolean; waitMs: number };
    format(): string | null;
    formatLimitReached(waitMs: number): string;
  };
  showToast(message: string, options?: ToastOptions): void;
  /** Cart-flow execution (search → select → next chain). */
  addChipSectionToCart(
    chip: ChipSource,
    onProgress: (message: string) => void
  ): Promise<CartChipResult>;
  /** Lazy chip → (termId, subject, catalog, sectionLabel). */
  resolveChipSection(chip: ChipSource): Promise<ResolvedChipSection | null>;
  /** Cart-cache lookup by canonical signature. */
  lookupBySignature(
    termId: string,
    subject: string,
    catalog: string,
    sectionLabel: string
  ): CartLookupHit | null;
  /**
   * Enrolls in one cart class. Null when a sign-in was started instead;
   * throws when the request failed and may still have gone through.
   */
  enrollClass(termId: string, classNumber: string): Promise<EnrollSaid | null>;
  /** What to say when `enrollClass` threw. */
  enrollFailureText(error: unknown): string;
  /** Cart-cache optimistic write. */
  recordOptimisticAdd(termId: string, entry: CartEntry): void;
  /** Cart-cache subscribe → returns unsubscribe. */
  subscribeCartCache(listener: () => void): () => void;
  /** Re-render all live chip widgets that match `key`. */
  attachToWidgets(
    key: string,
    state: CartAnchorState,
    onClick: () => void
  ): void;
};

export interface ChipCartCoordinator {
  /** Wire the cart-cache subscription. Idempotent. */
  start(): void;
  /** Tear everything down: timers, maps, subscription. */
  stop(): void;
  /**
   * Probe the cart cache for this chip and apply any in-cart/enrolled
   * state to the chip. No-op if nothing matches.
   */
  seedCartStateFromCache(chip: ChipIdentity): Promise<void>;
  /** Drives a full cart-add flow for the chip. */
  kickChipCart(chip: ChipIdentity): void;
  /**
   * The cart state of the class the Section Info panel shows, and the press
   * that moves it on: add to cart, then register. The panel's class and its
   * card, if it has one, each keep their own state; the cart cache tells one
   * what the other did.
   */
  actionFor(chip: ChipIdentity): { state: CartAnchorState; kick(): void };
  /** Lookup the current state for a key (for repainting from outside). */
  getState(key: string): CartAnchorState | undefined;
  /** Snapshot for tests. */
  hasInFlight(key: string): boolean;
  /**
   * Schedule a delayed flip back to idle. Not currently called by the
   * augmentation (success/already states stick until cache changes), but
   * preserved on the interface so future flows can reuse the timer.
   */
  scheduleCartReset(key: string): void;
  /** Cancel a pending cart-reset timer. */
  clearCartResetTimer(key: string): void;
}

export function createChipCartCoordinator(
  deps: ChipCartCoordinatorDeps
): ChipCartCoordinator {
  // Per-card "+ Cart" button state. Persists across the framework's
  // per-mutation re-renders so the user sees mid-flight progress and the
  // success/error result. Errors stay sticky; cache-derived in-cart /
  // enrolled states stick until the cache itself changes.
  const cartStates = new Map<string, CartAnchorState>();
  const cartInFlight = new Set<string>();
  const cartResetTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Per-chip resolved section (memoized so we don't walk paper.nu's term data
  // every time run() fires on a paper.nu DOM mutation).
  type Lookup = { at: number; section: Promise<ResolvedChipSection | null> };
  const chipSections = new Map<string, Lookup>();
  // The chip identity bundle for each key — needed so onCartCacheChanged
  // can re-issue applyCartCacheToChip against the current widget(s).
  const identities = new Map<string, ChipIdentity>();
  const confirmTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const recheckTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Goes up when everything known here is dropped (Paper.nu changed quarter).
  let round = 0;
  const armedAt = new Map<string, number>();

  let unsubscribe: (() => void) | null = null;

  function rememberIdentity(chip: ChipIdentity): void {
    identities.set(chip.key, chip);
  }

  function clearCartResetTimer(key: string): void {
    const existing = cartResetTimers.get(key);
    if (existing) clearTimeout(existing);
    cartResetTimers.delete(key);
  }

  function scheduleCartReset(key: string): void {
    clearCartResetTimer(key);
    const timer = setTimeout(() => {
      cartResetTimers.delete(key);
      cartStates.delete(key);
      const chip = identities.get(key);
      if (!chip) return;
      deps.attachToWidgets(key, { kind: "idle" }, () => kickChipCart(chip));
    }, CART_SUCCESS_RESET_MS);
    cartResetTimers.set(key, timer);
  }

  function repaintChip(key: string): void {
    const state = cartStates.get(key) ?? { kind: "idle" as const };
    const chip = identities.get(key);
    if (!chip) return;
    deps.attachToWidgets(key, state, () => kickChipCart(chip));
  }

  function setCartState(key: string, state: CartAnchorState): void {
    cartStates.set(key, state);
    repaintChip(key);
  }

  function cartHit(resolved: ResolvedChipSection | null): CartLookupHit | null {
    return resolved && deps.lookupBySignature(resolved.termId, resolved.subject, resolved.catalog, resolved.sectionLabel);
  }

  // An add or a registration under way. If Paper.nu changes quarter before it
  // ends, it only reports: the same key stands for another class by then.
  function begin(key: string, message: string) {
    const started = round;
    const current = (): boolean => started === round;
    cartInFlight.add(key);
    setCartState(key, { kind: "adding", message });
    return {
      current,
      // Null puts the button back as if it had not been pressed.
      show(state: CartAnchorState | null): void {
        if (!current()) return;
        if (state) cartStates.set(key, state);
        else cartStates.delete(key);
        repaintChip(key);
      },
      end(): void {
        if (current()) cartInFlight.delete(key);
      }
    };
  }

  function applyCartCacheToChip(key: string, resolved: ResolvedChipSection | null): void {
    const local = cartStates.get(key);
    // Don't trample mid-flight or error states — they reflect the user's
    // most recent intent. Cache updates can only override idle/cache-sourced
    // states (success/already/enrolled/waitlisted).
    if (
      local &&
      local.kind !== "success" &&
      local.kind !== "already" &&
      local.kind !== "enrolled" &&
      local.kind !== "waitlisted"
    ) {
      return;
    }
    const hit = cartHit(resolved);
    if (!hit) {
      // Cache used to have it but the latest reconcile dropped it. Roll
      // back to idle.
      if (local) {
        cartStates.delete(key);
        repaintChip(key);
      }
      return;
    }
    const next: CartAnchorState = {
      kind: hit.status === "in-cart" ? "already" : hit.status,
      classNumber: hit.entry.classNumber
    };
    if (
      local &&
      local.kind === next.kind &&
      "classNumber" in local &&
      local.classNumber === next.classNumber
    ) {
      return;
    }
    cartStates.set(key, next);
    repaintChip(key);
  }

  function lookUp(chip: ChipIdentity): Lookup {
    const lookup: Lookup = { at: Date.now(), section: deps.resolveChipSection(chip) };
    chipSections.set(chip.key, lookup);
    return lookup;
  }

  // An answer that comes in after the chip was looked up again, or after
  // Paper.nu changed quarter, is about another class and is dropped.
  async function showCartState(key: string, lookup: Lookup): Promise<void> {
    const resolved = await lookup.section;
    if (chipSections.get(key) === lookup) applyCartCacheToChip(key, resolved);
  }

  async function seedCartStateFromCache(chip: ChipIdentity): Promise<void> {
    rememberIdentity(chip);
    const known = chipSections.get(chip.key);
    const current = known && (chip.section || Date.now() - known.at < REVALIDATE_MS);
    // The card may have changed since, with nothing else on the page to ask again.
    if (current && !chip.section && !recheckTimers.has(chip.key)) {
      recheckTimers.set(
        chip.key,
        setTimeout(() => {
          recheckTimers.delete(chip.key);
          void showCartState(chip.key, lookUp(chip));
        }, REVALIDATE_MS)
      );
    }
    await showCartState(chip.key, current ? known : lookUp(chip));
  }

  function recordCartAdd(classNumber: string, section: ResolvedChipSection): void {
    deps.recordOptimisticAdd(section.termId, {
      classNumber,
      subject: section.subject,
      catalog: section.catalog,
      sectionLabel: section.sectionLabel,
      capturedAt: Date.now()
    });
  }

  function actionFor(chip: ChipIdentity): { state: CartAnchorState; kick(): void } {
    // First time it is asked about: find out whether it is in the cart.
    if (!chipSections.has(chip.key)) void seedCartStateFromCache(chip);
    return { state: cartStates.get(chip.key) ?? { kind: "idle" }, kick: () => kickChipCart(chip) };
  }

  // The button of a class that is in the cart: the first press asks, the
  // second enrolls.
  function kickRegister(chip: ChipIdentity, classNumber: string, confirmed: boolean): void {
    const key = chip.key;
    const inCart: CartAnchorState = { kind: "already", classNumber };
    if (!confirmed) {
      armedAt.set(key, Date.now());
      setCartState(key, { kind: "confirm", classNumber });
      clearTimeout(confirmTimers.get(key));
      confirmTimers.set(
        key,
        setTimeout(() => {
          if (cartStates.get(key)?.kind === "confirm") setCartState(key, inCart);
        }, CONFIRM_MS)
      );
      return;
    }
    if (isDoubleClick(armedAt.get(key) ?? 0)) return;
    clearTimeout(confirmTimers.get(key));
    const press = begin(key, "Enrolling…");
    void (async () => {
      try {
        // Only ever the class the button stands for at this moment.
        const section = await lookUp(chip).section;
        const hit = cartHit(section);
        if (!section || hit?.status !== "in-cart" || hit.entry.classNumber !== classNumber) {
          deps.showToast("This class isn’t in your CAESAR cart, so nothing was sent.", { tone: "warn", durationMs: 8000 });
          press.show(null);
          press.end();
          if (press.current()) applyCartCacheToChip(key, section);
          return;
        }
        const said = await deps.enrollClass(section.termId, classNumber);
        if (said) deps.showToast(said.message, { tone: said.tone, durationMs: 8000 });
        press.show(!said || said.answer === "refused" ? inCart : { kind: said.answer, classNumber });
      } catch (error: unknown) {
        // The request may have gone through: say so instead of guessing.
        deps.showToast(deps.enrollFailureText(error), { tone: "error", durationMs: 8000 });
        press.show(inCart);
      }
      press.end();
    })();
  }

  function kickChipCart(chip: ChipIdentity): void {
    rememberIdentity(chip);
    const key = chip.key;
    if (cartInFlight.has(key)) return;
    const current = cartStates.get(key);
    if (current?.kind === "already" || current?.kind === "success" || current?.kind === "confirm") {
      kickRegister(chip, current.classNumber, current.kind === "confirm");
      return;
    }

    // Chip cart-add fires a CAESAR catalog search + multi-step cart chain.
    // Pull from the same seats-notes credit pool that gates class-search /
    // CAESAR cart so a user can't burn through the cap by spamming chip
    // adds on paper.nu.
    const credit = deps.psCreditPool.tryConsume("paper-ctec-chip-cart");
    if (!credit.allowed) {
      deps.showToast(deps.psCreditPool.formatLimitReached(credit.waitMs), {
        tone: "warn",
        durationMs: 6000
      });
      return;
    }

    clearCartResetTimer(key);
    const press = begin(key, "Looking up section…");

    void (async () => {
      const result = await deps.addChipSectionToCart(chip, (message) => press.show({ kind: "adding", message }));
      if (press.current() && result.section) {
        chipSections.set(key, { at: Date.now(), section: Promise.resolve(result.section) });
      }

      if (result.ok) {
        press.show({
          kind: "success",
          classNumber: result.classNumber
        });
        recordCartAdd(result.classNumber, result.section);
        const warning = deps.psCreditPool.format();
        const suffix = warning ? ` ${warning}.` : "";
        const related = result.related ? ` with ${result.related}` : "";
        deps.showToast(
          `Added ${chip.params.subject} ${chip.params.catalogNumber} ${result.section.sectionLabel}${related} (#${result.classNumber}) to your CAESAR shopping cart.${suffix}`,
          {
            tone: "success",
            durationMs: 6000,
            action: { label: "View cart", run: () => window.open(CART_URL, "_blank") }
          }
        );
      } else if (result.alreadyInCart && result.classNumber && result.section) {
        press.show({
          kind: "already",
          classNumber: result.classNumber
        });
        recordCartAdd(result.classNumber, result.section);
        const warning = deps.psCreditPool.format();
        const suffix = warning ? ` ${warning}.` : "";
        deps.showToast(
          `${chip.params.subject} ${chip.params.catalogNumber} #${result.classNumber} is already in your CAESAR shopping cart.${suffix}`,
          {
            tone: "info",
            durationMs: 5000,
            action: { label: "View cart", run: () => window.open(CART_URL, "_blank") }
          }
        );
      } else if (result.canceled) {
        press.show(null);
      } else {
        press.show({ kind: "error", message: result.error });
        deps.showToast(`Couldn't add to cart: ${result.error}`, {
          tone: "error",
          durationMs: 7000
        });
      }

      press.end();
    })();
  }

  function onCartCacheChanged(): void {
    for (const [key, lookup] of chipSections) void showCartState(key, lookup);
  }

  return {
    start(): void {
      if (unsubscribe) return;
      unsubscribe = deps.subscribeCartCache(() => onCartCacheChanged());
    },
    stop(): void {
      round += 1;
      unsubscribe?.();
      unsubscribe = null;
      for (const timer of cartResetTimers.values()) clearTimeout(timer);
      cartResetTimers.clear();
      for (const timer of confirmTimers.values()) clearTimeout(timer);
      confirmTimers.clear();
      for (const timer of recheckTimers.values()) clearTimeout(timer);
      recheckTimers.clear();
      armedAt.clear();
      cartStates.clear();
      cartInFlight.clear();
      chipSections.clear();
      identities.clear();
    },
    seedCartStateFromCache,
    kickChipCart,
    actionFor,
    getState(key: string): CartAnchorState | undefined {
      return cartStates.get(key);
    },
    hasInFlight(key: string): boolean {
      return cartInFlight.has(key);
    },
    scheduleCartReset,
    clearCartResetTimer
  };
}

// Re-export the reset interval for tests.
export const __CART_SUCCESS_RESET_MS = CART_SUCCESS_RESET_MS;
