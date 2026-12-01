import { describe, expect, test } from "bun:test";
import { formatProvenanceDisplay } from "../src/provenance";

const COMMIT_A = "1111111111111111111111111111111111111111";
const COMMIT_B = "2222222222222222222222222222222222222222";
const SOURCE_COMMIT = "abcdef0123456789abcdef0123456789abcdef01";
const DIGEST = `sha256:${"a".repeat(64)}`;

describe("formatProvenanceDisplay", () => {
  test("release_verified formats tag, short source OID, short digest, and full details", () => {
    const res = formatProvenanceDisplay({
      provenance_status: "release_verified",
      release_tag: "v0.1.0",
      source_commit: SOURCE_COMMIT,
      commit: COMMIT_A,
      locked_commit: COMMIT_A,
      dist_digest: DIGEST,
      branch: "release",
      content_hash_status: "matched",
      dirty: false,
      local: false,
    });

    expect(res.status).toBe("release_verified");
    expect(res.verified).toBe(true);
    expect(res.admissible).toBe(true);
    expect(res.lock_drift).toBe(false);
    expect(res.badge).toBe("v0.1.0");
    expect(res.summary).toBe("v0.1.0 · source abcdef0 · dist aaaaaaaaaaaa");
    expect(res.details.release_tag).toBe("v0.1.0");
    expect(res.details.source_commit).toBe(SOURCE_COMMIT);
    expect(res.details.release_commit).toBe(COMMIT_A);
    expect(res.details.dist_digest).toBe(DIGEST);
  });

  test("commit_pin never substitutes branch or manifest_version for release_tag", () => {
    const res = formatProvenanceDisplay({
      provenance_status: "commit_pin",
      commit: COMMIT_A,
      locked_commit: COMMIT_A,
      dist_digest: DIGEST,
      branch: "v9.9.9-fake-branch",
      manifest_version: "9.9.9",
      dirty: false,
      local: false,
    });

    expect(res.status).toBe("commit_pin");
    expect(res.verified).toBe(false);
    expect(res.admissible).toBe(true);
    expect(res.summary).toContain("commit 1111111 · no verified tag");
    expect(res.summary).not.toContain("9.9.9");
    expect(res.details.release_tag).toBeUndefined();
    expect(res.details.branch).toBe("v9.9.9-fake-branch");
  });

  test("local_dev formats dirty state and handles assets_missing", () => {
    const built = formatProvenanceDisplay({
      provenance_status: "local_dev",
      local: true,
      dirty: true,
      commit: COMMIT_A,
      dist_digest: DIGEST,
    });
    expect(built.status).toBe("local_dev");
    expect(built.verified).toBe(false);
    expect(built.admissible).toBe(true);
    expect(built.summary).toBe("local dev · 1111111 · dirty · dist aaaaaaaaaaaa");

    const missing = formatProvenanceDisplay({
      provenance_status: "local_dev",
      local: true,
      dirty: false,
      assets_missing: true,
    });
    expect(missing.status).toBe("local_dev");
    expect(missing.admissible).toBe(false);
    expect(missing.summary).toBe("local dev · clean · assets_missing");
  });

  test("unverified and mismatch refuse verified status and surface lock drift", () => {
    // Missing tag cannot be promoted to release_verified even if provenance_status claims it
    const forgedRelease = formatProvenanceDisplay({
      provenance_status: "release_verified",
      branch: "main",
      manifest_version: "1.0.0",
      commit: COMMIT_A,
      dist_digest: DIGEST,
    });
    expect(forgedRelease.status).toBe("unverified");
    expect(forgedRelease.verified).toBe(false);
    expect(forgedRelease.admissible).toBe(false);

    // Lock drift between HEAD and locked_commit downgrades to mismatch and shows both OIDs
    const drifted = formatProvenanceDisplay({
      provenance_status: "release_verified",
      release_tag: "v0.1.0",
      source_commit: SOURCE_COMMIT,
      commit: COMMIT_A,
      locked_commit: COMMIT_B,
      dist_digest: DIGEST,
    });
    expect(drifted.status).toBe("mismatch");
    expect(drifted.verified).toBe(false);
    expect(drifted.admissible).toBe(false);
    expect(drifted.lock_drift).toBe(true);
    expect(drifted.summary).toContain("HEAD 1111111 != lock 2222222");

    // Hash mismatch
    const hashBad = formatProvenanceDisplay({
      provenance_status: "mismatch",
      content_hash_status: "mismatch",
      commit: COMMIT_A,
      dist_digest: DIGEST,
    });
    expect(hashBad.status).toBe("mismatch");
    expect(hashBad.verified).toBe(false);
    expect(hashBad.admissible).toBe(false);

    // release_verified requires source_commit explicitly (never falls back to release commit)
    const missingSource = formatProvenanceDisplay({
      provenance_status: "release_verified",
      release_tag: "v0.1.0",
      commit: COMMIT_A,
      dist_digest: DIGEST,
    });
    expect(missingSource.status).toBe("unverified");
    expect(missingSource.verified).toBe(false);
    expect(missingSource.admissible).toBe(false);

    // Control characters in release_tag must be rejected
    const ctrlTag = formatProvenanceDisplay({
      provenance_status: "release_verified",
      release_tag: "v0.1.0\ninjected",
      source_commit: SOURCE_COMMIT,
      commit: COMMIT_A,
      dist_digest: DIGEST,
    });
    expect(ctrlTag.status).toBe("unverified");
    expect(ctrlTag.verified).toBe(false);
    expect(ctrlTag.details.release_tag).toBeUndefined();
  });
});
