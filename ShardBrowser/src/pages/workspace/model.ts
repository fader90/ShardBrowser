export type WorkspaceLayout = {
  accounts: boolean;
  inspector: boolean;
  header: boolean;
  footer: boolean;
  navigation: boolean;
  accountWidth: number;
  inspectorWidth: number;
};

export const defaultWorkspaceLayout: WorkspaceLayout = {
  accounts: true, inspector: false, header: false, footer: false, navigation: true,
  accountWidth: 252, inspectorWidth: 300,
};

export function parseWorkspaceLayout(value: unknown): WorkspaceLayout {
  const next = { ...defaultWorkspaceLayout };
  if (!value || typeof value !== "object") return next;
  for (const key of ["accounts", "inspector", "header", "footer", "navigation"] as const) {
    const item = (value as Record<string, unknown>)[key];
    if (typeof item === "boolean") next[key] = item;
  }
  for (const [key, min, max] of [["accountWidth", 190, 420], ["inspectorWidth", 240, 440]] as const) {
    const item = (value as Record<string, unknown>)[key];
    if (typeof item === "number" && Number.isFinite(item)) next[key] = Math.min(max, Math.max(min, item));
  }
  return next;
}

/** Only layout preferences are stored here, never account or extension data. */
export const WORKSPACE_LAYOUT_KEY = "niuniu.single-window.layout.v1";

export type RequestGate = ReturnType<typeof createRequestGate>;
export function createRequestGate() {
  let generation = 0;
  return {
    begin: () => ++generation,
    current: (request: number) => request === generation,
    cancel: () => { ++generation; },
  };
}
