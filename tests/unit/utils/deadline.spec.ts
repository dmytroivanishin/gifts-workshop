import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createDeadline } from "@/utils/deadline";

describe("createDeadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("aborts when the time is up", () => {
    const deadline = createDeadline(1000);
    vi.advanceTimersByTime(999);
    expect(deadline.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("aborts with the parent, also when the parent has already aborted", () => {
    const parent = new AbortController();
    const deadline = createDeadline(1000, parent.signal);
    parent.abort();
    expect(deadline.signal.aborted).toBe(true);
    expect(createDeadline(1000, parent.signal).signal.aborted).toBe(true);
  });

  it("leaves no timer and no link to the parent once cleared", () => {
    const parent = new AbortController();
    const deadline = createDeadline(1000, parent.signal);
    deadline.clear();
    expect(vi.getTimerCount()).toBe(0);
    parent.abort();
    expect(deadline.signal.aborted).toBe(false);
  });
});
