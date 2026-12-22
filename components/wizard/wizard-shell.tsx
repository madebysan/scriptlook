"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Settings, RotateCcw, FileText, Download, Printer, Images, Loader2 } from "lucide-react";
import { parseStoryboardPrompts } from "@/components/viewers/storyboard-viewer";
import { parsePosterConcepts } from "@/components/viewers/poster-concepts-viewer";
import { HeaderButton, MoreMenu } from "./header-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { StepInstructions } from "./step-instructions";
import { StepGenerating } from "./step-generating";
import { StepResults } from "./step-results";
import { SettingsDialog } from "./settings-dialog";
import {
  ImageConfirmationDialog,
  TextConfirmationDialog,
} from "./generation-confirmation-dialogs";
import { DeliverablesDialog } from "./deliverables-dialog";
import {
  type SavedImage,
  type SavedProject,
  loadProject,
  saveProject,
  clearProject,
  extractTitle,
} from "@/lib/reports";
import { useApiKeys } from "@/lib/api-keys-context";
import type { TextProvider } from "@/lib/ai-providers";
import type { ImageModel } from "@/lib/image-models";
import { getStylePrefix } from "@/lib/image-prompts";
import {
  type ImageCollection,
  type ProjectUpdate,
  isLatestRun,
  isProjectOpen,
  registerWorkspace,
  saveDetachedProject,
  saveProjectImage,
  setLatestRun,
  updateProject,
} from "@/lib/project-session";
import {
  buildLocationImagePrompt,
  getLocationImageKey,
  getPriorityLocations,
} from "@/lib/location-images";
import { downloadBlob } from "@/lib/utils";
import { normalizeScreenplayData } from "@/lib/schema";
import {
  DEFAULT_DELIVERABLES,
  LEGACY_DELIVERABLES,
  getGeneratedDocuments,
  hasImageDeliverables,
  normalizeDeliverables,
  resolveDeliverableDependencies,
  type DeliverableId,
} from "@/lib/deliverables";

export type DocumentResult = {
  name: string;
  slug: string;
  status: "pending" | "generating" | "done" | "error";
  content: string | null;
  error: string | null;
};

function buildPendingDocuments(deliverables: readonly DeliverableId[]): DocumentResult[] {
  return getGeneratedDocuments(deliverables).map((document) => ({
    ...document,
    status: "pending",
    content: null,
    error: null,
  }));
}

type ImageTaskKind = "portrait" | "prop" | "location" | "storyboard" | "poster";
type ImageTask = {
  key: string;
  kind: ImageTaskKind;
  run: (falKey: string) => Promise<void>;
};

// One image queue. Cancelling retires the whole object, so requests still in
// flight from an old queue cannot touch the keys or the progress of a new one.
type ImageQueue = {
  tasks: ImageTask[];
  enqueuedKeys: Set<string>;
  workerActive: boolean;
  inFlight: number;
  cancelled: boolean;
};

function createImageQueue(): ImageQueue {
  return { tasks: [], enqueuedKeys: new Set(), workerActive: false, inFlight: 0, cancelled: false };
}

function cancelImageQueue(queue: ImageQueue) {
  queue.cancelled = true;
  queue.tasks.length = 0;
  queue.enqueuedKeys.clear();
}

const IDLE_IMAGE_GEN = { running: false, done: 0, total: 0, failed: 0 };

export function WizardShell() {
  const router = useRouter();
  const { settings, apiProvider, textModel, falKey } = useApiKeys();
  const [hydrated, setHydrated] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [jsonData, setJsonData] = useState<string>("");
  const [deliverables, setDeliverables] = useState<DeliverableId[]>([...DEFAULT_DELIVERABLES]);
  const [documents, setDocuments] = useState<DocumentResult[]>(() => buildPendingDocuments(DEFAULT_DELIVERABLES));
  const [showSettings, setShowSettings] = useState(false);
  const [pendingJson, setPendingJson] = useState<string | null>(null);
  const [showDeliverables, setShowDeliverables] = useState(false);
  const [showTextConfirmation, setShowTextConfirmation] = useState(false);
  // True while the "Write the deck?" confirmation is for a retry of failed
  // sections rather than a first run.
  const [retryingFailed, setRetryingFailed] = useState(false);
  // The provider, key and model a writing run was confirmed with. Fixed at
  // confirmation so a change in Settings mid-run cannot split one deck across
  // two models. `projectId` is the project the run writes to; a retry fills in
  // the open project, a first run creates a new one.
  const [runConfig, setRunConfig] = useState<{
    projectId: string;
    isRetry: boolean;
    provider: TextProvider;
    apiKey: string;
    model: string;
  } | null>(null);
  const [showImageConfirmation, setShowImageConfirmation] = useState(false);
  const [imageConfirmationCounts, setImageConfirmationCounts] = useState({ deck: 0, posters: 0 });
  const [storyboardImages, setStoryboardImages] = useState<Record<number, SavedImage>>({});
  const [promptOverrides, setPromptOverrides] = useState<Record<number, string>>({});
  const [posterImages, setPosterImages] = useState<Record<number, SavedImage>>({});
  const [portraits, setPortraits] = useState<Record<string, SavedImage>>({});
  const [propImages, setPropImages] = useState<Record<string, SavedImage>>({});
  const [locationImages, setLocationImages] = useState<Record<string, SavedImage>>({});
  const [disabledItems, setDisabledItems] = useState<Record<string, boolean>>({});
  // The latest version of the open project. Every change is built from this,
  // never from the state of an older render.
  const projectSnapshotRef = useRef<SavedProject | null>(null);
  const mountedRef = useRef(false);

  const [storageIssue, setStorageIssue] = useState<"save" | "clear" | null>(null);
  useEffect(() => {
    if (!storageIssue) return;
    const warnOnLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warnOnLeave);
    return () => window.removeEventListener("beforeunload", warnOnLeave);
  }, [storageIssue]);

  const persistProject = useCallback(
    (project: SavedProject) => {
      projectSnapshotRef.current = project;
      setStorageIssue(saveProject(project) ? null : "save");
    },
    [],
  );

  // Save the next version of the project and show whatever changed in it.
  const commitProject = useCallback(
    (next: SavedProject) => {
      const previous = projectSnapshotRef.current;
      persistProject(next);
      setProjectId(next.createdAt);
      if (next.jsonData !== previous?.jsonData) setJsonData(next.jsonData ?? "");
      if (next.images !== previous?.images) setStoryboardImages(next.images ?? {});
      if (next.promptOverrides !== previous?.promptOverrides) setPromptOverrides(next.promptOverrides ?? {});
      if (next.posterImages !== previous?.posterImages) setPosterImages(next.posterImages ?? {});
      if (next.portraits !== previous?.portraits) setPortraits(next.portraits ?? {});
      if (next.propImages !== previous?.propImages) setPropImages(next.propImages ?? {});
      if (next.locationImages !== previous?.locationImages) setLocationImages(next.locationImages ?? {});
      if (next.disabledItems !== previous?.disabledItems) setDisabledItems(next.disabledItems ?? {});
      if (next.documents !== previous?.documents) {
        // Unfinished sections keep their on-screen status: a retry may be
        // writing them right now.
        setDocuments((shown) =>
          shown.map((doc) => {
            const written = next.documents.find((d) => d.slug === doc.slug);
            return written?.status === "done" ? written : doc;
          }),
        );
      }
    },
    [persistProject],
  );

  // Set up again on every mount, so React's double mount in development does not
  // leave the workspace marked as gone.
  useEffect(() => {
    mountedRef.current = true;
    const unregister = registerWorkspace({
      getProject: () => projectSnapshotRef.current,
      commit: commitProject,
    });
    return () => {
      mountedRef.current = false;
      unregister();
    };
  }, [commitProject]);

  // Bound to the project on screen: work started here that finishes after
  // Start Over still points at the old project, and is dropped.
  const editProject = useCallback(
    (update: ProjectUpdate) => projectId !== null && updateProject(projectId, update),
    [projectId],
  );

  // Hydrate from localStorage on mount.
  // setState in an effect is intentional here: we need SSR to render a neutral
  // "Loading..." state and only read localStorage after client hydration to
  // avoid hydration mismatch. React 18+ auto-batches these updates.
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    const project = loadProject();
    if (project) {
      projectSnapshotRef.current = project;
      setProjectId(project.createdAt);
      setJsonData(project.jsonData || "");
      setDocuments(
        project.documents.map((d) => ({
          ...d,
          status: d.status as DocumentResult["status"],
        }))
      );
      setDeliverables(normalizeDeliverables(project.deliverables, LEGACY_DELIVERABLES));
      setStoryboardImages(project.images || {});
      setPromptOverrides(project.promptOverrides || {});
      setPosterImages(project.posterImages || {});
      setPortraits(project.portraits || {});
      setPropImages(project.propImages || {});
      setLocationImages(project.locationImages || {});
      setDisabledItems(project.disabledItems || {});
      setCurrentStep(3);
    }
    document.documentElement.classList.add("dark");
    setHydrated(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const handleJsonSubmit = (json: string) => {
    setPendingJson(normalizeScreenplayData(json));
    setDeliverables([...DEFAULT_DELIVERABLES]);
    setShowDeliverables(true);
  };

  const handleConfirmDeliverables = () => {
    if (!pendingJson) return;
    const resolvedDeliverables = resolveDeliverableDependencies(deliverables);
    const pendingDocuments = buildPendingDocuments(resolvedDeliverables);
    setDeliverables(resolvedDeliverables);
    setDocuments(pendingDocuments);
    setShowDeliverables(false);

    if (pendingDocuments.length > 0) {
      setShowTextConfirmation(true);
      return;
    }

    const nextJsonData = pendingJson;
    setJsonData(nextJsonData);
    setPendingJson(null);
    setStoryboardImages({});
    setPromptOverrides({});
    setPosterImages({});
    setPortraits({});
    setPropImages({});
    setLocationImages({});
    setDisabledItems({});
    setCurrentStep(3);
    const createdAt = new Date().toISOString();
    setLatestRun(createdAt);
    commitProject({
      title: extractTitle(nextJsonData),
      createdAt,
      jsonData: nextJsonData,
      deliverables: resolvedDeliverables,
      documents: [],
      images: {},
      posterImages: {},
      portraits: {},
      propImages: {},
      locationImages: {},
      disabledItems: {},
    });
  };

  const handleConfirmTextGeneration = (confirmedKey: string) => {
    const config = { provider: apiProvider, apiKey: confirmedKey, model: textModel };

    if (retryingFailed) {
      if (projectId === null) return;
      // Run again only what did not finish; finished sections are kept.
      setLatestRun(projectId);
      setRunConfig({ ...config, projectId, isRetry: true });
      setDocuments((current) =>
        current.map((doc) =>
          doc.status === "done" ? doc : { ...doc, status: "pending", content: null, error: null },
        ),
      );
      setRetryingFailed(false);
      setShowTextConfirmation(false);
      setCurrentStep(2);
      return;
    }

    if (!pendingJson) return;
    const createdAt = new Date().toISOString();
    setLatestRun(createdAt);
    setRunConfig({ ...config, projectId: createdAt, isRetry: false });
    setJsonData(pendingJson);
    setPendingJson(null);
    setShowTextConfirmation(false);
    setCurrentStep(2);
  };

  const handleRetryFailed = () => {
    setRetryingFailed(true);
    setShowTextConfirmation(true);
  };

  // Progress from a run that Start Over has discarded must not reach the
  // sections of the next film.
  const setRunDocuments = useCallback<React.Dispatch<React.SetStateAction<DocumentResult[]>>>(
    (action) => {
      if (runConfig && isLatestRun(runConfig.projectId)) setDocuments(action);
    },
    [runConfig],
  );

  const handleGenerationComplete = useCallback(
    (results: DocumentResult[]) => {
      if (!runConfig || !isLatestRun(runConfig.projectId)) return;
      const written: SavedProject["documents"] = results.map((d) => ({
        name: d.name,
        slug: d.slug,
        status: d.status === "done" ? "done" : "error",
        content: d.content,
        error: d.error,
      }));

      if (runConfig.isRetry) {
        updateProject(runConfig.projectId, (project) => ({
          ...project,
          documents: project.documents.map((doc) =>
            doc.status === "done" ? doc : written.find((d) => d.slug === doc.slug) ?? doc,
          ),
        }));
      } else {
        const project: SavedProject = {
          title: extractTitle(jsonData),
          createdAt: runConfig.projectId,
          jsonData,
          deliverables,
          documents: written,
          images: {},
          promptOverrides: {},
          posterImages: {},
          portraits: {},
          propImages: {},
          locationImages: {},
          disabledItems: {},
        };
        if (!mountedRef.current) {
          saveDetachedProject(project);
          return;
        }
        commitProject(project);
      }

      if (projectSnapshotRef.current) setDocuments(projectSnapshotRef.current.documents);
      setCurrentStep(3);
    },
    [commitProject, deliverables, jsonData, runConfig],
  );

  const handleDownloadAll = () => {
    documents
      .filter((d) => d.status === "done" && d.content)
      .forEach((doc) => {
        downloadBlob(doc.content!, `${doc.slug}.md`, "text/markdown");
      });
    if (jsonData) {
      downloadBlob(jsonData, "screenplay-data.json", "application/json");
    }
  };

  const handleStartOver = () => {
    if (!clearProject()) {
      setStorageIssue("clear");
      return;
    }
    // The images still queued belong to the film being cleared.
    cancelImageQueue(imageQueueRef.current);
    imageQueueRef.current = createImageQueue();
    pendingImageTasksRef.current = [];
    setImageGen(IDLE_IMAGE_GEN);
    setLatestRun(null);
    projectSnapshotRef.current = null;
    setProjectId(null);
    setStorageIssue(null);
    setCurrentStep(1);
    setJsonData("");
    setDeliverables([...DEFAULT_DELIVERABLES]);
    setDocuments(buildPendingDocuments(DEFAULT_DELIVERABLES));
    setStoryboardImages({});
    setPromptOverrides({});
    setPosterImages({});
    setPortraits({});
    setPropImages({});
    setLocationImages({});
    setDisabledItems({});
  };

  const handleImageSave = useCallback(
    (collection: ImageCollection, key: string | number, url: string) =>
      projectId !== null && saveProjectImage(projectId, collection, key, url),
    [projectId],
  );

  const checkProjectOpen = useCallback(
    () => projectId !== null && isProjectOpen(projectId),
    [projectId],
  );

  const handlePromptOverrideSave = useCallback((sceneNumber: number, prompt: string) => {
    editProject((project) => ({
      ...project,
      promptOverrides: { ...project.promptOverrides, [sceneNumber]: prompt },
    }));
  }, [editProject]);

  const handleDisabledItemsChange = useCallback((disabledItems: Record<string, boolean>) => {
    editProject((project) => ({ ...project, disabledItems }));
  }, [editProject]);

  const handleJsonDataChange = useCallback((jsonData: string) => {
    editProject((project) => ({ ...project, jsonData }));
  }, [editProject]);

  const handleDocumentUpdate = useCallback(
    (slug: string, update: (content: string) => string) => {
      editProject((project) => ({
        ...project,
        documents: project.documents.map((doc) =>
          doc.slug === slug && doc.content !== null
            ? { ...doc, content: update(doc.content) }
            : doc,
        ),
      }));
    },
    [editProject],
  );

  // --- Image generation: task queue ---
  //
  // Tasks are enqueued incrementally. Portraits + props fire the moment JSON
  // is ready; storyboard + poster images fire the moment their parent Claude
  // doc lands. Everything runs in the background in parallel with text
  // generation. A single worker drains the queue with 500ms stagger between
  // task starts — each task runs independently and merges its image into the
  // latest version of the project it was queued for.
  const [imageGen, setImageGen] = useState<{
    running: boolean;
    done: number;
    total: number;
    failed: number;
  }>(IDLE_IMAGE_GEN);

  const imageQueueRef = useRef<ImageQueue>(createImageQueue());

  const falKeyRef = useRef<string>(falKey);
  const deckImageModelRef = useRef<ImageModel>(settings.deckImageModel);
  const posterImageModelRef = useRef<ImageModel>(settings.posterImageModel);
  const pendingImageTasksRef = useRef<ImageTask[]>([]);

  useEffect(() => { falKeyRef.current = falKey; }, [falKey]);
  useEffect(() => { deckImageModelRef.current = settings.deckImageModel; }, [settings.deckImageModel]);
  useEffect(() => { posterImageModelRef.current = settings.posterImageModel; }, [settings.posterImageModel]);

  const buildPortraitTasks = (
    projectId: string,
    json: string,
    existing: Record<string, SavedImage>,
  ): ImageTask[] => {
    let parsed: { characters?: { name: string; description?: string }[] } = {};
    try { parsed = JSON.parse(json); } catch { return []; }
    const tasks: ImageTask[] = [];
    const characters = parsed.characters || [];
    for (const char of characters) {
      if (existing[char.name]) continue;
      tasks.push({
        key: `portrait:${char.name}`,
        kind: "portrait",
        run: async (fk) => {
          const res = await fetch("/api/generate-portrait", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: char.name,
              description: char.description,
              stylePrefix: getStylePrefix("portrait"),
              imageModel: deckImageModelRef.current,
              apiKey: fk,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { url } = await res.json();
          saveProjectImage(projectId, "portraits", char.name, url);
        },
      });
    }
    return tasks;
  };

  const buildPropTasks = (
    projectId: string,
    json: string,
    existing: Record<string, SavedImage>,
  ): ImageTask[] => {
    let parsed: { props_master?: { item: string; notes?: string }[] } = {};
    try { parsed = JSON.parse(json); } catch { return []; }
    const tasks: ImageTask[] = [];
    const props = parsed.props_master || [];
    for (const prop of props) {
      if (existing[prop.item]) continue;
      tasks.push({
        key: `prop:${prop.item}`,
        kind: "prop",
        run: async (fk) => {
          const res = await fetch("/api/generate-prop", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: prop.item,
              notes: prop.notes,
              stylePrefix: getStylePrefix("prop"),
              imageModel: deckImageModelRef.current,
              apiKey: fk,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { url } = await res.json();
          saveProjectImage(projectId, "propImages", prop.item, url);
        },
      });
    }
    return tasks;
  };

  const buildLocationTasks = (
    projectId: string,
    json: string,
    existing: Record<string, SavedImage>,
  ): ImageTask[] => {
    let parsed: {
      locations?: {
        name: string;
        description?: string;
        scenes?: number[];
        int_ext?: string;
        time_variations?: string[];
        set_requirements?: string[];
      }[];
      scenes?: {
        scene_number: number;
        location?: string;
        key_visual_moment?: string;
        time_of_day?: string;
        int_ext?: string;
        vfx_stunts?: string[];
      }[];
    } = {};
    try { parsed = JSON.parse(json); } catch { return []; }

    const locations = parsed.locations ?? [];
    const scenes = parsed.scenes ?? [];
    const priorityLocations = getPriorityLocations(locations, scenes);
    const tasks: ImageTask[] = [];
    for (const location of priorityLocations) {
      const key = getLocationImageKey(location);
      if (existing[key]) continue;
      tasks.push({
        key: `location:${key}`,
        kind: "location",
        run: async (fk) => {
          const res = await fetch("/api/generate-location", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: location.name,
              prompt: buildLocationImagePrompt(location, scenes),
              stylePrefix: getStylePrefix("location"),
              imageModel: deckImageModelRef.current,
              apiKey: fk,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { url } = await res.json();
          saveProjectImage(projectId, "locationImages", key, url);
        },
      });
    }
    return tasks;
  };

  const buildStoryboardTasks = (
    projectId: string,
    sbContent: string,
    existing: Record<number, SavedImage>,
    overrides: Record<number, string>,
  ): ImageTask[] => {
    const tasks: ImageTask[] = [];
    const { acts } = parseStoryboardPrompts(sbContent);
    for (const act of acts) {
      for (const scene of act.scenes) {
        if (existing[scene.number]) continue;
        const prompt = overrides[scene.number] || scene.prompt;
        const camera = scene.camera;
        const num = scene.number;
        tasks.push({
          key: `storyboard:${num}`,
          kind: "storyboard",
          run: async (fk) => {
            const res = await fetch("/api/generate-image", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                prompt,
                camera,
                stylePrefix: getStylePrefix("storyboard"),
                imageModel: deckImageModelRef.current,
                apiKey: fk,
              }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const { url } = await res.json();
            saveProjectImage(projectId, "images", num, url);
          },
        });
      }
    }
    return tasks;
  };

  const buildPosterTasks = (
    projectId: string,
    posterContent: string,
    existing: Record<number, SavedImage>,
  ): ImageTask[] => {
    const tasks: ImageTask[] = [];
    const { concepts } = parsePosterConcepts(posterContent);
    for (const concept of concepts) {
      if (existing[concept.number]) continue;
      // Build the poster prompt from the richest field that parsed. Different
      // text providers format poster concepts differently (the prompts were
      // tuned against one), so fall back across fields and skip the task entirely
      // if nothing usable parsed — firing an empty prompt 400s the route and
      // spams the console.
      const descriptor =
        concept.aiPrompt.trim() ||
        concept.composition.trim() ||
        [concept.name, concept.mood, concept.tagline]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(". ");
      if (!descriptor) continue;
      const prompt = concept.style.trim()
        ? `${descriptor} Style: ${concept.style.trim()}.`
        : descriptor;
      const num = concept.number;
      tasks.push({
        key: `poster:${num}`,
        kind: "poster",
        run: async (fk) => {
          const res = await fetch("/api/generate-poster-image", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              prompt,
              stylePrefix: getStylePrefix("poster"),
              imageModel: posterImageModelRef.current,
              apiKey: fk,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const { url } = await res.json();
          saveProjectImage(projectId, "posterImages", num, url);
        },
      });
    }
    return tasks;
  };

  function runImageWorker(queue: ImageQueue) {
    if (queue.workerActive) return;
    queue.workerActive = true;
    (async () => {
      let paymentAborted = false;
      // Outer loop: after the drain + settle cycle, re-check the queue. If
      // enqueueImageTasks was called while we were waiting for in-flight
      // tasks to finish, those tasks would otherwise be orphaned here —
      // adding this re-check means the worker picks up mid-settle enqueues
      // instead of going idle with unprocessed tasks sitting in the queue.
      while (!queue.cancelled) {
        // Drain loop — fire tasks with 500ms stagger between starts.
        while (queue.tasks.length > 0) {
          if (queue.cancelled) break;
          const fk = falKeyRef.current;
          if (!fk) {
            queue.tasks.length = 0;
            queue.enqueuedKeys.clear();
            break;
          }
          const task = queue.tasks.shift()!;
          queue.inFlight++;
          // Fire-and-forget — stagger starts by 500ms but let each task
          // resolve independently so a slow one doesn't block the rest.
          task.run(fk)
            .catch((e) => {
              const msg = e instanceof Error ? e.message : String(e);
              if (/402|payment|quota|insufficient/.test(msg)) {
                paymentAborted = true;
                cancelImageQueue(queue);
                console.error("[images] credits exhausted", msg);
              } else {
                console.error(`[images] ${task.kind} ${task.key} failed:`, msg);
              }
              if (imageQueueRef.current !== queue) return;
              setImageGen((p) => ({ ...p, failed: p.failed + 1 }));
            })
            .finally(() => {
              queue.inFlight--;
              queue.enqueuedKeys.delete(task.key);
              if (imageQueueRef.current !== queue) return;
              setImageGen((p) => {
                const newDone = p.done + 1;
                const idle =
                  queue.tasks.length === 0 &&
                  queue.inFlight === 0;
                // On the final settle, snap counters clean so the next wave
                // starts from 0/0 instead of inheriting stale progress.
                if (idle) {
                  return { running: false, done: 0, total: 0, failed: p.failed };
                }
                // Never let done exceed total — clamp as a safety net so
                // the badge can't display impossible states like "49/33".
                return {
                  ...p,
                  done: newDone,
                  total: Math.max(p.total, newDone),
                  running: true,
                };
              });
            });
          await new Promise((r) => setTimeout(r, 500));
        }
        // Wait for the last in-flight tasks to settle.
        while (queue.inFlight > 0) {
          await new Promise((r) => setTimeout(r, 100));
        }
        // Re-check: if enqueue pushed new tasks while we were settling, loop
        // back into the drain phase instead of going idle.
        if (queue.tasks.length === 0) break;
      }
      queue.workerActive = false;
      if (paymentAborted) {
        alert("Image generation stopped — your fal.ai API key is out of credits.");
      }
    })();
  }

  // Core enqueue + worker. Dedupes via a Set so overlapping enqueues don't
  // fire the same task twice, but releases the key on task settle so failed
  // tasks can be retried on a subsequent manual run.
  const enqueueImageTasks = useCallback((tasks: ImageTask[]) => {
    if (!falKeyRef.current) return;
    // A cancelled queue's worker is on its way out and would drop new tasks.
    if (imageQueueRef.current.cancelled) imageQueueRef.current = createImageQueue();
    const queue = imageQueueRef.current;
    const novel = tasks.filter((t) => !queue.enqueuedKeys.has(t.key));
    if (novel.length === 0) return;
    for (const t of novel) queue.enqueuedKeys.add(t.key);
    queue.tasks.push(...novel);
    const workerWasIdle = !queue.workerActive;
    // When the worker was idle, we're starting a fresh wave — reset counters
    // so the progress badge reads cleanly for this run.
    setImageGen((p) =>
      workerWasIdle
        ? { running: true, done: 0, total: novel.length, failed: 0 }
        : { ...p, total: p.total + novel.length, running: true },
    );
    if (workerWasIdle) runImageWorker(queue);
  }, []);

  // Leaving the workspace (Share, or the logo link) is a client-side
  // navigation, so the image worker would otherwise keep draining its queue
  // from an unmounted shell: no progress badge and no way to cancel. Stop new
  // work when the shell goes away. Requests already in flight still finish, as
  // they do on a manual cancel.
  useEffect(() => {
    return () => {
      const queue = imageQueueRef.current;
      cancelImageQueue(queue);
    };
  }, []);

  const handleGenerateAllImages = () => {
    if (imageGen.running) {
      cancelImageQueue(imageQueueRef.current);
      return;
    }
    const project = projectSnapshotRef.current;
    if (!jsonData || !project) return;

    const selected = new Set(deliverables);
    const tasks: ImageTask[] = [];
    if (selected.has("cast-and-crew")) {
      tasks.push(...buildPortraitTasks(project.createdAt, jsonData, project.portraits ?? {}));
    }
    if (selected.has("production")) {
      tasks.push(...buildPropTasks(project.createdAt, jsonData, project.propImages ?? {}));
    }
    if (selected.has("locations")) {
      tasks.push(...buildLocationTasks(project.createdAt, jsonData, project.locationImages ?? {}));
    }
    const sbDoc = documents.find((d) => d.slug === "storyboard-prompts");
    if (selected.has("storyboards") && sbDoc?.content) {
      tasks.push(
        ...buildStoryboardTasks(
          project.createdAt,
          sbDoc.content,
          project.images ?? {},
          project.promptOverrides ?? {},
        ),
      );
    }
    const posterDoc = documents.find((d) => d.slug === "poster-concepts");
    if (selected.has("posters") && posterDoc?.content) {
      tasks.push(...buildPosterTasks(project.createdAt, posterDoc.content, project.posterImages ?? {}));
    }

    pendingImageTasksRef.current = tasks;
    const posterCount = tasks.filter((task) => task.kind === "poster").length;
    setImageConfirmationCounts({ deck: tasks.length - posterCount, posters: posterCount });
    setShowImageConfirmation(true);
  };

  const handleConfirmImageGeneration = (confirmedFalKey: string) => {
    falKeyRef.current = confirmedFalKey;
    deckImageModelRef.current = settings.deckImageModel;
    posterImageModelRef.current = settings.posterImageModel;
    setShowImageConfirmation(false);
    enqueueImageTasks(pendingImageTasksRef.current);
    pendingImageTasksRef.current = [];
  };

  if (!hydrated) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <p className="text-sm text-muted-foreground">Loading Scriptlook...</p>
      </div>
    );
  }

  const hasActiveProject = currentStep === 3;
  const hasSelectedImageDeliverables = hasImageDeliverables(deliverables);
  return (
    <div className="paper min-h-screen bg-background">
      <header className="relative z-50 border-b-2 border-foreground bg-background text-foreground">
        <div
          className={`mx-auto max-w-[1180px] px-4 sm:px-6 ${
            currentStep === 1 ? "py-3.5" : "py-2.5"
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="flex min-w-0 items-center gap-3">
              {currentStep === 1 ? (
                <Link
                  href="/"
                  data-ui-audio="open"
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 border-2 border-foreground bg-background px-5 py-2.5 font-sans text-[12px] font-bold uppercase tracking-[0.14em] text-foreground transition-colors hover:bg-[var(--paper-highlight)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                >
                  <span>Go back</span>
                </Link>
              ) : (
                <Link
                  href="/"
                  data-ui-audio="open"
                  className="paper-motion-button inline-flex min-h-10 shrink-0 items-center border-2 border-foreground bg-[var(--paper-sheet)] px-4 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                  aria-label="Back to Scriptlook homepage"
                  onNavigate={(event) => {
                    if (storageIssue && !window.confirm("Browser storage failed. Leave without downloading a copy?")) {
                      event.preventDefault();
                    }
                  }}
                >
                  <span className="form-sec-head text-[15px] leading-none">Scriptlook</span>
                  <span className="ml-3 hidden border-l border-foreground/40 pl-3 font-mono text-[9px] font-bold uppercase tracking-[0.1em] text-foreground/60 sm:inline">
                    Film vision deck
                  </span>
                </Link>
              )}
            </div>

            <div className="flex items-center gap-2 ml-auto">
              {imageGen.running && (
                <button
                  onClick={handleGenerateAllImages}
                  title="Click to cancel"
                  className="inline-flex min-h-9 items-center gap-1.5 border border-foreground bg-[var(--paper-highlight)] px-2 font-mono text-[10px] font-bold uppercase tracking-[0.06em] text-foreground transition-colors sm:px-3"
                >
                  <Loader2 size={13} className="animate-spin" />
                  <span className="tabular-nums">
                    {imageGen.done}/{imageGen.total}
                  </span>
                  <span className="hidden text-primary/70 sm:inline">images</span>
                </button>
              )}
              {hasActiveProject && !storageIssue && (
                <HeaderButton
                  icon={<Printer size={14} />}
                  label="Print view"
                  audioCue="open"
                  onClick={() => router.push("/app/share")}
                  title="Open the print view"
                />
              )}
              {hasActiveProject && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <HeaderButton
                      icon={<RotateCcw size={14} />}
                      label="Start Over"
                      audioCue="cancel"
                      onClick={() => {}}
                      title="Clear this project"
                    />
                  </AlertDialogTrigger>
                  <AlertDialogContent className="paper border-2 border-foreground bg-[var(--paper-sheet)] text-foreground shadow-[8px_8px_0_rgba(17,17,17,0.18)] [border-radius:0!important]">
                    <AlertDialogHeader>
                      <AlertDialogTitle>Start over?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This clears the active report, images and edits from this browser.
                        Generated text in the local .cache folder stays on disk.
                        {storageIssue && " Download your latest edits before discarding this project."}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={handleStartOver}
                        className="min-w-28"
                      >
                        Start over
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
              {currentStep === 1 ? (
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="Settings"
                  aria-label="Settings"
                  data-ui-audio="toggle"
                  className="inline-flex min-h-11 min-w-11 items-center justify-center border-2 border-foreground bg-background px-3 py-2.5 text-foreground transition-colors hover:bg-[var(--paper-highlight)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                >
                  <Settings size={18} />
                </button>
              ) : (
                <MoreMenu
                  items={[
                    hasActiveProject && hasSelectedImageDeliverables
                      ? {
                          icon: imageGen.running ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : (
                            <Images size={14} />
                          ),
                          label: imageGen.running
                            ? `Generating ${imageGen.done}/${imageGen.total}… (click to cancel)`
                            : "Generate missing images",
                          onClick: handleGenerateAllImages,
                        }
                      : null,
                    // Show a separate "Retry N failed" action when the last batch
                    // had failures. It's literally the same handler — but the
                    // label primes the user that we know something went wrong.
                    !imageGen.running && imageGen.failed > 0 && hasActiveProject
                      ? {
                          icon: <RotateCcw size={14} />,
                          label: `Retry ${imageGen.failed} failed ${
                            imageGen.failed === 1 ? "image" : "images"
                          }`,
                          onClick: handleGenerateAllImages,
                        }
                      : null,
                    hasActiveProject
                      ? "divider"
                      : null,
                    hasActiveProject && !storageIssue
                      ? {
                          icon: <FileText size={14} />,
                          label: "Download as PDF",
                          onClick: () => {
                            // Open the print-ready /app/share view in a new tab and
                            // auto-trigger the browser print dialog so the user
                            // can save as PDF (Cmd/Ctrl+P also works there).
                            const win = window.open("/app/share", "_blank");
                            if (!win) return;
                            win.addEventListener("load", () => {
                              // Small delay so fonts + TMDB posters settle.
                              setTimeout(() => win.print(), 800);
                            });
                          },
                        }
                      : null,
                    hasActiveProject && documents.some((d) => d.status === "done")
                      ? {
                          icon: <Download size={14} />,
                          label: "Download documents",
                          onClick: handleDownloadAll,
                        }
                      : null,
                    "divider",
                    {
                      icon: <Settings size={14} />,
                      label: "Settings",
                      onClick: () => setShowSettings(true),
                    },
                  ]}
                />
              )}
            </div>
          </div>
        </div>
      </header>

      {storageIssue && (
        <div role="alert" className="sticky top-0 z-40 border-b-2 border-foreground bg-[var(--paper-highlight)] px-4 py-3 text-sm text-foreground print:hidden">
          <div className="mx-auto flex max-w-[1132px] flex-wrap items-center gap-3">
            <p className="w-full sm:min-w-[180px] sm:flex-1">
              <strong>{storageIssue === "save" ? "Changes not saved." : "Project could not be cleared."}</strong>{" "}
              Check browser storage. Download a private copy before leaving.
            </p>
            <button
              type="button"
              className="min-h-10 border-2 border-foreground px-2 font-bold sm:px-3"
              onClick={() => {
                const latest = projectSnapshotRef.current;
                if (storageIssue === "clear") handleStartOver();
                else if (latest) persistProject(latest);
              }}
            >
              {storageIssue === "save" ? "Retry save" : "Retry clear"}
            </button>
            <button
              type="button"
              className="min-h-10 border-2 border-foreground bg-foreground px-2 font-bold text-background sm:px-3"
              onClick={() => {
                const latest = projectSnapshotRef.current;
                if (latest) downloadBlob(JSON.stringify(latest, null, 2), "scriptlook-project.json", "application/json");
              }}
            >
              Download project
            </button>
          </div>
        </div>
      )}

      <main
        className={`mx-auto px-4 pb-10 pt-6 sm:px-6 sm:pb-12 sm:pt-8 ${
          currentStep === 3
            ? "max-w-[1240px]"
            : currentStep === 1
              ? "max-w-[980px] sm:pt-10"
              : "max-w-[1000px]"
        }`}
      >
        {currentStep === 1 && (
          <StepInstructions
            onSubmitJson={(json) => {
              handleJsonSubmit(json);
            }}
          />
        )}
        {currentStep === 2 && runConfig && (
          <div className="form-sheet p-6 sm:p-9">
            <StepGenerating
              apiProvider={runConfig.provider}
              apiKey={runConfig.apiKey}
              textModel={runConfig.model}
              jsonData={jsonData}
              documents={documents}
              setDocuments={setRunDocuments}
              onComplete={handleGenerationComplete}
              onStop={() =>
                // Stop cancels the requests in flight; those sections go back
                // to waiting so the deck offers to retry them.
                handleGenerationComplete(
                  documents.map((doc) =>
                    doc.status === "generating" ? { ...doc, status: "pending" } : doc,
                  ),
                )
              }
            />
          </div>
        )}
        {currentStep === 3 && (
          <StepResults
            documents={documents}
            deliverables={deliverables}
            jsonData={jsonData}
            onJsonDataChange={handleJsonDataChange}
            onStartOver={handleStartOver}
            onRetryFailed={handleRetryFailed}
            onOpenSettings={() => setShowSettings(true)}
            onDocumentUpdate={handleDocumentUpdate}
            isProjectOpen={checkProjectOpen}
            onImageSave={handleImageSave}
            storyboardImages={storyboardImages}
            promptOverrides={promptOverrides}
            onPromptOverrideSave={handlePromptOverrideSave}
            posterImages={posterImages}
            portraits={portraits}
            propImages={propImages}
            locationImages={locationImages}
            disabledItems={disabledItems}
            onDisabledItemsChange={handleDisabledItemsChange}
          />
        )}
      </main>

      <DeliverablesDialog
        open={showDeliverables}
        selection={deliverables}
        onSelectionChange={setDeliverables}
        onCancel={() => {
          setShowDeliverables(false);
          setPendingJson(null);
        }}
        onConfirm={handleConfirmDeliverables}
      />

      {showTextConfirmation && (
        <TextConfirmationDialog
          open
          onCancel={() => {
            setShowTextConfirmation(false);
            if (retryingFailed) setRetryingFailed(false);
            else setShowDeliverables(true);
          }}
          onConfirm={handleConfirmTextGeneration}
        />
      )}

      {showImageConfirmation && (
        <ImageConfirmationDialog
          open
          deckCount={imageConfirmationCounts.deck}
          posterCount={imageConfirmationCounts.posters}
          onCancel={() => {
            setShowImageConfirmation(false);
            pendingImageTasksRef.current = [];
          }}
          onConfirm={handleConfirmImageGeneration}
        />
      )}

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}
    </div>
  );
}
