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
import { shortDigest, type ProvenanceDisplay } from "@mare-web/panel-sdk/provenance";
import type { PanelView } from "../rpc/types";
import { isSupportedPanelSlot, resolveMountGeneration } from "./panel-helpers";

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

  return (
    <span
      class={`panel-pill ${toneClass()}`}
      data-component="provenance-badge"
      data-provenance-status={props.provenance.status}
      title={props.provenance.summary}
    >
      {props.provenance.badge}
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
          {isSupportedPanelSlot(props.panel.slot) ? "" : " (unsupported)"}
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
            title={`Mount generation: ${gen()}`}
          >
            gen:{gen()}
          </span>
        );
      })()}
    </div>
  );
}
