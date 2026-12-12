import type { ProjectId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { WriteScopeMenuNote, type NightshiftCommands } from "./NightshiftCommandButton";
import type { NightshiftEnabledState } from "./NightshiftPanel";
import { DATA_SOURCE_LABELS } from "./nightshiftLabels";

/** The active scene's name and source; opens the scenes on record, any of which can be made active. */
export function ScenePicker(props: {
  readonly state: NightshiftEnabledState;
  readonly commands: NightshiftCommands;
  readonly projectId: ProjectId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { state, commands, projectId } = props;
  const { scene } = state;
  if (!scene) return null;
  const busy = !commands.canWrite || commands.pending !== null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="-ms-1.5 max-w-full min-w-0 justify-start"
            aria-label={gt`Active scene: ${{ venue: scene.venue }}. Choose a scene`}
          />
        }
      >
        <span className="truncate">
          {scene.venue} · {messages(DATA_SOURCE_LABELS[scene.source])}
        </span>
        <ChevronDownIcon className="size-3 shrink-0" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start">
        <WriteScopeMenuNote commands={commands} />
        <MenuGroup>
          <MenuGroupLabel>
            <T>Scenes</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={scene.id}
            onValueChange={(sceneId) => {
              if (busy || sceneId === scene.id) return;
              void commands.run({ type: "setActiveScene", projectId, sceneId: String(sceneId) });
            }}
          >
            {state.scenes.map((entry) => (
              <MenuRadioItem key={entry.id} value={entry.id} disabled={busy} closeOnClick>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 truncate">{entry.venue}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {messages(DATA_SOURCE_LABELS[entry.source])}
                  </span>
                  {entry.sample ? (
                    <Badge variant="warning" size="sm">
                      <T>SAMPLE</T>
                    </Badge>
                  ) : null}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
