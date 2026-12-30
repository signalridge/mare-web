import {
  Activity,
  BarChart3,
  Blocks,
  Clock,
  Cpu,
  Globe,
  Layers,
  ListChecks,
  ListTodo,
  Puzzle,
  Shield,
  Terminal,
  Users,
  Workflow,
} from "lucide-solid";
import { Show } from "solid-js";
import { shortDigest, shortOid, type ProvenanceDisplay } from "@mare-web/panel-sdk";
import { t } from "../i18n";
import type { PanelView } from "../rpc/types";
import { isSupportedPanelSlot, resolveMountGeneration } from "../lib/panel-helpers";

/** Format a localized badge and tooltip summary from structured provenance metadata. */
export function localizedProvenanceDisplay(prov: ProvenanceDisplay): {
  badge: string;
  summary: string;
} {
  const d = prov.details;
  const distPart = d.dist_digest ? t("panel.provDist", { digest: shortDigest(d.dist_digest) }) : null;
  switch (prov.status) {
    case "release_verified": {
      const badge = d.release_tag ?? t("panel.provReleaseVerified");
      const parts = [
        badge,
        d.source_commit
          ? t("panel.provSource", { oid: shortOid(d.source_commit) })
          : d.release_commit
            ? t("panel.provCommit", { oid: shortOid(d.release_commit) })
            : null,
        distPart,
      ].filter((p): p is string => Boolean(p));
      return { badge, summary: parts.join(" · ") };
    }
    case "commit_pin": {
      const pinRef = d.release_commit ?? d.locked_commit;
      const badge = pinRef
        ? t("panel.provCommit", { oid: shortOid(pinRef) })
        : t("panel.provCommitPin");
      const parts = [badge, t("panel.provNoVerifiedTag"), distPart].filter(
        (p): p is string => Boolean(p),
      );
      return { badge, summary: parts.join(" · ") };
    }
    case "local_dev": {
      const parts = [t("panel.provLocalDev")];
      if (d.release_commit) parts.push(shortOid(d.release_commit));
      if (d.dirty === true) parts.push(t("panel.provDirty"));
      else if (d.dirty === false) parts.push(t("panel.provClean"));
      if (prov.admissible === false) parts.push(t("panel.provAssetsMissing"));
      else if (distPart) parts.push(distPart);
      return { badge: t("panel.provLocalDev"), summary: parts.join(" · ") };
    }
    case "mismatch": {
      const parts = [t("panel.provMismatchSummary")];
      if (prov.lock_drift && d.release_commit && d.locked_commit) {
        parts.push(`HEAD ${shortOid(d.release_commit)} != lock ${shortOid(d.locked_commit)}`);
      }
      if (d.content_hash_status === "mismatch") {
        parts.push(t("panel.provContentHashMismatch"));
      } else if (!prov.lock_drift) {
        parts.push(t("panel.provDigestMismatch"));
      }
      return { badge: t("panel.provMismatch"), summary: parts.join(" · ") };
    }
    case "unverified":
    default: {
      const parts = [t("panel.provUnverified")];
      if (distPart) parts.push(distPart);
      return { badge: t("panel.provUnverified"), summary: parts.join(" · ") };
    }
  }
}

export function PanelIcon(props: { icon?: string; size?: number }) {
  const size = () => props.size ?? 14;
  switch (props.icon) {
    case "chart":
      return <BarChart3 size={size()} class="text-primary shrink-0" />;
    case "activity":
      return <Activity size={size()} class="text-primary shrink-0" />;
    case "terminal":
      return <Terminal size={size()} class="text-primary shrink-0" />;
    case "layers":
      return <Layers size={size()} class="text-primary shrink-0" />;
    case "list":
      return <ListTodo size={size()} class="text-primary shrink-0" />;
    case "checklist":
      return <ListChecks size={size()} class="text-primary shrink-0" />;
    case "clock":
      return <Clock size={size()} class="text-primary shrink-0" />;
    case "users":
      return <Users size={size()} class="text-primary shrink-0" />;
    case "workflow":
      return <Workflow size={size()} class="text-primary shrink-0" />;
    case "shield":
      return <Shield size={size()} class="text-primary shrink-0" />;
    case "blocks":
      return <Blocks size={size()} class="text-primary shrink-0" />;
    case "cpu":
      return <Cpu size={size()} class="text-primary shrink-0" />;
    case "globe":
      return <Globe size={size()} class="text-primary shrink-0" />;
    default:
      return <Puzzle size={size()} class="text-primary shrink-0" />;
  }
}

export function ProvenanceBadge(props: { provenance: ProvenanceDisplay }) {
  const toneClass = () => {
    switch (props.provenance.status) {
      case "release_verified":
        return "panel-pill-success";
      case "commit_pin":
        return "panel-pill-info";
      case "local_dev":
        return "panel-pill-warn";
      case "mismatch":
        return "panel-pill-danger";
      case "unverified":
      default:
        return "panel-pill-muted";
    }
  };
  const display = () => localizedProvenanceDisplay(props.provenance);

  return (
    <span
      class={`panel-pill ${toneClass()}`}
      data-component="provenance-badge"
      data-provenance-status={props.provenance.status}
      title={display().summary}
    >
      {display().badge}
    </span>
  );
}

export function PanelMetadataBadges(props: {
  panel: PanelView;
  provenance: ProvenanceDisplay;
  showSlot?: boolean;
}) {
  return (
    <div class="panel-meta-pills">
      <span class="panel-pill panel-pill-muted" data-panel-scope={props.panel.scope}>
        {props.panel.scope}
      </span>
      <Show when={props.showSlot !== false}>
        <span
          class={`panel-pill ${isSupportedPanelSlot(props.panel.slot) ? "panel-pill-muted" : "panel-pill-warn"}`}
          data-panel-slot-badge={props.panel.slot}
        >
          slot:{props.panel.slot}
          {isSupportedPanelSlot(props.panel.slot) ? "" : t("panel.unsupportedSuffix")}
        </span>
      </Show>
      <ProvenanceBadge provenance={props.provenance} />
      <Show when={props.panel.dist_digest ?? props.provenance.details.dist_digest}>
        {(digest) => (
          <span
            class="panel-pill panel-pill-muted"
            data-dist-digest={digest()}
            title={digest()}
          >
            dist:{shortDigest(digest())}
          </span>
        )}
      </Show>
      {(() => {
        const gen = () => resolveMountGeneration(props.panel);
        return (
          <span
            class="panel-pill panel-pill-muted"
            data-mount-generation={gen()}
            title={t("panel.mountGenTitle", { gen: gen() })}
          >
            gen:{gen()}
          </span>
        );
      })()}
    </div>
  );
}
