import assert from "node:assert/strict";
import { mergeProgressFiles } from "../src/lib/drive-merge";
import { createProgressQueue } from "../src/lib/progress-queue";
import type { DriveProgressFile } from "../src/types/drive";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function makeProgress(concepts: DriveProgressFile["concepts"] = {}, updatedAt = "2026-12-23T00:00:00.000Z"): DriveProgressFile {
  return {
    schemaVersion: 1,
    graphId: "g-test",
    updatedAt,
    concepts,
  };
}

async function runTests() {
  // TEST 1: Rapid same-millisecond toggles flip exactly once per click, monotonic timestamps, 1 coalesced save
  {
    const fixedNow = Date.parse("2026-12-23T12:00:00.000Z");
    let saveCalls = 0;
    let lastSaved: DriveProgressFile | null = null;
    const states: boolean[] = [];

    const q = createProgressQueue({
      initialProgress: makeProgress({}, "2026-12-23T11:59:59.000Z"),
      debounceMs: 25,
      now: () => fixedNow,
      onStateChange: (next) => states.push(next.concepts.A?.understood === true),
      saveToDrive: async (snap) => {
        saveCalls++;
        lastSaved = snap;
        return snap;
      },
    });

    q.toggle("A", "click-1"); // -> true
    q.toggle("A", "click-2"); // -> false
    q.toggle("A", "click-3"); // -> true
    q.toggle("A", "click-4"); // -> false

    assert.deepEqual(states, [true, false, true, false], "Each click must flip state exactly once");
    assert.equal(q.getState().concepts.A?.understood, false);

    await wait(60);
    assert.equal(saveCalls, 1, "Rapid toggles must coalesce into a single save");
    assert.equal(lastSaved!.concepts.A?.understood, false, "Final saved value must match latest click");
    q.dispose();
  }

  // TEST 2: Slow/delayed save in flight must NEVER overwrite newer clicks & only 1 save runs at a time
  {
    let clock = Date.parse("2026-12-23T12:00:00.000Z");
    let inFlightCount = 0;
    let maxConcurrent = 0;
    let remoteDb: DriveProgressFile = makeProgress({}, new Date(clock).toISOString());
    const observedAValues: boolean[] = [];
    const saveSnapshots: Array<{ A?: boolean; B?: boolean }> = [];

    let resolveFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((resolve) => {
      resolveFirstSave = resolve;
    });
    let saveIndex = 0;

    const q = createProgressQueue({
      initialProgress: remoteDb,
      debounceMs: 10,
      now: () => clock,
      onStateChange: (next) => {
        observedAValues.push(next.concepts.A?.understood === true);
      },
      saveToDrive: async (snapshot) => {
        inFlightCount++;
        maxConcurrent = Math.max(maxConcurrent, inFlightCount);
        const myIndex = ++saveIndex;
        saveSnapshots.push({
          A: snapshot.concepts.A?.understood,
          B: snapshot.concepts.B?.understood,
        });

        try {
          if (myIndex === 1) {
            // Simulate a slow Drive round-trip for Save #1
            await firstSaveGate;
          } else {
            await wait(15);
          }
          remoteDb = mergeProgressFiles(remoteDb, snapshot);
          return remoteDb;
        } finally {
          inFlightCount--;
        }
      },
    });

    // Click 1: mark A understood -> kicks off slow Save #1
    clock += 100;
    q.toggle("A", "click-1");
    await wait(25);
    assert.equal(saveIndex, 1, "Save #1 should now be in flight");

    // While Save #1 is STILL IN FLIGHT, user rapidly unmarks A and marks B
    clock += 50;
    q.toggle("A", "click-2"); // false
    clock += 10;
    q.toggle("B", "click-3"); // true
    assert.equal(q.getState().concepts.A?.understood, false);
    assert.equal(q.getState().concepts.B?.understood, true);

    // Wait past debounce — Save #2 MUST NOT run concurrently while Save #1 is in flight!
    await wait(30);
    assert.equal(maxConcurrent, 1, "Only one Drive save may run at a time");

    // Now let slow Save #1 finish! It MUST NOT flip A back to true!
    resolveFirstSave();
    await wait(80);

    assert.equal(maxConcurrent, 1, "Saves must never overlap");
    assert.equal(saveSnapshots.length, 2, "Should run Save #1 then one follow-up Save #2");
    assert.equal(q.getState().concepts.A?.understood, false, "Latest click (A=false) must win over slow Save #1");
    assert.equal(q.getState().concepts.B?.understood, true, "B=true must be preserved");
    assert.equal(remoteDb.concepts.A?.understood, false, "Remote Drive must converge to A=false");
    assert.equal(remoteDb.concepts.B?.understood, true, "Remote Drive must converge to B=true");
    // Ensure A never flipped back to true after click-2 set it false
    const afterClick2 = observedAValues.slice(1);
    assert.ok(
      afterClick2.every((v) => v === false),
      `A flipped back to true after being unmarked! Observed: ${JSON.stringify(observedAValues)}`
    );
    q.dispose();
  }

  // TEST 3: Older remote state never overwrites newer local state, while newer remote state on another node merges in
  {
    const remote = makeProgress(
      {
        A: { understood: true, updatedAt: "2026-12-23T12:00:01.000Z" }, // OLDER than local A
        C: { understood: true, updatedAt: "2026-12-23T12:05:00.000Z" }, // NEWER from another device
      },
      "2026-12-23T12:05:00.000Z"
    );
    const local = makeProgress(
      {
        A: { understood: false, updatedAt: "2026-12-23T12:00:02.000Z" }, // NEWER unmark
      },
      "2026-12-23T12:00:02.000Z"
    );
    const merged = mergeProgressFiles(remote, local);
    assert.equal(merged.concepts.A.understood, false, "Newer local unmark must beat older remote true");
    assert.equal(merged.concepts.C.understood, true, "Remote node C must be preserved");

    // Exact same-millisecond tie prefers latest local action (never biased to true)
    const tieRemote = makeProgress({ X: { understood: true, updatedAt: "2026-12-23T12:10:00.000Z" } });
    const tieLocal = makeProgress({ X: { understood: false, updatedAt: "2026-12-23T12:10:00.000Z" } });
    assert.equal(
      mergeProgressFiles(tieRemote, tieLocal).concepts.X.understood,
      false,
      "Exact timestamp tie must prefer latest local state, not bias true"
    );
  }

  console.log("ALL PROGRESS QUEUE & RAPID TOGGLE TESTS PASSED");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
