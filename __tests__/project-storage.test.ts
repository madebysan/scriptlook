import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearProject, loadProject, saveProject } from "@/lib/reports";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retains the previous save on quota failure and retries the latest draft", () => {
  const first = { title: "Previous", documents: [], createdAt: "2026-01-01" };
  const edited = { ...first, title: "New" };
  saveProject(first);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  expect(saveProject(edited)).toBe(false);
  expect(loadProject()?.title).toBe(first.title);
  write.mockRestore();
  expect(saveProject(edited)).toBe(true);
  expect(loadProject()?.title).toBe(edited.title);
});

it("reports a blocked reset instead of claiming the project was cleared", () => {
  vi.spyOn(localStorage, "removeItem").mockImplementation(() => { throw Error("blocked"); });
  expect(clearProject()).toBe(false);
});
