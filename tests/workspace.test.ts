/**
 * Spec 012 WS-01 — the per-session workspace registry.
 *
 * These drive the real `src/client/workspaces.ts` with a fake
 * `StudioWorkspaceHandle`: no React, no canvas, no Mol*. What is pinned here is
 * the tab lifecycle the agent depends on — a tab is created and resolves with
 * its studio, the seeded tab is closed on the first add, the *active* tab is
 * what `bio_add` targets, and a closing workspace settles every waiter instead
 * of leaving an open hanging.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { StudioLike } from "../src/client/load";
import { latestStudio, registerStudio, resetStudios } from "../src/client/studios";
import {
  activeWorkspaceStudio,
  commandStudioFor,
  registerWorkspace,
  resetWorkspaces,
  waitForWorkspace,
  workspaceFor,
  type WorkspaceHandle,
  type WorkspaceTabInfo,
} from "../src/client/workspaces";

/** A studio double: the two byte loaders plus a snapshot. */
function fakeStudio(label = "studio"): StudioLike {
  return {
    loadStructure: async () => {},
    loadVolume: async () => {},
    getSnapshot: () => ({ objects: [{ id: `${label}-1`, label, kind: "structure" }] }),
  } as StudioLike;
}

interface PendingTab {
  resolve(studio: StudioLike): void;
  reject(error: unknown): void;
}

interface FakeWorkspace {
  readonly handle: WorkspaceHandle;
  readonly tabs: WorkspaceTabInfo[];
  readonly closed: string[];
  readonly pending: Map<string, PendingTab>;
}

/** A hand-written `StudioWorkspaceHandle` whose `ready` the test settles. */
function fakeWorkspace(): FakeWorkspace {
  let seq = 0;
  const tabs: WorkspaceTabInfo[] = [];
  const closed: string[] = [];
  const pending = new Map<string, PendingTab>();
  const handle: WorkspaceHandle = {
    addTab(spec) {
      seq += 1;
      const tab = { id: `tab-${seq}`, title: spec?.title ?? `Tab ${seq}` };
      tabs.push(tab);
      let resolve!: (studio: StudioLike) => void;
      let reject!: (error: unknown) => void;
      const ready = new Promise<StudioLike>((settle, fail) => {
        resolve = settle;
        reject = fail;
      });
      ready.catch(() => {});
      pending.set(tab.id, { resolve, reject });
      return { tab, ready };
    },
    closeTab(id) {
      closed.push(id);
      const at = tabs.findIndex((tab) => tab.id === id);
      if (at >= 0) tabs.splice(at, 1);
    },
  };
  return { handle, tabs, closed, pending };
}

/** The normal fixture: one seeded tab and a registered workspace. */
function setUp(sessionId = "s1") {
  const workspace = fakeWorkspace();
  workspace.tabs.push({ id: "seed", title: "Tab 1" });
  const registration = registerWorkspace(sessionId, workspace.handle, { initialTabId: "seed" });
  return { workspace, registration, entry: registration.entry };
}

afterEach(() => {
  resetWorkspaces();
  resetStudios();
});

describe("registerWorkspace", () => {
  test("registers one workspace per session and removes it on dispose", () => {
    expect(workspaceFor("s1")).toBeUndefined();
    const { entry, registration } = setUp();
    expect(workspaceFor("s1")).toBe(entry);
    expect(activeWorkspaceStudio("s1")).toBeUndefined();
    registration.dispose();
    expect(workspaceFor("s1")).toBeUndefined();
  });

  test("a remounting component replaces the previous registration", () => {
    const first = setUp();
    const secondWorkspace = fakeWorkspace();
    const second = registerWorkspace("s1", secondWorkspace.handle, { initialTabId: "seed" });
    expect(workspaceFor("s1")).toBe(second.entry);
    // The first registration must be dead: a request still holding it fails
    // instead of landing in a workspace that is going away.
    expect(first.entry.activeTabId).toBeUndefined();
    second.dispose();
  });
});

describe("addTab", () => {
  test("creates a tab, resolves its studio, and closes the seeded tab on the first add", async () => {
    const { workspace, entry } = setUp();
    const adding = entry.addTab({ title: "1abc.pdb" });
    expect(workspace.closed).toEqual(["seed"]);
    const studio = fakeStudio();
    workspace.pending.get("tab-1")!.resolve(studio);
    const result = await adding;
    expect(result.tab.id).toBe("tab-1");
    expect(result.tab.title).toBe("1abc.pdb");
    expect(result.studio).toBe(studio);
  });

  test("the second add does not close a tab", async () => {
    const { workspace, entry } = setUp();
    const first = entry.addTab({ title: "1abc.pdb" });
    workspace.pending.get("tab-1")!.resolve(fakeStudio("one"));
    await first;
    const second = entry.addTab({ title: "2xyz.pdb" });
    workspace.pending.get("tab-2")!.resolve(fakeStudio("two"));
    await second;
    expect(workspace.closed).toEqual(["seed"]);
    // The seeded placeholder is gone after the first add; both object tabs stay.
    expect(workspace.tabs.map((tab) => tab.title)).toEqual(["1abc.pdb", "2xyz.pdb"]);
  });

  test("rejects a tab whose viewer never becomes ready", async () => {
    const { workspace, entry } = setUp();
    const adding = entry.addTab({ title: "map.mrc" });
    workspace.pending.get("tab-1")!.reject(new Error("viewer creation failed"));
    await expect(adding).rejects.toThrow("viewer creation failed");
  });
});

describe("active studio", () => {
  test("tracks onActiveStudioChange and survives a transient null", async () => {
    const { registration, entry } = setUp();
    const studio = fakeStudio();
    registration.activeChange(studio, { id: "tab-1", title: "1abc.pdb" });
    expect(entry.studio).toBe(studio);
    expect(entry.activeTabId).toBe("tab-1");
    expect(await entry.activeStudio()).toBe(studio);

    // A tab switch reports null until the new tab's viewer exists.
    registration.activeChange(null, { id: "tab-2", title: "2xyz.pdb" });
    expect(entry.studio).toBeUndefined();
  });

  test("waits for the active tab's viewer instead of the previous tab", async () => {
    const { workspace, registration, entry } = setUp();
    const first = entry.addTab({ title: "1abc.pdb" });
    workspace.pending.get("tab-1")!.resolve(fakeStudio("one"));
    await first;

    const second = entry.addTab({ title: "2xyz.pdb" });
    registration.activeChange(null, { id: "tab-2", title: "2xyz.pdb" });
    const waiting = entry.activeStudio();
    const two = fakeStudio("two");
    workspace.pending.get("tab-2")!.resolve(two);
    expect(await waiting).toBe(two);
    expect((await second).studio).toBe(two);
  });

  test("a closed tab is dropped, and the studio falls back to the latest add", async () => {
    const { workspace, registration, entry } = setUp();
    const first = entry.addTab({ title: "1abc.pdb" });
    const one = fakeStudio("one");
    workspace.pending.get("tab-1")!.resolve(one);
    await first;
    registration.tabReady({ id: "tab-1", title: "1abc.pdb" }, one);
    registration.activeChange(one, { id: "tab-1", title: "1abc.pdb" });

    registration.tabClosed({ id: "tab-1", title: "1abc.pdb" });
    expect(entry.studio).toBeUndefined();
    expect(entry.activeTabId).toBeUndefined();
    // The latest-added promise is still the best target for an add.
    expect(await entry.activeStudio()).toBe(one);
  });
});

describe("dispose", () => {
  test("settles a pending addTab waiter", async () => {
    const { registration, entry } = setUp();
    const adding = entry.addTab({ title: "1abc.pdb" });
    registration.dispose();
    await expect(adding).rejects.toThrow(/closed before/);
  });

  test("after dispose the session no longer resolves new waits", async () => {
    const { registration, entry } = setUp();
    const parked = waitForWorkspace("s1", { timeoutMs: 1_000 });
    expect(await parked).toBe(entry);
    registration.dispose();
    expect(await waitForWorkspace("s1", { timeoutMs: 20 })).toBeUndefined();
  });
});

describe("waitForWorkspace", () => {
  test("resolves immediately when a workspace is already mounted", async () => {
    const { entry } = setUp();
    expect(await waitForWorkspace("s1")).toBe(entry);
  });

  test("resolves when the tab registers after the call", async () => {
    const waiting = waitForWorkspace("s1", { timeoutMs: 1_000 });
    const { entry } = setUp();
    expect(await waiting).toBe(entry);
  });

  test("gives up after the timeout", async () => {
    const started = Date.now();
    expect(await waitForWorkspace("s1", { timeoutMs: 20 })).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });

  test("gives up immediately on an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await waitForWorkspace("s1", { timeoutMs: 1_000, signal: controller.signal })).toBeUndefined();
  });

  test("aborting a parked wait settles it and removes the waiter", async () => {
    const controller = new AbortController();
    const waiting = waitForWorkspace("s1", { timeoutMs: 5_000, signal: controller.signal });
    controller.abort();
    expect(await waiting).toBeUndefined();
  });
});

describe("commandStudioFor", () => {
  test("prefers the active workspace studio over the newest per-file studio", () => {
    const perFile = fakeStudio("per-file");
    registerStudio("s1", perFile, () => {});
    expect(commandStudioFor("s1")).toBe(perFile);

    const { registration } = setUp();
    const workspaceStudio = fakeStudio("workspace");
    registration.activeChange(workspaceStudio, { id: "tab-1", title: "1abc.pdb" });
    expect(commandStudioFor("s1")).toBe(workspaceStudio);
    expect(latestStudio("s1")?.studio).toBe(perFile);
  });

  test("falls back to the per-file studio once the workspace is gone", () => {
    const perFile = fakeStudio("per-file");
    registerStudio("s1", perFile, () => {});
    const { registration } = setUp();
    registration.activeChange(fakeStudio("workspace"), { id: "tab-1", title: "1abc.pdb" });
    registration.dispose();
    expect(commandStudioFor("s1")).toBe(perFile);
  });

  test("is undefined when neither registry knows the session", () => {
    expect(commandStudioFor("nobody")).toBeUndefined();
  });
});

describe("resetWorkspaces", () => {
  test("drops every registration and waiter", async () => {
    setUp("s1");
    setUp("s2");
    const waiting = waitForWorkspace("s3", { timeoutMs: 5_000 });
    resetWorkspaces();
    expect(workspaceFor("s1")).toBeUndefined();
    expect(workspaceFor("s2")).toBeUndefined();
    expect(await waiting).toBeUndefined();
  });
});
