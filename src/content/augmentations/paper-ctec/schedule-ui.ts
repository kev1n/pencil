import { html, render, type TemplateResult } from "lit-html";
import { CAESAR_CONNECTION_LABEL, CAESAR_CONNECTION_MESSAGE } from "../../peoplesoft/connection";

import { getOrCreatePreviewController } from "./analytics-preview";
import { PAPER_CTEC_CONFIG } from "./config";
import { WIDGET_CLASS } from "./constants";
import type { ModalDisplayData } from "./modal-data";
import type { PaperCtecWidgetData } from "./types";
import { createIcon, preventAndStop, type IconName } from "./ui-shared";
import {
  errorChip,
  globalChip,
  isRetryableCtecError,
  makeChip,
  metricChip,
  RETRY_CTEC_LABEL,
  RETRY_CTEC_TITLE
} from "./widget-chips";

export type AnalyticsPreviewSource = () => ModalDisplayData | null;

export const ACTIONS_ANCHOR_CLASS = `${WIDGET_CLASS}-actions-anchor`;
const ANALYTICS_BTN_CLASS = `${WIDGET_CLASS}-analytics-btn`;
const CART_BTN_CLASS = `${WIDGET_CLASS}-cart-btn`;

// Per-card UI state for the inline "+ Cart" button. Lives in the
// augmentation (passed in to attachCartAnchor) so the button can survive
// the card's continual re-renders and reflect mid-flight progress without
// flicker. `kind` drives label + style; the controller flips back to idle
// after a short delay on success.
export type CartAnchorState =
  | { kind: "idle" }
  | { kind: "adding"; message: string }
  | { kind: "success"; classNumber: string }
  | { kind: "already"; classNumber: string }
  // In the cart and Register was pressed once: the next press enrolls.
  | { kind: "confirm"; classNumber: string }
  | { kind: "enrolled"; classNumber: string }
  | { kind: "waitlisted"; classNumber: string }
  | { kind: "error"; message: string };

// Card-state renderers (idle / loading / data) for the per-class summary
// widget that paper.nu schedule cards inherit. Status-bar logic lives in
// status-bar-ui.ts and chip factories live in widget-chips.ts; this file
// just orchestrates which chips a given state should show, hands the
// composed template to lit-html for diffed re-render, and threads the
// "open analytics" button into the corner anchor.

export function renderIdle(
  widget: HTMLElement,
  onLoad: () => void,
  caesarUnreachable = false
): void {
  widget.title = caesarUnreachable
    ? CAESAR_CONNECTION_MESSAGE
    : "Load this class's CTEC ratings.";

  render(
    html`<div class=${`${WIDGET_CLASS}-summary`}>
      ${chipButton(
        caesarUnreachable ? CAESAR_CONNECTION_LABEL : "Load CTEC",
        caesarUnreachable ? `${CAESAR_CONNECTION_LABEL}. Retry CTEC` : "Load CTEC",
        onLoad
      )}
    </div>`,
    widget
  );

  attachAnalyticsAnchor(widget);
}

// Muted chip that acts on press. Paper.nu cards open on click, so the
// press is taken on pointerdown and the click swallowed.
function chipButton(
  label: string,
  ariaLabel: string,
  onPress: () => void
): TemplateResult {
  return html`<button
    type="button"
    class=${`${WIDGET_CLASS}-chip is-muted ${WIDGET_CLASS}-chip-button`}
    aria-label=${ariaLabel}
    @pointerdown=${(event: Event) => {
      preventAndStop(event);
      onPress();
    }}
    @click=${preventAndStop}
    @keydown=${(event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      preventAndStop(event);
      onPress();
    }}
  ><span class=${`${WIDGET_CLASS}-chip-button-label`}>${label}</span></button>`;
}

export function renderLoading(
  widget: HTMLElement,
  message = "Loading CTEC",
  onOpenAnalytics?: () => void
): void {
  widget.title = "Loading CTEC ratings for this class.";

  render(
    html`<div class=${`${WIDGET_CLASS}-summary`}>
      <span
        class=${`${WIDGET_CLASS}-spinner`}
        role="status"
        aria-label="Loading CTEC"
      ></span>
      ${makeChip("spark", message, "is-muted")}
    </div>`,
    widget
  );

  attachAnalyticsAnchor(widget, onOpenAnalytics);
}

export function renderWidget(
  widget: HTMLElement,
  data: PaperCtecWidgetData,
  onOpenAnalytics?: () => void,
  getPreviewData?: AnalyticsPreviewSource,
  onRetry?: () => void
): void {
  // Title is updated via direct DOM (lit-html targets the widget's children;
  // the host's title attribute is independent).
  if (data.state === "error") {
    widget.title =
      onRetry && isRetryableCtecError(data.message) ? RETRY_CTEC_TITLE : data.message;
  } else {
    widget.removeAttribute("title");
  }

  // chips list is captured before render so we can pass it through to the
  // analytics-preview hover wiring after lit-html plants the DOM.
  const summary = buildWidgetSummary(data, onRetry);

  render(
    html`<div class=${`${WIDGET_CLASS}-summary`}>${summary}</div>`,
    widget
  );

  attachAnalyticsAnchor(widget, onOpenAnalytics);

  if (data.state === "found" && getPreviewData) {
    const chipNodes = Array.from(
      widget.querySelectorAll<HTMLElement>(
        `:scope > .${WIDGET_CLASS}-summary > .${WIDGET_CLASS}-chip`
      )
    );
    if (chipNodes.length > 0) {
      attachPreviewToChips(widget, chipNodes, getPreviewData, onOpenAnalytics);
    }
  }
}

// Computes the inner summary template for `renderWidget`. Pulled out so
// the chip set is easy to follow without weaving render() ergonomics
// through the data-state branches.
function buildWidgetSummary(
  data: PaperCtecWidgetData,
  onRetry?: () => void
): TemplateResult | TemplateResult[] {
  if (data.state === "not-found") {
    return makeChip("spark", "No CTEC", "is-muted");
  }

  if (data.state === "no-access") {
    return makeChip(
      "lock",
      "No CTEC access",
      "is-muted",
      "Northwestern hasn't given this NetID access to CTECs."
    );
  }

  if (data.state === "error") {
    if (onRetry && isRetryableCtecError(data.message)) {
      return chipButton(RETRY_CTEC_LABEL, "CTEC unavailable. Retry CTEC", onRetry);
    }
    return errorChip(data.message);
  }

  const { aggregate } = data;
  const gbl = globalChip(aggregate);
  const hrs = metricChip("Hrs", "Hours", aggregate.metrics.hours, aggregate, "hours");
  const chips = [gbl, hrs].filter(
    (chip): chip is TemplateResult => chip !== null
  );

  if (chips.length === 0) {
    const fallbackChips = [
      metricChip("Challenge", "Challenge", aggregate.metrics.challenging, aggregate, "rating"),
      metricChip("Interest", "Interest", aggregate.metrics.stimulating, aggregate, "rating")
    ].filter((chip): chip is TemplateResult => chip !== null);

    if (fallbackChips.length > 0) return fallbackChips;

    return makeChip(
      "spark",
      "See analytics",
      "is-muted",
      "This class has CTEC reports, but none with a rating or hours to show here. Open Analytics for the rest."
    );
  }

  return chips;
}

function attachPreviewToChips(
  widget: HTMLElement,
  chips: HTMLElement[],
  getPreviewData: AnalyticsPreviewSource,
  onOpenAnalytics?: () => void
): void {
  const card = widget.closest<HTMLElement>(
    PAPER_CTEC_CONFIG.selectors.scheduleCard
  );
  if (!card) return;
  const controller = getOrCreatePreviewController(card);
  controller.refreshData(getPreviewData, onOpenAnalytics);
  for (const chip of chips) {
    controller.attachTrigger(chip);
  }
}

export { hideStatusBar, renderStatusBar } from "./status-bar-ui";

// Both action buttons (cart + analytics) live inside a single right-anchored
// wrapper so they always sit flush against the card's right edge — using a
// fixed pixel offset would collide on narrow cards (short timeslots) and
// overlap each other once labels expand on hover. The wrapper is mounted as
// a direct child of the outer schedule card so it escapes the dense-card
// `overflow: hidden`.
function getOrCreateActionsAnchor(card: HTMLElement): HTMLElement {
  let anchor = card.querySelector<HTMLElement>(
    `:scope > .${ACTIONS_ANCHOR_CLASS}`
  );
  if (!anchor) {
    anchor = card.ownerDocument.createElement("div");
    anchor.className = ACTIONS_ANCHOR_CLASS;
    card.appendChild(anchor);
  }
  return anchor;
}

// Adds (or refreshes) a "+ Cart" button next to the analytics button on
// the schedule card. Always present — independent of CTEC fetch state —
// because the user might want to add to cart without ever loading CTECs.
// State-driven icon/label/style: idle → adding → success/already/error.
//
// Idempotent on the state signature: paper.nu remounts schedule cards on
// every drag, scroll, etc., so the augmentation runner re-invokes us many
// times per second. Recreating the button each time would tear down the
// browser's :hover state mid-transition (label collapses again the moment
// the cursor enters), so we dedup on a signature derived from `state`.
// The latest onClick is stashed on the existing button so it stays current.
export function attachCartAnchor(
  widget: HTMLElement,
  state: CartAnchorState,
  onClick: () => void
): void {
  const card = widget.closest<HTMLElement>(
    PAPER_CTEC_CONFIG.selectors.scheduleCard
  );
  if (!card) return;

  const anchor = getOrCreateActionsAnchor(card);
  const signature = buildCartSignature(state);
  const existing = anchor.querySelector<HTMLElement>(`:scope > .${CART_BTN_CLASS}`);
  if (existing && existing.dataset.bcCartSig === signature) {
    (existing as HTMLButtonElement & { __bcCartClick?: () => void }).__bcCartClick =
      onClick;
    return;
  }
  existing?.remove();

  const button = makeCartButton(state, onClick);
  button.dataset.bcCartSig = signature;
  // Cart goes first so it ends up on the left of analytics in DOM order.
  anchor.prepend(button);
}

function buildCartSignature(state: CartAnchorState): string {
  if (state.kind === "adding") return `adding|${state.message}`;
  if (state.kind === "success") return `success|${state.classNumber}`;
  if (state.kind === "already") return `already|${state.classNumber}`;
  if (state.kind === "confirm") return `confirm|${state.classNumber}`;
  if (state.kind === "enrolled") return `enrolled|${state.classNumber}`;
  if (state.kind === "waitlisted") return `waitlisted|${state.classNumber}`;
  if (state.kind === "error") return `error|${state.message}`;
  return "idle";
}

function makeCartButton(
  state: CartAnchorState,
  onClick: () => void
): HTMLElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = CART_BTN_CLASS;

  let icon: IconName = "plus";
  let label = "Add to cart";
  let title = "Add this section to your CAESAR shopping cart.";
  let disabled = false;
  let stateAttr: string | null = null;

  if (state.kind === "adding") {
    icon = "plus";
    label = state.message || "Adding…";
    title = state.message;
    disabled = true;
    stateAttr = "loading";
  } else if (state.kind === "success") {
    // Once a class is in the cart, its button registers for it.
    icon = "check";
    label = "Register";
    title = "Added to your CAESAR shopping cart. Press to register for this class.";
    stateAttr = "in-cart";
  } else if (state.kind === "already") {
    icon = "check";
    label = "Register";
    title = "In your CAESAR shopping cart. Press to register for this class.";
    stateAttr = "in-cart";
  } else if (state.kind === "confirm") {
    icon = "check";
    label = "Confirm: enroll me";
    title = "Press again to enroll in this class through CAESAR.";
    stateAttr = "confirm";
  } else if (state.kind === "enrolled") {
    icon = "checkbox";
    label = "Enrolled";
    title = "You're enrolled in this class.";
    disabled = true;
    stateAttr = "enrolled";
  } else if (state.kind === "waitlisted") {
    icon = "clock";
    label = "On the waitlist";
    title = "You're on the waitlist for this class.";
    disabled = true;
  } else if (state.kind === "error") {
    icon = "alert";
    label = "Retry";
    title = state.message;
    stateAttr = "error";
  }

  if (stateAttr) button.dataset.cartState = stateAttr;
  button.title = title;
  button.disabled = disabled;
  button.setAttribute("aria-label", title);

  button.append(createIcon(icon));
  const labelEl = document.createElement("span");
  labelEl.className = `${WIDGET_CLASS}-cart-btn-label`;
  labelEl.textContent = label;
  button.append(labelEl);

  const buttonRef = button as HTMLButtonElement & { __bcCartClick?: () => void };
  buttonRef.__bcCartClick = onClick;

  const trigger = (event: Event) => {
    preventAndStop(event);
    if (button.disabled) return;
    buttonRef.__bcCartClick?.();
  };
  button.addEventListener("pointerdown", trigger);
  button.addEventListener("click", preventAndStop);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    trigger(event);
  });

  return button;
}

function attachAnalyticsAnchor(
  widget: HTMLElement,
  onOpenAnalytics?: () => void
): void {
  const card = widget.closest<HTMLElement>(
    PAPER_CTEC_CONFIG.selectors.scheduleCard
  );
  if (!card) return;

  const anchor = getOrCreateActionsAnchor(card);
  const existing = anchor.querySelector<HTMLElement>(
    `:scope > .${ANALYTICS_BTN_CLASS}`
  );

  if (!onOpenAnalytics) {
    existing?.remove();
    // No analytics callback — drop the wrapper if cart was also missing so
    // we don't leave an empty positioned element behind.
    if (!anchor.querySelector(`:scope > .${CART_BTN_CLASS}`)) anchor.remove();
    return;
  }

  // Idempotent on existence: paper.nu remounts schedule cards on every
  // drag/scroll, and the augmentation runner re-invokes us many times per
  // second. Recreating the button each time would tear down the browser's
  // :hover state mid-transition (label collapses again the moment the
  // cursor enters), defeating the icon-pill → icon+label expand. Keep the
  // existing button and just refresh its click handler. Mirrors the
  // signature-dedupe pattern used by attachCartAnchor.
  if (existing) {
    (existing as HTMLButtonElement & { __bcAnalyticsClick?: () => void })
      .__bcAnalyticsClick = onOpenAnalytics;
    return;
  }

  const button = makeAnalyticsButton(onOpenAnalytics);
  anchor.appendChild(button);
}

function makeAnalyticsButton(onClick: () => void): HTMLElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = ANALYTICS_BTN_CLASS;
  button.title = "Open CTEC analytics for this class.";
  button.setAttribute("aria-label", "Open CTEC analytics");
  button.append(createIcon("chart"));
  const labelEl = document.createElement("span");
  labelEl.className = `${WIDGET_CLASS}-analytics-btn-label`;
  labelEl.textContent = "Analytics";
  button.append(labelEl);

  const buttonRef = button as HTMLButtonElement & {
    __bcAnalyticsClick?: () => void;
  };
  buttonRef.__bcAnalyticsClick = onClick;

  const trigger = (event: Event) => {
    preventAndStop(event);
    buttonRef.__bcAnalyticsClick?.();
  };
  button.addEventListener("pointerdown", trigger);
  button.addEventListener("click", preventAndStop);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    trigger(event);
  });

  return button;
}


// (Previously this file exported `buildWidgetSignature` for the
// hand-rolled idempotent-render pattern. lit-html now does that diffing
// internally from the template structure + bound values, so the helper
// was deleted along with the dataset.bcPaperCtecSignature dance.)
