import assert from "node:assert/strict";
import test from "node:test";
import { parseTaskSnapshot } from "../packages/contracts/dist/index.js";

function snapshot(overrides = {}) {
  return {
    id: "task_contract",
    ownerId: "owner",
    workspaceIdentity: { device: "1", inode: "2" },
    request: { backend: "opencode", objective: "Validate", workspace: "/workspace" },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: { backendTaskId: "session_contract" },
    artifacts: [],
    revision: 1,
    ...overrides,
  };
}

test("persisted task validation rejects semantically unsafe artifacts", () => {
  assert.throws(
    () => parseTaskSnapshot(snapshot({
      artifacts: [{
        id: "artifact_unsafe",
        kind: "review-link",
        title: "Unsafe",
        uri: "javascript:alert(1)",
      }],
    })),
    /artifact.*uri|unsafe/i,
  );
});

test("persisted task validation enforces approval state invariants", () => {
  assert.throws(
    () => parseTaskSnapshot(snapshot({
      status: "resolving_approval",
      pendingApprovalDecision: {
        approvalId: "approval_missing",
        decision: "approve",
        scope: "once",
        actorId: "owner",
      },
    })),
    /approval.*state|active approval/i,
  );
});

test("persisted task validation rejects unsafe backend review links", () => {
  assert.throws(
    () => parseTaskSnapshot(snapshot({
      handle: { backendTaskId: "session_contract", reviewUrl: "data:text/html,unsafe" },
    })),
    /review.*url|unsafe/i,
  );
});
