"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { inAppLinkTarget } from "@/utils/inAppLink";

// Buttons that leave the page from code (sign out) carry this attribute so they are guarded like links.
const LEAVING_BUTTON = "[data-leaves-page]";

// While `active`, leaving the page inside the app (a link, a marked button, the browser's Back) does not
// happen: `onLeaveAttempt` gets a `proceed` to call once leaving is fine. Closing or reloading the tab is
// not covered, browsers allow only their own prompt there. `goTo` is the page's own way out.
//
// Next has no way to hold Back, so while guarded the history gets a second entry for this same page.
// Back then only drops that entry: the page stays, and we decide.
export function usePageLeaveGuard(
  active: boolean,
  onLeaveAttempt: (proceed: () => void) => void
): { goTo: (href: string) => void } {
  const router = useRouter();
  const activeRef = useRef(active);
  const attemptRef = useRef(onLeaveAttempt);
  const hasExtraEntry = useRef(false);

  useEffect(() => {
    activeRef.current = active;
    attemptRef.current = onLeaveAttempt;
  });

  const addExtraEntry = useCallback((): void => {
    window.history.pushState(null, "", window.location.href);
    hasExtraEntry.current = true;
  }, []);

  useEffect(() => {
    if (active && !hasExtraEntry.current) addExtraEntry();
  }, [active, addExtraEntry]);

  const goTo = useCallback(
    (href: string): void => {
      activeRef.current = false;
      // The extra entry is replaced, so Back from the next page does not land on this one twice.
      if (hasExtraEntry.current) router.replace(href);
      else router.push(href);
      hasExtraEntry.current = false;
    },
    [router]
  );

  useEffect(() => {
    const onClick = (event: MouseEvent): void => {
      if (!activeRef.current) return;
      const href = inAppLinkTarget(event);
      const button = event.target instanceof Element ? event.target.closest<HTMLElement>(LEAVING_BUTTON) : null;
      if (!href && !button) return;
      // Capture phase on window: runs before React's own handlers, so nothing navigates yet.
      event.preventDefault();
      event.stopPropagation();
      attemptRef.current(() => {
        if (href) return goTo(href);
        activeRef.current = false;
        button?.click();
      });
    };
    const onBack = (): void => {
      if (!hasExtraEntry.current) return;
      hasExtraEntry.current = false;
      // Nothing to keep any more (the changes were undone): finish the Back the person asked for.
      if (!activeRef.current) return window.history.back();
      addExtraEntry();
      attemptRef.current(() => {
        activeRef.current = false;
        hasExtraEntry.current = false;
        window.history.go(-2);
      });
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onBack);
    };
  }, [goTo, addExtraEntry]);

  return { goTo };
}
