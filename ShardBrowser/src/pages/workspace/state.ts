import { create } from "zustand";
import { defaultWorkspaceLayout, parseWorkspaceLayout, WORKSPACE_LAYOUT_KEY, type WorkspaceLayout } from "./model";

function loadLayout() {
  try { return parseWorkspaceLayout(JSON.parse(localStorage.getItem(WORKSPACE_LAYOUT_KEY) || "null")); }
  catch { return { ...defaultWorkspaceLayout }; }
}

type WorkspaceState = {
  layout: WorkspaceLayout;
  focused: boolean;
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  setFocused: (focused: boolean) => void;
  updateLayout: (patch: Partial<WorkspaceLayout>) => void;
  resetLayout: () => void;
};

/** Account selection lives only in memory; storage contains layout preferences. */
export const useWorkspace = create<WorkspaceState>((set) => ({
  layout: { ...loadLayout(), accounts: true },
  focused: true,
  activeId: null,
  setActiveId: (activeId) => set({ activeId }),
  setFocused: (focused) => set({ focused }),
  updateLayout: (patch) => set((state) => ({ layout: parseWorkspaceLayout({ ...state.layout, ...patch }) })),
  resetLayout: () => set({ layout: { ...defaultWorkspaceLayout }, focused: true }),
}));

useWorkspace.subscribe((state, previous) => {
  if (state.layout === previous.layout) return;
  try { localStorage.setItem(WORKSPACE_LAYOUT_KEY, JSON.stringify(state.layout)); }
  catch { /* Layout remains usable when local storage is unavailable. */ }
});
