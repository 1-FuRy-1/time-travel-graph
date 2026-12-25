import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { getDefaultPageRange, validatePageRangeInputs } from "../src/lib/upload-helpers";

function testDefaultPageRange() {
  assert.deepEqual(getDefaultPageRange(1, 200), {
    startPage: 1,
    endPage: 1,
    hasRemainingPages: false,
  });
  assert.deepEqual(getDefaultPageRange(37, 200), {
    startPage: 1,
    endPage: 37,
    hasRemainingPages: false,
  });
  assert.deepEqual(getDefaultPageRange(200, 200), {
    startPage: 1,
    endPage: 200,
    hasRemainingPages: false,
  });
  assert.deepEqual(getDefaultPageRange(250, 200), {
    startPage: 1,
    endPage: 200,
    hasRemainingPages: true,
  });
  assert.deepEqual(getDefaultPageRange(420, 200), {
    startPage: 1,
    endPage: 200,
    hasRemainingPages: true,
  });
}

function testValidatePageRangeInputs() {
  // Valid editing flow: clear to "" -> error only when validated; typing "24" -> valid!
  const emptyStart = validatePageRangeInputs({ startInput: "", endInput: "50", totalPages: 250, maxPagesPerRun: 200 });
  assert.equal(emptyStart.valid, false);
  if (!emptyStart.valid) assert.match(emptyStart.error, /start page/i);

  const emptyEnd = validatePageRangeInputs({ startInput: "1", endInput: "   ", totalPages: 250, maxPagesPerRun: 200 });
  assert.equal(emptyEnd.valid, false);
  if (!emptyEnd.valid) assert.match(emptyEnd.error, /end page/i);

  const typed24 = validatePageRangeInputs({ startInput: "24", endInput: "120", totalPages: 250, maxPagesPerRun: 200 });
  assert.deepEqual(typed24, { valid: true, startPage: 24, endPage: 120 });

  const nonDigit = validatePageRangeInputs({ startInput: "2.5", endInput: "10", totalPages: 50, maxPagesPerRun: 200 });
  assert.equal(nonDigit.valid, false);

  const zeroStart = validatePageRangeInputs({ startInput: "0", endInput: "10", totalPages: 50, maxPagesPerRun: 200 });
  assert.equal(zeroStart.valid, false);
  if (!zeroStart.valid) assert.match(zeroStart.error, /between 1 and 50/i);

  const endTooHigh = validatePageRangeInputs({ startInput: "1", endInput: "99", totalPages: 50, maxPagesPerRun: 200 });
  assert.equal(endTooHigh.valid, false);
  if (!endTooHigh.valid) assert.match(endTooHigh.error, /between 1 and 50/i);

  const reversed = validatePageRangeInputs({ startInput: "30", endInput: "10", totalPages: 50, maxPagesPerRun: 200 });
  assert.equal(reversed.valid, false);
  if (!reversed.valid) assert.match(reversed.error, /greater than or equal/i);

  const overLimit = validatePageRangeInputs({ startInput: "1", endInput: "201", totalPages: 250, maxPagesPerRun: 200 });
  assert.equal(overLimit.valid, false);
  if (!overLimit.valid) assert.match(overLimit.error, /200-page limit/i);

  const exactLimit = validatePageRangeInputs({ startInput: "51", endInput: "250", totalPages: 250, maxPagesPerRun: 200 });
  assert.deepEqual(exactLimit, { valid: true, startPage: 51, endPage: 250 });
}

async function testUiCopyAndWiring() {
  const cwd = process.cwd();
  const modals = await fs.readFile(path.join(cwd, "src", "components", "dashboard", "DashboardModals.tsx"), "utf8");
  assert.ok(modals.includes("getDefaultPageRange(info.numPages, limits.MAX_TOTAL_PAGES_PER_RUN)"));
  assert.ok(modals.includes("Attach PDF"), "Long PDF hint must mention Attach PDF");
  assert.ok(modals.includes("one graph per topic gives a clearer graph"));
  assert.ok(modals.includes("up to an") && modals.includes("hour") && modals.includes("keep this tab open"));
  assert.ok(modals.includes('type="text"') && modals.includes('inputMode="numeric"'));
  assert.ok(modals.includes("onBlur=") && modals.includes("validatePageRangeInputs"));
  assert.ok(!modals.includes("Math.min(info.numPages, 13)"), "Old 13-page default must be removed");
  assert.ok(!modals.includes("10 minutes or more"), "Old 10-minute wording must be replaced");

  // No drive.file / scope wording on setup screens (leaving /terms untouched)
  for (const rel of [
    ["src", "components", "drive", "DriveGate.tsx"],
    ["src", "components", "landing", "SageOnboarding.tsx"],
  ]) {
    const src = await fs.readFile(path.join(cwd, ...rel), "utf8");
    assert.ok(!/drive\.file|drive\.appdata|\bscope\b/i.test(src), `${rel.join("/")} must not show Drive scope jargon`);
    assert.ok(/own\s+Google Drive/i.test(src), `${rel.join("/")} must clearly say files are saved in your own Google Drive`);
  }
}

async function main() {
  testDefaultPageRange();
  testValidatePageRangeInputs();
  await testUiCopyAndWiring();
  console.log("ALL UPLOAD PAGE RANGE, EDITABILITY, TIPS & SCOPE COPY TESTS PASSED");
}

void main();
