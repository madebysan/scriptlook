// Who may write to the active project.
//
// Paid work (section rewrites, images, whole decks) can finish long after it
// was started: after another edit, after Start Over, or after the workspace was
// left. So a result never writes back a copy of the project taken when it was
// requested. It names the project it belongs to and hands over an update, which
// is applied to the latest version of that project, or dropped if the project
// is gone. A project is identified by its `createdAt`.

import { loadProject, saveProject, type SavedImage, type SavedProject } from "@/lib/reports";

export type ProjectUpdate = (project: SavedProject) => SavedProject;

type Workspace = {
  getProject: () => SavedProject | null;
  commit: (project: SavedProject) => void;
};

// The workspace on screen, if any. It holds the latest project in memory.
let openWorkspace: Workspace | null = null;

// The project the latest writing run belongs to, or null after Start Over.
let latestRunId: string | null = null;

// Returns the matching unregister, so it can be used directly as an effect.
export function registerWorkspace(workspace: Workspace): () => void {
  openWorkspace = workspace;
  return () => {
    if (openWorkspace === workspace) openWorkspace = null;
  };
}

// Returns false when the project is no longer there to receive the update, so
// batches can stop paying for results nobody will see.
export function updateProject(projectId: string, update: ProjectUpdate): boolean {
  const shown = openWorkspace?.getProject();
  if (openWorkspace && shown && shown.createdAt === projectId) {
    openWorkspace.commit(update(shown));
    return true;
  }
  const stored = loadProject();
  if (!stored || stored.createdAt !== projectId) return false;
  return saveProject(update(stored));
}

// Whether a project can still receive updates. Checked before each paid request.
export function isProjectOpen(projectId: string): boolean {
  return openWorkspace?.getProject()?.createdAt === projectId || loadProject()?.createdAt === projectId;
}

export type ImageCollection =
  | "images"
  | "posterImages"
  | "portraits"
  | "propImages"
  | "locationImages";

export function saveProjectImage(
  projectId: string,
  collection: ImageCollection,
  key: string | number,
  url: string,
): boolean {
  const image: SavedImage = { status: "done", url };
  return updateProject(projectId, (project) => ({
    ...project,
    [collection]: { ...project[collection], [key]: image },
  }));
}

export function setLatestRun(projectId: string | null): void {
  latestRunId = projectId;
}

export function isLatestRun(projectId: string): boolean {
  return latestRunId === projectId;
}

// A first deck that finished writing after its workspace was left. Keep it
// unless something newer has taken its place.
export function saveDetachedProject(project: SavedProject): void {
  if (openWorkspace?.getProject()) return;
  const stored = loadProject();
  if (stored && stored.createdAt > project.createdAt) return;
  saveProject(project);
}
