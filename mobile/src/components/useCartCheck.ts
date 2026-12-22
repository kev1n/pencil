import { useEffect, useReducer, useRef } from "react";
import { refreshCart, useCart } from "../data/caesar";

// What CAESAR says about one quarter's cart and enrolled classes: asked for
// the first time that quarter is shown, and again through `refresh`.
export function useCartCheck(termId: string | null, signedIn: boolean): {
  // When CAESAR last answered for this quarter; null when it never did.
  checkedAt: number | null;
  checking: boolean;
  refresh: () => Promise<void>;
} {
  const checkedAt = useCart()?.byTerm[termId ?? ""]?.refreshedAt || null;
  const running = useRef(new Map<string | null, Promise<void>>()).current;
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  function refresh(): Promise<void> {
    const asked = running.get(termId);
    if (asked) return asked;
    const job = refreshCart(termId).finally(() => {
      running.delete(termId);
      redraw();
    });
    running.set(termId, job);
    redraw();
    return job;
  }

  useEffect(() => {
    // Quietly: a quarter CAESAR has no cart for says why on Refresh.
    if (signedIn && termId && !checkedAt) refresh().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, termId]);

  return { checkedAt, checking: running.has(termId), refresh };
}
