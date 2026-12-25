import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setMemoryAccessToken } from "@/lib/drive/auth";
import {
  createGraphBundleInDrive,
  createSubjectFolder,
  getSubjectFolderDeleteWarning,
  makeEmptyIndex,
  moveGraphToFolder,
  trashSubjectFolder,
} from "@/lib/drive/sync";
import {
  buildFolderListItems,
  canCreateGraphInSelection,
  getGraphsForSelection,
  getMoveDestinations,
  getNoFoldersPromptState,
} from "@/lib/folder-dashboard";
import type { DriveIndex, SourcePdfMeta } from "@/types/drive";
import type { ConceptGraph, DocumentChunk } from "@/types/graph";

interface MockFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  content: string;
  trashed: boolean;
  modifiedTime: string;
}

function createMockDrive() {
  let seq = 1;
  const files = new Map<string, MockFile>();
  let httpDeleteCalls = 0;
  let failMoveFileId: string | null = null;

  const add = (f: Omit<MockFile, "modifiedTime">) => {
    files.set(f.id, { ...f, modifiedTime: "2026-12-24T10:00:00.000Z" });
  };

  const handleFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || "GET").toUpperCase();
    const u = new URL(url);

    if (u.pathname === "/upload/drive/v3/files" && method === "POST") {
      const text = await (init?.body as Blob).text();
      const parts = text.split(/--star_atlas_[a-z0-9]+/i).filter((p) => p.includes("Content-Type:"));
      const meta = JSON.parse(parts[0].split(/\r?\n\r?\n/).slice(1).join("\n\n").trim()) as {
        name: string;
        parents?: string[];
        mimeType?: string;
        appProperties?: Record<string, string>;
      };
      const content = parts[1].split(/\r?\n\r?\n/).slice(1).join("\n\n").trim();
      const id = `f_${seq++}`;
      add({
        id,
        name: meta.name,
        mimeType: meta.mimeType || "application/json",
        parents: meta.parents ?? [],
        appProperties: meta.appProperties ?? {},
        content,
        trashed: false,
      });
      return new Response(JSON.stringify(files.get(id)), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    const uploadPatch = u.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
    if (uploadPatch && method === "PATCH") {
      const id = decodeURIComponent(uploadPatch[1]);
      const existing = files.get(id);
      if (!existing) return new Response("not found", { status: 404 });
      existing.content = String(init?.body ?? "");
      return new Response(JSON.stringify(existing), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (u.pathname === "/drive/v3/files" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        name: string;
        parents?: string[];
        mimeType?: string;
        appProperties?: Record<string, string>;
      };
      const id = `fld_${seq++}`;
      add({
        id,
        name: body.name,
        mimeType: body.mimeType || "application/vnd.google-apps.folder",
        parents: body.parents ?? [],
        appProperties: body.appProperties ?? {},
        content: "",
        trashed: false,
      });
      return new Response(JSON.stringify(files.get(id)), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const q = u.searchParams.get("q") || "";
      const roleMatch = q.match(/key='role' and value='([^']+)'/);
      const folderMatch = q.match(/'([^']+)' in parents/);
      const isFolderOnly = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      const matched = Array.from(files.values()).filter((f) => {
        if (f.trashed) return false;
        if (folderMatch && !f.parents.includes(folderMatch[1])) return false;
        if (isFolderOnly && f.mimeType !== "application/vnd.google-apps.folder") return false;
        if (roleMatch && f.appProperties.role !== roleMatch[1]) return false;
        return true;
      });
      return new Response(JSON.stringify({ files: matched }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const fileMatch = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (fileMatch) {
      const id = decodeURIComponent(fileMatch[1]);
      const existing = files.get(id);
      if (method === "GET") {
        if (!existing) return new Response("not found", { status: 404 });
        if (u.searchParams.get("alt") === "media") {
          return new Response(existing.content, { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify(existing), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "PATCH") {
        if (!existing) return new Response("not found", { status: 404 });
        const addParents = u.searchParams.get("addParents");
        const removeParents = u.searchParams.get("removeParents");
        if ((addParents || removeParents) && failMoveFileId === id) {
          failMoveFileId = null;
          return new Response(JSON.stringify({ error: { message: "Move failed" } }), { status: 500 });
        }
        if (addParents) {
          for (const p of addParents.split(",").filter(Boolean)) {
            if (!existing.parents.includes(p)) existing.parents.push(p);
          }
        }
        if (removeParents) {
          const rm = new Set(removeParents.split(",").filter(Boolean));
          existing.parents = existing.parents.filter((p) => !rm.has(p));
        }
        const body = JSON.parse(String(init?.body || "{}")) as { trashed?: boolean; name?: string };
        if (body.trashed === true) existing.trashed = true;
        if (body.name !== undefined) existing.name = body.name;
        return new Response(JSON.stringify(existing), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (method === "DELETE") {
        httpDeleteCalls++;
        return new Response("forbidden delete", { status: 500 });
      }
    }

    throw new Error(`Unhandled fetch: ${method} ${url}`);
  };

  return {
    files,
    add,
    handleFetch,
    getHttpDeleteCalls: () => httpDeleteCalls,
    setFailMoveFileId: (id: string | null) => {
      failMoveFileId = id;
    },
  };
}

const GRAPH: ConceptGraph = { nodes: [], edges: [] };
const CHUNKS: DocumentChunk[] = [];

async function main() {
  const origFetch = globalThis.fetch;
  const drive = createMockDrive();
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    drive.handleFetch(input, init)) as typeof fetch;

  try {
    setMemoryAccessToken("mock_stage7b_token", 3600);
    const MAIN_ID = "main_root";
    const INDEX_ID = "idx_root";

    drive.add({
      id: MAIN_ID,
      name: "Star Atlas",
      mimeType: "application/vnd.google-apps.folder",
      parents: [],
      appProperties: { app: "star-atlas", role: "root-folder" },
      content: "",
      trashed: false,
    });
    let index: DriveIndex = makeEmptyIndex(MAIN_ID);
    drive.add({
      id: INDEX_ID,
      name: "index.json",
      mimeType: "application/json",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "index" },
      content: JSON.stringify(index),
      trashed: false,
    });

    // --- Test 1: 0 folders, 0 graphs ---
    assert.deepEqual(buildFolderListItems(index, MAIN_ID).map((i) => i.kind), ["create"]);
    assert.deepEqual(getNoFoldersPromptState(index, MAIN_ID), { hasFolders: false, needsFolderFirst: true });
    assert.equal(canCreateGraphInSelection(null), false);
    assert.equal(canCreateGraphInSelection({ kind: "ungrouped" }), false);

    // --- Test 2: 0 folders, 1 legacy main-folder graph ("Ungrouped" appears, still must create folder before new graph) ---
    const legacyPdf: SourcePdfMeta = {
      sourceId: "s0",
      fileName: "legacy.pdf",
      driveFileId: "pdf_legacy",
      sizeBytes: 100,
      addedAt: "2026-12-24T10:00:00.000Z",
    };
    drive.add({
      id: "pdf_legacy",
      name: "legacy.pdf",
      mimeType: "application/pdf",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "source-pdf" },
      content: "PDF",
      trashed: false,
    });
    const legacyCreated = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g_legacy",
      title: "Legacy Graph",
      sourcePdf: legacyPdf,
      chunks: CHUNKS,
      graph: GRAPH,
    });
    index = legacyCreated.index;
    assert.deepEqual(buildFolderListItems(index, MAIN_ID).map((i) => i.kind), ["ungrouped", "create"]);
    assert.equal(getNoFoldersPromptState(index, MAIN_ID).needsFolderFirst, true);
    assert.equal(getGraphsForSelection(index, MAIN_ID, { kind: "ungrouped" }).length, 1);

    // --- Test 3: Create 1 folder -> move legacy out of Ungrouped -> Ungrouped disappears ---
    const fARes = await createSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      name: "Algorithms",
    });
    index = fARes.index;
    const folderA = fARes.folder;
    assert.equal(getNoFoldersPromptState(index, MAIN_ID).needsFolderFirst, false);
    assert.equal(canCreateGraphInSelection({ kind: "folder", folderId: folderA.id }), true);
    assert.deepEqual(getMoveDestinations(index, index.graphs.g_legacy).map((d) => d.label), ["Algorithms"]);

    const movedLegacy = await moveGraphToFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g_legacy",
      targetSubjectFolderId: folderA.id,
    });
    index = movedLegacy.index;
    assert.deepEqual(
      buildFolderListItems(index, MAIN_ID).map((i) => i.kind),
      ["folder", "create"],
      "Ungrouped must disappear when no main-folder graphs remain"
    );
    assert.deepEqual(getMoveDestinations(index, index.graphs.g_legacy).map((d) => d.id), [null]);

    // --- Test 4: CRITICAL — Two graphs share a PDF in Folder A; move one to Folder B; delete Folder A ---
    const fBRes = await createSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      name: "Complexity",
    });
    index = fBRes.index;
    const folderB = fBRes.folder;

    const sharedPdf: SourcePdfMeta = {
      sourceId: "s_shared",
      fileName: "shared-notes.pdf",
      driveFileId: "pdf_shared",
      sizeBytes: 2048,
      addedAt: "2026-12-24T10:02:00.000Z",
    };
    drive.add({
      id: "pdf_shared",
      name: "shared-notes.pdf",
      mimeType: "application/pdf",
      parents: [folderA.id],
      appProperties: { app: "star-atlas", role: "source-pdf" },
      content: "SHARED_PDF_CONTENT",
      trashed: false,
    });

    const g1Res = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      subjectFolderId: folderA.id,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g_stay",
      title: "Staying Graph",
      sourcePdf: sharedPdf,
      chunks: CHUNKS,
      graph: GRAPH,
    });
    index = g1Res.index;
    const g2Res = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      subjectFolderId: folderA.id,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g_move",
      title: "Moving Graph",
      sourcePdf: sharedPdf,
      chunks: CHUNKS,
      graph: GRAPH,
    });
    index = g2Res.index;

    // Move g_move to Folder B -> shared PDF stays inside Folder A (still used by g_stay)
    const movedG2 = await moveGraphToFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g_move",
      targetSubjectFolderId: folderB.id,
    });
    index = movedG2.index;
    assert.deepEqual(movedG2.skippedSharedPdfIds, ["pdf_shared"]);
    assert.deepEqual(drive.files.get("pdf_shared")!.parents, [folderA.id]);

    // Check delete warning includes graph count + hand-added files + Drive trash
    const warn = getSubjectFolderDeleteWarning({ currentIndex: index, folderId: folderA.id });
    assert.equal(warn.graphCount, 2); // g_legacy + g_stay
    assert.ok(warn.message.includes("2 graphs") && warn.message.includes("Google Drive trash") && warn.message.includes("added by hand"));

    // If rescuing shared PDF fails, folder deletion must ABORT so g_move never loses its PDF!
    drive.setFailMoveFileId("pdf_shared");
    await assert.rejects(() =>
      trashSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        folderId: folderA.id,
      })
    );
    assert.equal(drive.files.get(folderA.id)!.trashed, false, "Folder A must not be trashed if shared PDF rescue fails");
    assert.equal(drive.files.get("pdf_shared")!.trashed, false);

    // Retry delete Folder A -> rescues pdf_shared into Folder B BEFORE trashing Folder A!
    const trashedA = await trashSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      folderId: folderA.id,
    });
    index = trashedA.index;
    assert.deepEqual(trashedA.rescuedSharedPdfIds, ["pdf_shared"]);
    assert.equal(drive.files.get(folderA.id)!.trashed, true);
    assert.equal(drive.files.get("pdf_shared")!.trashed, false, "Shared PDF must NOT be trashed");
    assert.deepEqual(drive.files.get("pdf_shared")!.parents, [folderB.id], "Shared PDF must be moved to surviving graph's folder");
    assert.equal(drive.getHttpDeleteCalls(), 0, "Folder trash must never call HTTP DELETE");
    assert.equal(index.graphs.g_move.deletedAt, undefined);

    // --- Test 5: Many folders (15 folders) ordered alphabetically with Create folder last ---
    for (let i = 15; i >= 1; i--) {
      const r = await createSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        name: `Subject ${String(i).padStart(2, "0")}`,
      });
      index = r.index;
    }
    const manyItems = buildFolderListItems(index, MAIN_ID);
    assert.equal(manyItems[manyItems.length - 1].kind, "create");
    assert.equal(manyItems.length, 17); // Complexity + 15 Subject folders + Create folder
    assert.equal(manyItems[0].kind === "folder" ? manyItems[0].folder.name : "", "Complexity");
    assert.equal(manyItems[1].kind === "folder" ? manyItems[1].folder.name : "", "Subject 01");

    // --- Test 6: Static source checks for Stage 7B UI requirements ---
    const cwd = process.cwd();
    const dashboardSrc = await fs.readFile(path.join(cwd, "src", "app", "dashboard", "page.tsx"), "utf8");
    assert.ok(dashboardSrc.includes("md:flex-row") && dashboardSrc.includes("flex-col"), "Dashboard must stack on phones");
    assert.ok(dashboardSrc.includes("getSubjectFolderDeleteWarning"), "Dashboard must use Stage 7A delete warning");
    assert.ok(dashboardSrc.includes("Create a folder first"), "0-folder state must tell user to create a folder first");
    assert.ok(dashboardSrc.includes("Select a folder to see its graphs") && dashboardSrc.includes("FolderOpen"), "Right half must show message + icon when no folder is selected");
    assert.ok(dashboardSrc.includes("useState<FolderSelection>(null)"), "Dashboard must not auto-select a folder");
    assert.ok(dashboardSrc.includes("newModalTarget") && dashboardSrc.includes("subjectFolderId={newModalTarget.id}"), "Dashboard must pin selected folder for new graph");
    assert.ok(dashboardSrc.includes("canCreateNew={canCreateHere}"), "Ungrouped must block creating new graphs");
    assert.ok(dashboardSrc.includes("keyboardScope=\"container\""), "Right deck must scope keyboard/wheel inside split view");

    const rollSrc = await fs.readFile(path.join(cwd, "src", "components", "dashboard", "FolderRoll.tsx"), "utf8");
    assert.ok(rollSrc.includes("rounded-xl") && !rollSrc.includes("rounded-[116px]"), "Folder roll must use rectangles, not capsules");
    assert.ok(rollSrc.includes("createWheelStepGate") && rollSrc.includes("clampFrameDelta") && rollSrc.includes("DEFAULT_MOTION_DAMP"), "FolderRoll must reuse shared motion helpers");
    assert.ok(rollSrc.includes("ArrowUp") && rollSrc.includes("ArrowDown"), "FolderRoll must support keyboard scrolling");

    const modalsSrc = await fs.readFile(path.join(cwd, "src", "components", "dashboard", "DashboardModals.tsx"), "utf8");
    const uploadHelpersSrc = await fs.readFile(path.join(cwd, "src", "lib", "upload-helpers.ts"), "utf8");
    assert.ok(
      modalsSrc.includes("pinnedSubjectFolderIdRef") &&
        modalsSrc.includes("pinnedSubjectFolderId: pinnedFolderId") &&
        uploadHelpersSrc.includes("subjectFolderId: prepared.pinnedSubjectFolderId"),
      "PdfIngestModal must pin subjectFolderId"
    );
    assert.ok(
      modalsSrc.includes("<fieldset") &&
        modalsSrc.includes("disabled={running}") &&
        modalsSrc.includes("aria-busy={running}") &&
        modalsSrc.includes("submittingRef.current") &&
        modalsSrc.includes("pointer-events-none cursor-not-allowed opacity-50") &&
        modalsSrc.includes("disabled:cursor-not-allowed disabled:opacity-50"),
      "PdfIngestModal must lock and visually disable all inputs while processing (new & attach)"
    );
    assert.ok(
      modalsSrc.includes("Resume (after chunk") && modalsSrc.includes("resumeRef.current"),
      "Retry/Resume must preserve saved progress after failure"
    );

    const termsSrc = await fs.readFile(path.join(cwd, "src", "app", "terms", "page.tsx"), "utf8");
    assert.ok(
      termsSrc.includes("Subject folders") &&
        termsSrc.includes("added by hand") &&
        termsSrc.includes("Google Drive Trash") &&
        termsSrc.includes("never trashed or renamed"),
      "/terms must describe subject folders, hand-added files, trash, and main folder protection"
    );

    console.log("ALL STAGE 7B (FOLDER DASHBOARD, SHARED PDF RESCUE, PINNED FOLDER, TERMS) TESTS PASSED");
  } finally {
    globalThis.fetch = origFetch;
  }
}

void main();
