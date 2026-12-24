import assert from "node:assert/strict";
import { setMemoryAccessToken } from "@/lib/drive/auth";
import {
  createGraphBundleInDrive,
  createSubjectFolder,
  deleteGraphAndChatsFromDrive,
  ensureChatsFileForGraph,
  getActiveSubjectFolders,
  getSubjectFolderDeleteWarning,
  loadGraphBundle,
  makeEmptyChats,
  makeEmptyIndex,
  moveGraphToFolder,
  rebuildIndexFromFolder,
  renameSubjectFolder,
  saveAttachedSliceBundle,
  saveChatsMerged,
  saveProgressMerged,
  trashSubjectFolder,
} from "@/lib/drive/sync";
import { mergeIndexFiles } from "@/lib/drive-merge";
import { DriveIndexSchema, type DriveIndex, type SourcePdfMeta } from "@/types/drive";
import type { ConceptGraph, DocumentChunk } from "@/types/graph";

interface MockDriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  content: string;
  trashed: boolean;
  modifiedTime: string;
  handAdded?: boolean; // Invisible under drive.file listing queries
}

function createMockDrive() {
  let seq = 1;
  const files = new Map<string, MockDriveFile>();
  let httpDeleteCalls: string[] = [];
  let patchCalls: Array<{ id: string; url: string; body: string }> = [];
  let failOnMoveFileId: string | null = null;
  let failNextIndexPatch = false;
  let failNextRename = false;
  let failNextTrash = false;
  let failNextCreateFolderIndex = false;
  let forceListPageSize = 100;

  const addFile = (f: Omit<MockDriveFile, "modifiedTime"> & { modifiedTime?: string }) => {
    files.set(f.id, {
      ...f,
      modifiedTime: f.modifiedTime ?? "2026-12-24T10:00:00.000Z",
    });
  };

  const handleFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || "GET").toUpperCase();
    const u = new URL(url);

    // Multipart upload (createJsonFile)
    if (u.pathname === "/upload/drive/v3/files" && method === "POST") {
      const blob = init?.body as Blob;
      const text = await blob.text();
      const parts = text.split(/--star_atlas_[a-z0-9]+/i).filter((p) => p.includes("Content-Type:"));
      const meta = JSON.parse(parts[0].split(/\r?\n\r?\n/).slice(1).join("\n\n").trim()) as {
        name: string;
        parents?: string[];
        mimeType?: string;
        appProperties?: Record<string, string>;
      };
      const content = parts[1].split(/\r?\n\r?\n/).slice(1).join("\n\n").trim();
      const id = `file_${seq++}`;
      addFile({
        id,
        name: meta.name,
        mimeType: meta.mimeType || "application/json",
        parents: meta.parents ?? [],
        appProperties: meta.appProperties ?? {},
        content,
        trashed: false,
      });
      const created = files.get(id)!;
      return new Response(JSON.stringify(created), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Media PATCH (updateJsonFile)
    const uploadPatch = u.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
    if (uploadPatch && method === "PATCH") {
      const id = decodeURIComponent(uploadPatch[1]);
      patchCalls.push({ id, url, body: String(init?.body ?? "") });
      const existing = files.get(id);
      if (!existing) return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
      if (existing.appProperties.role === "index" && (failNextIndexPatch || failNextCreateFolderIndex)) {
        failNextIndexPatch = false;
        failNextCreateFolderIndex = false;
        return new Response(JSON.stringify({ error: { message: "Index write failed" } }), { status: 500 });
      }
      existing.content = String(init?.body ?? "");
      existing.modifiedTime = new Date().toISOString();
      return new Response(JSON.stringify(existing), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Create folder (JSON POST /drive/v3/files)
    if (u.pathname === "/drive/v3/files" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        name: string;
        parents?: string[];
        mimeType?: string;
        appProperties?: Record<string, string>;
      };
      const id = `folder_${seq++}`;
      addFile({
        id,
        name: body.name,
        mimeType: body.mimeType || "application/vnd.google-apps.folder",
        parents: body.parents ?? [],
        appProperties: body.appProperties ?? {},
        content: "",
        trashed: false,
      });
      return new Response(JSON.stringify(files.get(id)!), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // List files (with pagination support & drive.file hiding handAdded files)
    if (u.pathname === "/drive/v3/files" && method === "GET") {
      const q = u.searchParams.get("q") || "";
      const roleMatch = q.match(/key='role' and value='([^']+)'/);
      const folderMatch = q.match(/'([^']+)' in parents/);
      const isFolderOnly = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      const requireAppProp = q.includes("key='app' and value='star-atlas'");
      const requireNotTrashed = q.includes("trashed = false");

      const matched = Array.from(files.values()).filter((f) => {
        if (f.handAdded) return false; // drive.file cannot see user's hand-added files
        if (requireNotTrashed && f.trashed) return false;
        if (folderMatch && !f.parents.includes(folderMatch[1])) return false;
        if (isFolderOnly && f.mimeType !== "application/vnd.google-apps.folder") return false;
        if (requireAppProp && f.appProperties.app !== "star-atlas") return false;
        if (roleMatch && f.appProperties.role !== roleMatch[1]) return false;
        return true;
      });

      const pageOffset = Number(u.searchParams.get("pageToken") || "0");
      const slice = matched.slice(pageOffset, pageOffset + forceListPageSize);
      const nextPageToken =
        pageOffset + forceListPageSize < matched.length
          ? String(pageOffset + forceListPageSize)
          : undefined;

      return new Response(
        JSON.stringify({
          files: slice.map((f) => ({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            trashed: f.trashed,
            parents: f.parents,
            modifiedTime: f.modifiedTime,
            appProperties: f.appProperties,
          })),
          ...(nextPageToken ? { nextPageToken } : {}),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const fileMatch = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (fileMatch) {
      const id = decodeURIComponent(fileMatch[1]);
      const existing = files.get(id);

      // GET metadata or alt=media
      if (method === "GET") {
        if (!existing) return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
        if (u.searchParams.get("alt") === "media") {
          return new Response(existing.content, { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(
          JSON.stringify({
            id: existing.id,
            name: existing.name,
            mimeType: existing.mimeType,
            trashed: existing.trashed,
            parents: existing.parents,
            modifiedTime: existing.modifiedTime,
            appProperties: existing.appProperties,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // PATCH metadata (rename, trash, move addParents/removeParents)
      if (method === "PATCH") {
        patchCalls.push({ id, url, body: String(init?.body ?? "") });
        if (!existing) return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });

        const addParents = u.searchParams.get("addParents");
        const removeParents = u.searchParams.get("removeParents");
        const body = JSON.parse(String(init?.body || "{}")) as { name?: string; trashed?: boolean };

        if ((addParents || removeParents) && failOnMoveFileId === id) {
          failOnMoveFileId = null;
          return new Response(JSON.stringify({ error: { message: "Simulated move failure" } }), { status: 500 });
        }
        if (body.name !== undefined && failNextRename) {
          failNextRename = false;
          return new Response(JSON.stringify({ error: { message: "Simulated rename failure" } }), { status: 500 });
        }
        if (body.trashed === true && failNextTrash) {
          failNextTrash = false;
          return new Response(JSON.stringify({ error: { message: "Simulated trash failure" } }), { status: 500 });
        }

        if (addParents) {
          for (const p of addParents.split(",").filter(Boolean)) {
            if (!existing.parents.includes(p)) existing.parents.push(p);
          }
        }
        if (removeParents) {
          const toRm = new Set(removeParents.split(",").filter(Boolean));
          existing.parents = existing.parents.filter((p) => !toRm.has(p));
        }
        if (body.name !== undefined) existing.name = body.name;
        if (body.trashed === true) existing.trashed = true;
        existing.modifiedTime = new Date().toISOString();

        return new Response(
          JSON.stringify({
            id: existing.id,
            name: existing.name,
            mimeType: existing.mimeType,
            trashed: existing.trashed,
            parents: existing.parents,
            modifiedTime: existing.modifiedTime,
            appProperties: existing.appProperties,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      // DELETE (permanent delete — tracked so folder actions can prove 0 HTTP DELETE calls!)
      if (method === "DELETE") {
        httpDeleteCalls.push(id);
        if (!existing) return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
        files.delete(id);
        return new Response(null, { status: 204 });
      }
    }

    throw new Error(`Unhandled mocked Drive request: ${method} ${url}`);
  };

  return {
    files,
    addFile,
    handleFetch,
    getHttpDeleteCalls: () => [...httpDeleteCalls],
    clearHttpDeleteCalls: () => {
      httpDeleteCalls = [];
    },
    getPatchCalls: () => [...patchCalls],
    clearPatchCalls: () => {
      patchCalls = [];
    },
    setFailOnMoveFileId: (id: string | null) => {
      failOnMoveFileId = id;
    },
    setFailNextIndexPatch: (v: boolean) => {
      failNextIndexPatch = v;
    },
    setFailNextRename: (v: boolean) => {
      failNextRename = v;
    },
    setFailNextTrash: (v: boolean) => {
      failNextTrash = v;
    },
    setFailNextCreateFolderIndex: (v: boolean) => {
      failNextCreateFolderIndex = v;
    },
    setForceListPageSize: (n: number) => {
      forceListPageSize = n;
    },
  };
}

const SAMPLE_GRAPH: ConceptGraph = {
  nodes: [
    {
      id: "n1",
      label: "Recurrence",
      shortSummary: "Self-referential equation.",
      difficulty: "beginner",
      origin: "in_document",
      depth: 0,
      sourceChunkIds: ["c1"],
    },
  ],
  edges: [],
};

const SAMPLE_CHUNKS: DocumentChunk[] = [
  { id: "c1", index: 0, sectionTitle: "Intro", pageNumber: 1, content: "Sample text for testing." },
];

async function main() {
  const origFetch = globalThis.fetch;
  const drive = createMockDrive();
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
    drive.handleFetch(input, init)) as typeof fetch;

  try {
    setMemoryAccessToken("mock_oauth_stage7a", 3600);

    const MAIN_ID = "main_folder_id";
    const INDEX_ID = "index_file_id";
    drive.addFile({
      id: MAIN_ID,
      name: "Star Atlas",
      mimeType: "application/vnd.google-apps.folder",
      parents: [],
      appProperties: { app: "star-atlas", role: "root-folder" },
      content: "",
      trashed: false,
    });

    let index: DriveIndex = makeEmptyIndex(MAIN_ID);
    drive.addFile({
      id: INDEX_ID,
      name: "index.json",
      mimeType: "application/json",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "index" },
      content: JSON.stringify(index),
      trashed: false,
    });

    // Backward-compatibility check: old index.json without `folders` or `subjectFolderId` parses cleanly
    assert.ok(DriveIndexSchema.safeParse(index).success);

    // Create an existing graph in the main folder (must NOT move automatically)
    const pdf1: SourcePdfMeta = {
      sourceId: "src_1",
      fileName: "algo.pdf",
      driveFileId: "pdf_1",
      sizeBytes: 1000,
      addedAt: "2026-12-24T10:00:00.000Z",
    };
    drive.addFile({
      id: "pdf_1",
      name: "algo.pdf",
      mimeType: "application/pdf",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "source-pdf", graphId: "g1" },
      content: "PDF1",
      trashed: false,
    });
    const createdG1 = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g1",
      title: "Algorithms",
      sourcePdf: pdf1,
      chunks: SAMPLE_CHUNKS,
      graph: SAMPLE_GRAPH,
    });
    index = createdG1.index;
    assert.equal(index.graphs.g1.subjectFolderId, undefined, "Existing graph stays in main folder");

    // Create a second graph sharing a PDF ID (edge case for move!)
    const sharedPdf: SourcePdfMeta = {
      sourceId: "src_shared",
      fileName: "shared.pdf",
      driveFileId: "pdf_shared",
      sizeBytes: 500,
      addedAt: "2026-12-24T10:00:00.000Z",
    };
    drive.addFile({
      id: "pdf_shared",
      name: "shared.pdf",
      mimeType: "application/pdf",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "source-pdf" },
      content: "SHARED",
      trashed: false,
    });
    const createdG2 = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g2",
      title: "Shared Ref Graph",
      sourcePdf: sharedPdf,
      chunks: SAMPLE_CHUNKS,
      graph: SAMPLE_GRAPH,
    });
    index = createdG2.index;
    index = {
      ...index,
      graphs: {
        ...index.graphs,
        g1: { ...index.graphs.g1, sourcePdfs: [pdf1, sharedPdf] },
      },
    };
    drive.files.get(INDEX_ID)!.content = JSON.stringify(index);

    // Save chat & progress on g1 BEFORE moving
    await saveChatsMerged(index.graphs.g1.chatsFileId!, {
      ...makeEmptyChats("g1"),
      concepts: {
        n1: [{ id: "m1", role: "user", content: "What is recurrence?", createdAt: "2026-12-24T10:01:00.000Z" }],
      },
    });
    await saveProgressMerged(index.graphs.g1.progressFileId, {
      schemaVersion: 1,
      graphId: "g1",
      updatedAt: "2026-12-24T10:01:00.000Z",
      concepts: { n1: { understood: true, updatedAt: "2026-12-24T10:01:00.000Z" } },
    });

    // --- 1. CREATE SUBJECT FOLDER (including halfway failure on index save + idempotent retry) ---
    drive.setFailNextCreateFolderIndex(true);
    await assert.rejects(() =>
      createSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        name: "CS Algorithms",
      })
    );
    const retryCreate = await createSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      name: "CS Algorithms",
    });
    index = retryCreate.index;
    const folderA = retryCreate.folder;
    assert.deepEqual(drive.files.get(folderA.id)!.parents, [MAIN_ID], "Subject folder must be inside main folder");
    // Only ONE Drive folder created despite halfway failure retry
    const matchingSubfolders = Array.from(drive.files.values()).filter(
      (f) => f.appProperties.role === "subject-folder" && f.name === "CS Algorithms"
    );
    assert.equal(matchingSubfolders.length, 1, "Retry must reuse existing subject folder without duplicating");

    // --- 2. GUARDS: NEVER rename or trash the main folder or root ---
    await assert.rejects(() =>
      renameSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: MAIN_ID, newName: "Oops" })
    );
    await assert.rejects(() =>
      renameSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: "root", newName: "Oops" })
    );
    await assert.rejects(() =>
      trashSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: MAIN_ID })
    );
    await assert.rejects(() =>
      trashSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: "root" })
    );
    assert.equal(drive.files.get(MAIN_ID)!.trashed, false);
    assert.equal(drive.files.get(MAIN_ID)!.name, "Star Atlas");

    // --- 3. RENAME SUBJECT FOLDER (normal + failure + duplicate name rejection) ---
    const folderBRes = await createSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      name: "Databases",
    });
    index = folderBRes.index;
    const folderB = folderBRes.folder;

    await assert.rejects(() =>
      renameSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        folderId: folderA.id,
        newName: "databases", // duplicate case-insensitive
      })
    );

    drive.setFailNextRename(true);
    await assert.rejects(() =>
      renameSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        folderId: folderA.id,
        newName: "DAA",
      })
    );
    // Halfway failure on index save after Drive rename succeeded -> retry heals index
    drive.setFailNextIndexPatch(true);
    await assert.rejects(() =>
      renameSubjectFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        folderId: folderA.id,
        newName: "DAA",
      })
    );
    assert.equal(drive.files.get(folderA.id)!.name, "DAA");
    const renamed = await renameSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      folderId: folderA.id,
      newName: "DAA",
    });
    index = renamed.index;
    assert.equal(index.folders![folderA.id].name, "DAA");
    assert.deepEqual(getActiveSubjectFolders(index).map((f) => f.name), ["DAA", "Databases"]);

    // --- 4. MOVE GRAPH TO SUBJECT FOLDER (with PDFs, progress, chats + halfway move failure + shared PDF preserved) ---
    const g1Entry = index.graphs.g1;
    drive.setFailOnMoveFileId(g1Entry.progressFileId);
    await assert.rejects(() =>
      moveGraphToFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        graphId: "g1",
        targetSubjectFolderId: folderA.id,
      })
    );
    // Index MUST still list g1 under main folder (not lost, duplicated, or hidden!)
    const indexMidMove = JSON.parse(drive.files.get(INDEX_ID)!.content) as DriveIndex;
    assert.equal(indexMidMove.graphs.g1.subjectFolderId, undefined);
    assert.equal(indexMidMove.graphs.g1.deletedAt, undefined);
    assert.equal(Object.keys(indexMidMove.graphs).length, 2);

    // Retry move -> finishes remaining files idempotently, skips shared PDF, updates index
    const moved1 = await moveGraphToFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g1",
      targetSubjectFolderId: folderA.id,
    });
    index = moved1.index;
    assert.equal(moved1.entry.subjectFolderId, folderA.id);
    assert.deepEqual(moved1.skippedSharedPdfIds, ["pdf_shared"], "Shared PDF must stay untouched");
    for (const fid of [
      moved1.entry.graphFileId,
      moved1.entry.explanationsFileId,
      moved1.entry.progressFileId,
      moved1.entry.chatsFileId!,
      "pdf_1",
    ]) {
      assert.deepEqual(drive.files.get(fid)!.parents, [folderA.id], `File ${fid} must be inside folderA`);
    }
    assert.deepEqual(drive.files.get("pdf_shared")!.parents, [MAIN_ID], "Shared PDF must remain in main folder");

    // Verify graph, progress, and chat still load intact after move!
    const loadedMoved = await loadGraphBundle(index.graphs.g1);
    assert.equal(loadedMoved.progressFile.concepts.n1.understood, true);
    assert.equal(loadedMoved.chatsFile.concepts.n1.length, 1);

    // Verify attaching a PDF uploaded to MAIN_ID automatically moves it into folderA
    const attachedPdfMeta: SourcePdfMeta = {
      sourceId: "src_att",
      fileName: "part2.pdf",
      driveFileId: "pdf_att",
      sizeBytes: 300,
      addedAt: "2026-12-24T10:05:00.000Z",
    };
    drive.addFile({
      id: "pdf_att",
      name: "part2.pdf",
      mimeType: "application/pdf",
      parents: [MAIN_ID],
      appProperties: { app: "star-atlas", role: "source-pdf", graphId: "g1" },
      content: "ATT",
      trashed: false,
    });
    const attached = await saveAttachedSliceBundle({
      indexFileId: INDEX_ID,
      currentIndex: index,
      entry: index.graphs.g1,
      existingGraphFile: loadedMoved.graphFile,
      newSourcePdf: attachedPdfMeta,
      mergedGraph: SAMPLE_GRAPH,
      prefixedNewChunks: [],
      nodeIdRedirects: {},
    });
    index = attached.index;
    assert.equal(attached.entry.subjectFolderId, folderA.id);
    assert.deepEqual(drive.files.get("pdf_att")!.parents, [folderA.id], "Attached PDF must land in graph's subject folder");

    // Verify createGraphBundleInDrive with subjectFolderId places all 4 files directly inside folderB
    const pdf3: SourcePdfMeta = {
      sourceId: "src_3",
      fileName: "db.pdf",
      driveFileId: "pdf_3",
      sizeBytes: 400,
      addedAt: "2026-12-24T10:06:00.000Z",
    };
    drive.addFile({
      id: "pdf_3",
      name: "db.pdf",
      mimeType: "application/pdf",
      parents: [folderB.id],
      appProperties: { app: "star-atlas", role: "source-pdf", graphId: "g3" },
      content: "DB",
      trashed: false,
    });
    const createdG3 = await createGraphBundleInDrive({
      folderId: MAIN_ID,
      subjectFolderId: folderB.id,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g3",
      title: "SQL Basics",
      sourcePdf: pdf3,
      chunks: SAMPLE_CHUNKS,
      graph: SAMPLE_GRAPH,
    });
    index = createdG3.index;
    assert.equal(index.graphs.g3.subjectFolderId, folderB.id);
    assert.deepEqual(drive.files.get(index.graphs.g3.graphFileId)!.parents, [folderB.id]);

    // Verify ensureChatsFileForGraph finds/creates inside subject folder (never main folder)
    const ensured = await ensureChatsFileForGraph({
      folderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      entry: { ...index.graphs.g3, chatsFileId: undefined },
      initialChats: makeEmptyChats("g3"),
    });
    assert.equal(ensured.chatsFileId, index.graphs.g3.chatsFileId, "Must reuse existing chat inside subject folder");

    // --- 5. REBUILD INDEX across main folder + subject folders (with pagination!) ---
    drive.setForceListPageSize(2);
    const rebuilt = await rebuildIndexFromFolder(MAIN_ID, INDEX_ID);
    drive.setForceListPageSize(100);
    assert.equal(rebuilt.index.graphs.g1.subjectFolderId, folderA.id);
    assert.equal(rebuilt.index.graphs.g1.understoodCount, 1);
    assert.equal(rebuilt.index.graphs.g1.chatsFileId, index.graphs.g1.chatsFileId);
    assert.equal(rebuilt.index.graphs.g2.subjectFolderId, undefined, "Main-folder graph stays ungrouped");
    assert.equal(rebuilt.index.graphs.g3.subjectFolderId, folderB.id);
    assert.equal(Object.keys(rebuilt.index.folders ?? {}).length, 2);

    // Move g3 back to main folder (including halfway index write failure + idempotent retry)
    drive.setFailNextIndexPatch(true);
    await assert.rejects(() =>
      moveGraphToFolder({
        mainFolderId: MAIN_ID,
        indexFileId: INDEX_ID,
        currentIndex: index,
        graphId: "g3",
        targetSubjectFolderId: null,
      })
    );
    const movedBack = await moveGraphToFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g3",
      targetSubjectFolderId: null,
    });
    index = movedBack.index;
    assert.equal(index.graphs.g3.subjectFolderId, undefined);
    assert.deepEqual(drive.files.get(index.graphs.g3.graphFileId)!.parents, [MAIN_ID]);

    // --- 6. DELETE WARNING + TRASH FOLDER (never permanent DELETE, hand-added files untouched individually, halfway failures safe) ---
    // Add a hand-added file inside folderA that drive.file cannot list
    drive.addFile({
      id: "hand_added_notes",
      name: "my-personal-notes.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      parents: [folderA.id],
      appProperties: {},
      content: "USER_FILE",
      trashed: false,
      handAdded: true,
    });

    const warning = getSubjectFolderDeleteWarning({ currentIndex: index, folderId: folderA.id });
    assert.equal(warning.graphCount, 1);
    assert.ok(warning.message.includes("1 graph") && warning.message.includes("Drive trash") && warning.message.includes("added by hand"));

    drive.clearHttpDeleteCalls();
    drive.setFailNextTrash(true);
    await assert.rejects(() =>
      trashSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: folderA.id })
    );
    assert.equal(drive.files.get(folderA.id)!.trashed, false);
    assert.equal(index.graphs.g1.deletedAt, undefined);

    // Simulate halfway failure: folder trashed in Drive, index write fails -> retry succeeds cleanly
    drive.setFailNextIndexPatch(true);
    await assert.rejects(() =>
      trashSubjectFolder({ mainFolderId: MAIN_ID, indexFileId: INDEX_ID, currentIndex: index, folderId: folderA.id })
    );
    assert.equal(drive.files.get(folderA.id)!.trashed, true);

    const trashed = await trashSubjectFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      folderId: folderA.id,
    });
    index = trashed.index;
    assert.equal(drive.getHttpDeleteCalls().length, 0, "trashSubjectFolder must NEVER call HTTP DELETE");
    assert.equal(drive.files.get(folderA.id)!.trashed, true);
    assert.equal(drive.files.has("hand_added_notes"), true, "Hand-added file must not be permanently erased");
    assert.ok(index.folders![folderA.id].deletedAt);
    assert.ok(index.graphs.g1.deletedAt);
    assert.deepEqual(trashed.trashedGraphIds, ["g1"]);
    // Main folder and unrelated graphs untouched
    assert.equal(drive.files.get(MAIN_ID)!.trashed, false);
    assert.equal(index.graphs.g2.deletedAt, undefined);
    assert.equal(index.graphs.g3.deletedAt, undefined);

    // Verify rebuild skips trashed folderA & g1 while keeping main-folder graphs g2 & g3
    const rebuiltAfterTrash = await rebuildIndexFromFolder(MAIN_ID, INDEX_ID);
    assert.equal(rebuiltAfterTrash.index.graphs.g1, undefined);
    assert.ok(rebuiltAfterTrash.index.graphs.g2);
    assert.ok(rebuiltAfterTrash.index.graphs.g3);
    assert.equal(rebuiltAfterTrash.index.folders?.[folderA.id], undefined);
    assert.ok(rebuiltAfterTrash.index.folders?.[folderB.id]);

    // Verify single-graph delete still finds and deletes chats inside a subject folder
    const movedG2 = await moveGraphToFolder({
      mainFolderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: index,
      graphId: "g2",
      targetSubjectFolderId: folderB.id,
    });
    const g2ChatId = movedG2.entry.chatsFileId!;
    const afterSingleDelete = await deleteGraphAndChatsFromDrive({
      folderId: MAIN_ID,
      indexFileId: INDEX_ID,
      currentIndex: movedG2.index,
      entry: movedG2.entry,
    });
    assert.ok(afterSingleDelete.graphs.g2.deletedAt);
    assert.equal(drive.files.has(g2ChatId), false);

    // Verify mergeIndexFiles LWW merges subject folders across devices
    const remoteIdx: DriveIndex = {
      ...makeEmptyIndex(MAIN_ID),
      folders: {
        f_r: { id: "f_r", name: "Remote", createdAt: "2026-12-24T09:00:00.000Z", updatedAt: "2026-12-24T09:00:00.000Z" },
        f_shared: { id: "f_shared", name: "Old Name", createdAt: "2026-12-24T09:00:00.000Z", updatedAt: "2026-12-24T09:00:00.000Z" },
      },
    };
    const localIdx: DriveIndex = {
      ...makeEmptyIndex(MAIN_ID),
      folders: {
        f_l: { id: "f_l", name: "Local", createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:00.000Z" },
        f_shared: { id: "f_shared", name: "New Name", createdAt: "2026-12-24T09:00:00.000Z", updatedAt: "2026-12-24T11:00:00.000Z" },
      },
    };
    const mergedIdx = mergeIndexFiles(remoteIdx, localIdx);
    assert.equal(mergedIdx.folders?.f_r.name, "Remote");
    assert.equal(mergedIdx.folders?.f_l.name, "Local");
    assert.equal(mergedIdx.folders?.f_shared.name, "New Name");

    console.log("ALL STAGE 7A (FOLDER STORAGE, MOVE, TRASH, REBUILD, HALFWAY FAILURES) TESTS PASSED");
  } finally {
    globalThis.fetch = origFetch;
  }
}

void main();
