export interface WebBuildFileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface WebBuildManifest {
  schema_version: 1;
  plugin: string;
  source_commit?: string;
  release_tag?: string;
  dist_digest: string;
  files: WebBuildFileEntry[];
}

export type ContentHashStatus = "matched" | "mismatch" | "skipped" | "absent";

export type ProvenanceStatus =
  | "release_verified"
  | "commit_pin"
  | "local_dev"
  | "unverified"
  | "mismatch";

export interface AssetProvenanceInput {
  provenance_status?: ProvenanceStatus;
  dist_digest?: string;
  content_hash?: string;
  content_hash_status?: ContentHashStatus;
  commit?: string;
  locked_commit?: string;
  branch?: string;
  local?: boolean;
  dirty?: boolean;
  source_commit?: string;
  release_tag?: string;
  assets_missing?: boolean;
  /** Accepted in shape only; never substituted for `release_tag`. */
  manifest_version?: string;
}

export interface ProvenanceDisplayDetails {
  release_tag?: string;
  source_commit?: string;
  release_commit?: string;
  locked_commit?: string;
  dist_digest?: string;
  branch?: string;
  content_hash?: string;
  content_hash_status?: ContentHashStatus;
  local?: boolean;
  dirty?: boolean;
}

export interface ProvenanceDisplay {
  status: ProvenanceStatus;
  summary: string;
  badge: string;
  verified: boolean;
  admissible: boolean;
  lock_drift: boolean;
  details: ProvenanceDisplayDetails;
}

const FULL_OID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f\u0080-\u009f]/;

export function isValidFullOid(value: string | undefined | null): value is string {
  return typeof value === "string" && FULL_OID_RE.test(value);
}

export function isValidSha256Digest(value: string | undefined | null): value is string {
  return typeof value === "string" && SHA256_RE.test(value);
}

export function isValidReleaseTag(value: string | undefined | null): value is string {
  return typeof value === "string" && value.trim().length > 0 && !CONTROL_CHAR_RE.test(value);
}

export function shortOid(oid: string): string {
  return oid.slice(0, 7).toLowerCase();
}

export function shortDigest(digest: string): string {
  return digest.startsWith("sha256:") ? digest.slice(7, 19) : digest.slice(0, 12);
}

/**
 * Format asset/plugin provenance into a safe, unambiguous UI representation covering all 4
 * contract cases (`release_verified`, `commit_pin`, `local_dev`, `unverified` / `mismatch`).
 * Never falls back to manifest `version` or `branch` as a fake `release_tag`, and never
 * promotes missing or drifted metadata to `release_verified`.
 */
export function formatProvenanceDisplay(input: AssetProvenanceInput): ProvenanceDisplay {
  const releaseTag = isValidReleaseTag(input.release_tag) ? input.release_tag.trim() : undefined;
  const commit = isValidFullOid(input.commit) ? input.commit.toLowerCase() : undefined;
  const lockedCommit = isValidFullOid(input.locked_commit)
    ? input.locked_commit.toLowerCase()
    : undefined;
  const sourceCommit = isValidFullOid(input.source_commit)
    ? input.source_commit.toLowerCase()
    : undefined;
  const distDigest = isValidSha256Digest(input.dist_digest) ? input.dist_digest : undefined;

  const lockDrift = Boolean(commit && lockedCommit && commit !== lockedCommit);
  const hashMismatch =
    input.provenance_status === "mismatch" || input.content_hash_status === "mismatch";

  const details: ProvenanceDisplayDetails = {
    ...(releaseTag ? { release_tag: releaseTag } : {}),
    ...(sourceCommit ? { source_commit: sourceCommit } : {}),
    ...(commit ? { release_commit: commit } : {}),
    ...(lockedCommit ? { locked_commit: lockedCommit } : {}),
    ...(distDigest ? { dist_digest: distDigest } : {}),
    ...(typeof input.branch === "string" && input.branch.length > 0
      ? { branch: input.branch }
      : {}),
    ...(typeof input.content_hash === "string" && input.content_hash.length > 0
      ? { content_hash: input.content_hash }
      : {}),
    ...(input.content_hash_status ? { content_hash_status: input.content_hash_status } : {}),
    ...(typeof input.local === "boolean" ? { local: input.local } : {}),
    ...(typeof input.dirty === "boolean" ? { dirty: input.dirty } : {}),
  };

  let effectiveStatus: ProvenanceStatus;
  if (hashMismatch || lockDrift) {
    effectiveStatus = "mismatch";
  } else if (input.provenance_status === "release_verified") {
    const hasAllReleaseEvidence = Boolean(
      releaseTag &&
        distDigest &&
        sourceCommit &&
        input.dirty !== true &&
        input.local !== true &&
        !input.assets_missing,
    );
    if (hasAllReleaseEvidence) {
      effectiveStatus = "release_verified";
    } else if (input.local === true || input.dirty === true) {
      effectiveStatus = "local_dev";
    } else {
      effectiveStatus = "unverified";
    }
  } else if (input.provenance_status === "commit_pin") {
    const hasPinEvidence = Boolean(
      (commit || lockedCommit) &&
        distDigest &&
        input.dirty !== true &&
        input.local !== true &&
        !input.assets_missing,
    );
    if (hasPinEvidence) {
      effectiveStatus = "commit_pin";
    } else if (input.local === true || input.dirty === true) {
      effectiveStatus = "local_dev";
    } else {
      effectiveStatus = "unverified";
    }
  } else if (
    input.provenance_status === "local_dev" ||
    (!input.provenance_status && (input.local === true || input.dirty === true))
  ) {
    effectiveStatus = "local_dev";
  } else {
    effectiveStatus = "unverified";
  }

  switch (effectiveStatus) {
    case "release_verified": {
      return {
        status: "release_verified",
        summary: `${releaseTag!} · source ${shortOid(sourceCommit!)} · dist ${shortDigest(distDigest!)}`,
        badge: releaseTag!,
        verified: true,
        admissible: true,
        lock_drift: false,
        details,
      };
    }
    case "commit_pin": {
      const pinRef = (commit ?? lockedCommit)!;
      return {
        status: "commit_pin",
        summary: `commit ${shortOid(pinRef)} · no verified tag · dist ${shortDigest(distDigest!)}`,
        badge: `commit ${shortOid(pinRef)}`,
        verified: false,
        admissible: true,
        lock_drift: false,
        details,
      };
    }
    case "local_dev": {
      const parts = ["local dev"];
      if (commit) parts.push(shortOid(commit));
      if (input.dirty === true) parts.push("dirty");
      else if (input.dirty === false) parts.push("clean");
      if (input.assets_missing) parts.push("assets_missing");
      else if (distDigest) parts.push(`dist ${shortDigest(distDigest)}`);
      return {
        status: "local_dev",
        summary: parts.join(" · "),
        badge: "local dev",
        verified: false,
        admissible: !input.assets_missing,
        lock_drift: false,
        details,
      };
    }
    case "mismatch": {
      const parts = ["provenance mismatch"];
      if (lockDrift) {
        parts.push(`HEAD ${shortOid(commit!)} != lock ${shortOid(lockedCommit!)}`);
      }
      if (input.content_hash_status === "mismatch") {
        parts.push("content_hash mismatch");
      } else if (!lockDrift) {
        parts.push("digest mismatch");
      }
      return {
        status: "mismatch",
        summary: parts.join(" · "),
        badge: "mismatch",
        verified: false,
        admissible: false,
        lock_drift: lockDrift,
        details,
      };
    }
    case "unverified": {
      const parts = ["unverified"];
      if (input.assets_missing) parts.push("assets_missing");
      else if (distDigest) parts.push(`dist ${shortDigest(distDigest)}`);
      return {
        status: "unverified",
        summary: parts.join(" · "),
        badge: "unverified",
        verified: false,
        admissible: false,
        lock_drift: false,
        details,
      };
    }
  }
}
