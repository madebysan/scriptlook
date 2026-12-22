import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseSceneBreakdown,
  removeSceneFromMarkdown,
  replaceSceneInMarkdown,
} from "@/components/viewers/scene-breakdown-viewer";
import { WizardShell } from "@/components/wizard/wizard-shell";
import { ApiKeysProvider } from "@/lib/api-keys-context";
import { PROJECT_KEY, type SavedProject } from "@/lib/reports";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

type Call = { url: string; body: Record<string, unknown>; resolve: (response: Response) => void };

let calls: Call[] = [];
let root: Root;
const alerts: string[] = [];

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const failed = (status: number) => new Response(JSON.stringify({ error: "x" }), { status });

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function reply(call: Call, response: Response) {
  await act(async () => {
    call.resolve(response);
    await vi.advanceTimersByTimeAsync(20);
  });
}

const callsTo = (path: string) => calls.filter((call) => call.url === path);

function saved(): SavedProject {
  return JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "null");
}

const savedDoc = (slug: string) =>
  saved().documents.find((doc) => doc.slug === slug)?.content ?? "";

function buttons(match: RegExp): HTMLButtonElement[] {
  return [...document.querySelectorAll("button")].filter(
    (button) => match.test((button.textContent ?? "").trim()) || match.test(button.title),
  );
}

async function click(match: RegExp, index = 0) {
  const button = buttons(match).at(index);
  if (!button) throw new Error(`No button matches ${match}`);
  await act(async () => { button.click(); });
}

async function openTab(key: string) {
  const tab = document.querySelector<HTMLElement>(`[data-report-tab="${key}"]`);
  if (!tab) throw new Error(`No tab ${key}`);
  await act(async () => { tab.click(); });
}

async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submitForm() {
  const form = [...document.querySelectorAll("form")].at(-1);
  if (!form) throw new Error("No form is open");
  await act(async () => { form.requestSubmit(); });
  await wait(20);
}

async function editText(title: RegExp, value: string) {
  await click(title);
  const field = document.querySelector("textarea");
  if (!field) throw new Error("No editor opened");
  await type(field, value);
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
  });
}

async function generateMissingImages() {
  await click(/^More options$/);
  await click(/^Generate missing images$/);
  await submitForm();
}

async function startOver() {
  await click(/^Clear this project$/);
  await click(/^Start over$/);
}

async function openWorkspace({ strict = false } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const app = <ApiKeysProvider><WizardShell /></ApiKeysProvider>;
  await act(async () => { root.render(strict ? <StrictMode>{app}</StrictMode> : app); });
}

async function leaveWorkspace() {
  await act(async () => { root.unmount(); });
}

const screenplay = (title: string) =>
  JSON.stringify({
    title,
    genre: ["Drama"],
    tone: "cold",
    total_pages: 5,
    themes: [],
    characters: ["MARA", "JOE", "ANA"].map((name) => ({ name, description: "d", scenes_present: [1] })),
    locations: ["Pier", "Attic", "Yard"].map((name) => ({ name, description: "d", scenes: [1] })),
    props_master: ["Lamp", "Knife", "Rope"].map((item) => ({ item, notes: "n", scenes: [1] })),
    scenes: [1, 2, 3, 4].map((number) => ({
      scene_number: number,
      slug_line: "INT. A - DAY",
      location: "a",
      int_ext: "INT",
      time_of_day: "DAY",
      page_start: 1,
      page_end: 1,
      characters_present: ["MARA"],
      props: [],
      wardrobe_notes: [],
      vfx_stunts: [],
    })),
  });

const OVERVIEW = `# Tide

## Logline
Old logline

## Taglines
- Old tagline

## Synopsis
Old synopsis

## Themes
**Loss**
Old theme
`;

const MOOD = `# Mood

## Atmosphere
Old atmosphere

## Tonal Descriptors
Cold

## Color Palette
- **Bone** \`#f4f1ea\` — sterile calm
- **Blood** \`#7a1c1c\` — sudden violence

## Reference Points
- **Jaws** — old reference

## Similar Moods
- **Alien** — old mood
`;

const SCENES = `# Scene Breakdown: Tide

## Overview
- Total scenes: 4

## Scene-by-Scene Breakdown

${[1, 2, 3, 4]
  .map(
    (n) => `### Scene ${n}: INT. A - DAY
- **Pages:** 1-1
- **Key Visual Moment:** Moment ${n}
- **Notes:** note ${n}

---
`,
  )
  .join("\n")}
## Summary Statistics
- Total scenes: 4
- NIGHT scenes: 0
`;

const STORYBOARDS = `# Storyboard Prompts: Tide

${[1, 2, 3, 4]
  .map((n) => `### Scene ${n}: INT. A\n\n**Prompt:**\nprompt ${n}\n\n**Camera:** low angle\n`)
  .join("\n")}`;

const POSTERS = `# Poster Concepts: Tide

## Character-Driven

${[1, 2, 3]
  .map((n) => `**Concept ${n}: Poster ${n}**\n- **Style:** Split\n- **AI Prompt:** prompt ${n}\n`)
  .join("\n")}`;

function project(overrides: Partial<SavedProject> = {}): SavedProject {
  const documents = [
    ["Overview", "overview", OVERVIEW],
    ["Mood & Tone", "mood-and-tone", MOOD],
    ["Scenes", "scene-breakdown", SCENES],
    ["Storyboards", "storyboard-prompts", STORYBOARDS],
    ["Posters", "poster-concepts", POSTERS],
  ].map(([name, slug, content]) => ({ name, slug, status: "done" as const, content, error: null }));
  return {
    title: "Tide",
    createdAt: "2026-01-01T00:00:00.000Z",
    jsonData: screenplay("Tide"),
    deliverables: [
      "overview",
      "mood-and-tone",
      "scenes",
      "storyboards",
      "locations",
      "cast-and-crew",
      "production",
      "identity",
      "posters",
    ],
    documents,
    ...overrides,
  };
}

const storyboardsOnly = (overrides: Partial<SavedProject> = {}) =>
  project({ deliverables: ["overview", "scenes", "storyboards"], ...overrides });

const store = (value: SavedProject) => localStorage.setItem(PROJECT_KEY, JSON.stringify(value));

// Upload a screenplay and confirm the writing run. Returns its text requests.
async function writeNewFilm(title: string, preset = /^Director's deck/): Promise<Call[]> {
  const before = calls.length;
  const input = document.querySelector<HTMLInputElement>("#screenplay-upload")!;
  const file = new File(["INT. B - DAY"], "new.txt");
  file.text = async () => "INT. B - DAY";
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  Object.defineProperty(input, "value", { value: "", writable: true, configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await submitForm();
  const reading = calls.slice(before).find((call) => call.url === "/api/extract-screenplay")!;
  await reply(reading, ok({ json: screenplay(title) }));
  await click(preset);
  await click(/^Continue with/);
  await submitForm();
  return calls.slice(before).filter((call) => call.url.startsWith("/api/generate/"));
}

async function finishWriting(requests: Call[], title: string) {
  for (const request of requests) await reply(request, ok({ content: `# ${title}\n` }));
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-06-01T00:00:00Z") });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("alert", (message: string) => { alerts.push(message); });
  Element.prototype.scrollIntoView = () => {};
  vi.spyOn(console, "error").mockImplementation(() => {});

  calls = [];
  alerts.length = 0;
  // No request ever leaves the test: each one waits here for a scripted reply.
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({ url, body: JSON.parse(String(init?.body ?? "null")), resolve });
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }),
  );
  localStorage.setItem("scriptlook-text-keys", JSON.stringify({ anthropic: "test-key", openai: "test-key" }));
  localStorage.setItem("stp-fal-key", "test-fal");
});

afterEach(async () => {
  await leaveWorkspace();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("regenerating a section", () => {
  const sections = () => callsTo("/api/regenerate-section");

  it("keeps edits made while it ran, in the same document and in others", async () => {
    store(project());
    await openWorkspace();
    await click(/^Generate new taglines$/);
    await click(/^Rewrite the synopsis$/);
    await editText(/^Edit the logline$/, "EDITED LOGLINE");
    await openTab("scenes");
    await click(/^Delete scene$/, -1);

    await reply(sections()[0], ok({ content: "## Taglines\n- NEW TAGLINE" }));
    await reply(sections()[1], ok({ content: "## Synopsis\nNEW SYNOPSIS" }));

    expect(savedDoc("overview")).toContain("EDITED LOGLINE");
    expect(savedDoc("overview")).toContain("NEW TAGLINE");
    expect(savedDoc("overview")).toContain("NEW SYNOPSIS");
    expect(savedDoc("scene-breakdown")).not.toContain("### Scene 4");

    await openTab("overview");
    expect(document.body.textContent).toContain("EDITED LOGLINE");
    expect(document.body.textContent).toContain("NEW TAGLINE");
  });

  it("merges Mood & Tone and palette results that finish out of order", async () => {
    store(project());
    await openWorkspace();
    await openTab("mood-and-tone");
    await click(/^Rewrite the atmosphere/);
    await click(/^Generate new reference points$/);
    await openTab("identity");
    await click(/^Reshuffle color palette$/);
    await editText(/^Edit color description$/, "edited calm");
    expect(savedDoc("mood-and-tone")).toContain("edited calm");

    await reply(sections()[1], ok({ content: "## Reference Points\n- **Heat** — NEW REFERENCE" }));
    await reply(
      sections()[0],
      ok({ content: "## Atmosphere\nNEW ATMOSPHERE\n\n## Tonal Descriptors\nNEW TONE" }),
    );
    expect(savedDoc("mood-and-tone")).toContain("edited calm");

    await reply(sections()[2], ok({ content: "## Color Palette\n- **Ash** `#333333` — NEW PALETTE" }));
    const mood = savedDoc("mood-and-tone");
    for (const text of ["NEW REFERENCE", "NEW ATMOSPHERE", "NEW TONE", "NEW PALETTE"]) {
      expect(mood).toContain(text);
    }
  });
});

describe("starting over", () => {
  it("stops the image queue and keeps the old film out of the next project", async () => {
    store(storyboardsOnly());
    await openWorkspace();
    await generateMissingImages();
    expect(calls).toHaveLength(1);
    const lateImage = calls[0];

    await startOver();
    expect(saved()).toBeNull();
    await wait(3000);
    expect(calls).toHaveLength(1);
    expect(buttons(/^Click to cancel$/)).toHaveLength(0);

    await finishWriting(await writeNewFilm("Second Film"), "Second Film");
    expect(saved().title).toBe("Second Film");
    await reply(lateImage, ok({ url: "https://old/1.webp" }));
    expect(saved().images).toEqual({});
    expect(buttons(/^Click to cancel$/)).toHaveLength(0);
  });

  it("stops a batch started from a deck tab", async () => {
    store(project());
    await openWorkspace();
    await openTab("scenes");
    await click(/^Generate all frames$/);
    await startOver();
    await reply(calls[0], ok({ url: "https://old/1.webp" }));
    await wait(1000);
    expect(calls).toHaveLength(1);
    expect(saved()).toBeNull();
  });

  it.each([
    ["scenes", /^Generate all frames$/],
    ["cast-and-crew", /^Generate all/],
    ["production", /^Generate all/],
    ["locations", /^Generate (all|3|priority)/],
    ["posters", /^Generate all/],
  ])("stops a failing batch started from the %s tab", async (tab, button) => {
    store(project());
    await openWorkspace();
    await openTab(tab);
    await click(button);
    expect(calls).toHaveLength(1);
    await startOver();
    await reply(calls[0], failed(500));
    await wait(1000);
    expect(calls).toHaveLength(1);
  });

  it("ignores a section that was still being regenerated", async () => {
    store(project());
    await openWorkspace();
    await click(/^Generate new taglines$/);
    await startOver();
    await reply(calls[0], ok({ content: "## Taglines\n- NEW TAGLINE" }));
    expect(saved()).toBeNull();
  });

  it("keeps the next film's image queue separate from the old one", async () => {
    store(storyboardsOnly());
    await openWorkspace();
    await generateMissingImages();
    const lateImage = calls[0];
    await startOver();
    await finishWriting(await writeNewFilm("Second Film", /^Full deck/), "Second Film");
    await generateMissingImages();
    const progress = () => buttons(/^Click to cancel$/)[0]?.textContent;
    const before = progress();
    expect(before).toMatch(/^0\//);

    await reply(lateImage, failed(402));
    expect(progress()).toBe(before);
    expect(saved().images).toEqual({});
    const started = calls.length;
    await wait(600);
    expect(calls.length).toBeGreaterThan(started);
  });

  it("ignores a retry that was still writing when the project was cleared", async () => {
    const base = storyboardsOnly();
    store({
      ...base,
      documents: base.documents.map((doc) =>
        doc.slug === "overview" ? { ...doc, status: "error", content: null, error: "Failed" } : doc,
      ),
    });
    await openWorkspace();
    const blocked = vi.spyOn(localStorage, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await startOver();
    await click(/^Retry the failed section$/);
    await submitForm();
    const lateText = callsTo("/api/generate/overview")[0];
    blocked.mockRestore();
    await click(/^Retry clear$/);

    await writeNewFilm("Second Film");
    await reply(lateText, ok({ content: OVERVIEW }));
    expect(saved()).toBeNull();
    await click(/^Stop$/);
    expect(saved().title).toBe("Second Film");
    expect(savedDoc("overview")).toBe("");
  });
});

describe("generating images from the deck tabs", () => {
  it.each([
    ["scenes", /^Generate frame$/, "images", "/api/generate-image"],
    ["cast-and-crew", /^Generate portrait$/, "portraits", "/api/generate-portrait"],
    ["production", /^Generate prop reference$/, "propImages", "/api/generate-prop"],
    ["locations", /^Generate location reference$/, "locationImages", "/api/generate-location"],
    ["posters", /^Generate sketch$/, "posterImages", "/api/generate-poster-image"],
  ] as const)("keeps both images when two overlap in %s", async (tab, button, slice, path) => {
    store(project());
    await openWorkspace();
    await openTab(tab);
    if (buttons(/^Expand all$/).length > 0) await click(/^Expand all$/);
    const [first, second] = buttons(button);
    await act(async () => { first.click(); });
    await act(async () => { second.click(); });
    expect(callsTo(path)).toHaveLength(2);
    await reply(calls[0], ok({ url: "https://new/1.webp" }));
    await reply(calls[1], ok({ url: "https://new/2.webp" }));
    expect(Object.values(saved()[slice] ?? {}).map((image) => image.url).sort()).toEqual([
      "https://new/1.webp",
      "https://new/2.webp",
    ]);
  });

  it.each([
    ["scenes", /^Generate all frames$/, "images"],
    ["cast-and-crew", /^Generate (all|3)/, "portraits"],
    ["production", /^Generate (all|3)/, "propImages"],
    ["locations", /^Generate (all|3|priority)/, "locationImages"],
    ["posters", /^Generate all posters$/, "posterImages"],
  ] as const)("a batch in %s keeps what the header queue saved meanwhile", async (tab, button, slice) => {
    store(project());
    await openWorkspace();
    await openTab(tab);
    await click(button);
    const batchCall = calls[0];
    await generateMissingImages();
    await wait(15000);
    const queued = calls.filter((call) => call !== batchCall && call.url === batchCall.url);
    for (const [index, call] of queued.entries()) {
      await reply(call, ok({ url: `https://queue/${index}.webp` }));
    }
    const before = Object.keys(saved()[slice] ?? {});
    expect(before.length).toBeGreaterThan(1);
    await reply(batchCall, ok({ url: "https://batch/0.webp" }));
    const images = saved()[slice] as Record<string, { url: string }>;
    expect(Object.keys(images)).toEqual(before);
    expect(Object.values(images).map((image) => image.url)).toContain("https://batch/0.webp");
  });

  it("keeps both rewritten prompts when two overlap", async () => {
    store(project());
    await openWorkspace();
    await openTab("scenes");
    const [first, second] = buttons(/^Rewrite prompt$/);
    await act(async () => { first.click(); });
    await act(async () => { second.click(); });
    await reply(calls[0], ok({ prompt: "rewritten 1" }));
    await reply(calls[1], ok({ prompt: "rewritten 2" }));
    expect(saved().promptOverrides).toEqual({ 1: "rewritten 1", 2: "rewritten 2" });
  });
});

describe("work that finishes after leaving the workspace", () => {
  it.each([false, true])("adds a late image without undoing newer edits (strict mode: %s)", async (strict) => {
    store(storyboardsOnly());
    await openWorkspace({ strict });
    await generateMissingImages();
    await leaveWorkspace();
    await openWorkspace({ strict });
    await editText(/^Edit the logline$/, "EDITED LOGLINE");

    await reply(calls[0], ok({ url: "https://late/1.webp" }));
    expect(savedDoc("overview")).toContain("EDITED LOGLINE");
    expect(saved().images?.[1]?.url).toBe("https://late/1.webp");

    // The open workspace knows about the image too, so its next save keeps it.
    await editText(/^Edit the logline$/, "EDITED AGAIN");
    expect(saved().images?.[1]?.url).toBe("https://late/1.webp");
  });

  it("saves a late image while no workspace is open", async () => {
    store(storyboardsOnly());
    await openWorkspace();
    await generateMissingImages();
    await leaveWorkspace();
    await reply(calls[0], ok({ url: "https://late/1.webp" }));
    expect(saved().images?.[1]?.url).toBe("https://late/1.webp");
  });

  it("does not bring back a cleared project", async () => {
    store(storyboardsOnly());
    await openWorkspace();
    await generateMissingImages();
    await leaveWorkspace();
    await openWorkspace();
    await startOver();
    await reply(calls[0], ok({ url: "https://late/1.webp" }));
    expect(saved()).toBeNull();
  });

  it("still saves a deck that finishes writing after leaving", async () => {
    await openWorkspace({ strict: true });
    const requests = await writeNewFilm("First Film");
    await leaveWorkspace();
    await finishWriting(requests, "First Film");
    expect(saved().title).toBe("First Film");
    expect(saved().documents.every((doc) => doc.status === "done")).toBe(true);
  });

  it("does not replace a newer film, or refill storage after it is cleared", async () => {
    await openWorkspace();
    const older = await writeNewFilm("First Film");
    await leaveWorkspace();
    await openWorkspace();
    await finishWriting(await writeNewFilm("Second Film"), "Second Film");
    await finishWriting(older.slice(0, 1), "First Film");
    expect(saved().title).toBe("Second Film");
    await startOver();
    await finishWriting(older.slice(1), "First Film");
    expect(saved()).toBeNull();
  });

  it("merges a late retry into the project instead of replacing it", async () => {
    const base = storyboardsOnly();
    store({
      ...base,
      documents: base.documents.map((doc) =>
        doc.slug === "scene-breakdown"
          ? { ...doc, status: "error", content: null, error: "Failed" }
          : doc,
      ),
    });
    await openWorkspace();
    await click(/^Retry the failed section$/);
    await submitForm();
    await leaveWorkspace();
    await openWorkspace();
    await editText(/^Edit the logline$/, "EDITED LOGLINE");
    await reply(callsTo("/api/generate/scene-breakdown")[0], ok({ content: SCENES }));
    expect(savedDoc("overview")).toContain("EDITED LOGLINE");
    expect(savedDoc("scene-breakdown")).toBe(SCENES);
  });
});

describe("running out of image credits", () => {
  it.each([0, 1000])("retries every missing image after topping up (%s ms later)", async (delay) => {
    store(storyboardsOnly());
    await openWorkspace();
    await generateMissingImages();
    await reply(calls[0], failed(402));
    await wait(delay);
    expect(calls).toHaveLength(1);

    await generateMissingImages();
    await wait(3000);
    expect(alerts).toHaveLength(1);
    expect(calls.slice(1).map((call) => call.body.prompt)).toEqual([
      "prompt 1",
      "prompt 2",
      "prompt 3",
      "prompt 4",
    ]);
  });
});

describe("editing the Scenes document", () => {
  it("changes only the edited scene's own lines", () => {
    const [, second] = parseSceneBreakdown(SCENES).scenes;
    expect(replaceSceneInMarkdown(SCENES, second)).toBe(SCENES);
    expect(replaceSceneInMarkdown(SCENES, { ...second, slugLine: "EXT. B - NIGHT" })).toBe(
      SCENES.replace("### Scene 2: INT. A - DAY", "### Scene 2: EXT. B - NIGHT"),
    );
  });

  it("shows the same overview after the last scene is deleted", () => {
    const empty = [1, 2, 3, 4].reduce(removeSceneFromMarkdown, SCENES);
    expect(parseSceneBreakdown(empty)).toEqual({ ...parseSceneBreakdown(SCENES), scenes: [] });
  });

  it("takes the fields shown with a deleted scene along with it", () => {
    const bold = SCENES.replace("- NIGHT scenes: 0", "- **NIGHT scenes:** 0").replace(
      "## Summary Statistics\n- Total scenes: 4",
      "## Summary Statistics\n- **Total scenes:** 4",
    );
    const lettered = SCENES.replace("### Scene 3:", "### Scene 2A: INT. A - DAY\n- **Notes:** note 2A\n\n### Scene 3:");
    for (const [md, number] of [[bold, 4], [lettered, 2]] as const) {
      const before = parseSceneBreakdown(md).scenes;
      expect(parseSceneBreakdown(removeSceneFromMarkdown(md, number)).scenes).toEqual(
        before.filter((scene) => scene.number !== number),
      );
    }
    expect(removeSceneFromMarkdown(lettered, 2)).toContain("### Scene 2A:");
  });

  it("keeps typed line breaks and the rest of the document", async () => {
    store(project());
    await openWorkspace();
    await openTab("scenes");
    await click(/^Edit scene$/);
    await type([...document.querySelectorAll("textarea")].at(-1)!, "first line\n\nsecond line");
    await click(/^Save$/);
    expect(document.body.textContent).toContain("first line second line");
    expect(savedDoc("scene-breakdown")).toBe(
      SCENES.replace("- **Notes:** note 1\n", "- **Notes:** first line second line\n"),
    );

    await click(/^Delete scene$/, 1);
    const scenes = savedDoc("scene-breakdown");
    expect(scenes).toContain("first line second line");
    expect(scenes).not.toContain("### Scene 2");
    expect(scenes).toContain("### Scene 3");
    expect(scenes).toContain("## Summary Statistics\n- Total scenes: 4\n- NIGHT scenes: 0\n");
  });

  it("keeps typed line breaks in a color description", async () => {
    store(project());
    await openWorkspace();
    await openTab("identity");
    await editText(/^Edit color description$/, "first line\nsecond line");
    expect(savedDoc("mood-and-tone")).toContain("— first line second line\n");
    expect(document.body.textContent).toContain("first line second line");
  });
});
