import { describe, expect, it } from "@effect/vitest";
import type { NightshiftCommand, NightshiftModelsState, ProjectId } from "@t3tools/contracts";
import {
  buildFixedScript,
  fixedScriptKind,
  fixedScriptParts,
} from "@t3tools/shared/nightshift/fixedScripts";
import { composeModelPrompt } from "@t3tools/shared/nightshift/models";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { enabled, layerTest, setup, startService } from "./NightshiftService.testkit.ts";
import { INTERRUPTED } from "./nightshiftModels.ts";
import { STUDIO_READ_TOOLS, STUDIO_SANDBOX_WRITE_TOOLS } from "./studioCapabilities.ts";
import { NOT_DRAWING } from "./studioViews.ts";
import {
  NO_BOUNDS,
  boundsOf,
  generationFrom,
  instancePathFrom,
  jobIdFrom,
  jobStatusFrom,
} from "./studioSandbox.ts";

const FAKE = new URL("./testing/fakeStudioMcp.mjs", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

const S1 = "studio-game";
const S2 = "studio-sandbox";
const EDIT_STATE = ["- Current Studio Mode: Edit", "- Available DataModels: Edit"].join("\n");
const GAME = { id: S1, name: "Heist", file: "Heist.rbxl", mode: "Edit" };
const SANDBOX = { id: S2, name: "Scratch", file: "Scratch.rbxl", mode: "Edit" };
const GENERATED = {
  path: "Workspace.Generated",
  name: "Generated",
  className: "Model",
  properties: { "WorldPivot.Position": "10, 5, -4", Size: "4, 10, 6" },
};
const SCENARIO = {
  tools: [
    "list_roblox_studios",
    "get_studio_state",
    "inspect_instance",
    "screen_capture",
    "execute_luau",
    ...STUDIO_SANDBOX_WRITE_TOOLS,
  ],
  fixedScripts: { paths: fixedScriptParts("paths"), arrange: fixedScriptParts("arrange") },
  studios: [GAME, SANDBOX],
  states: { [S2]: EDIT_STATE },
  instances: { [S2]: { "Workspace.Generated": GENERATED } },
};
const CORNERS = ["north-east", "south-east", "south-west", "north-west"];
// Studio's reply, live, when its window is hidden behind other windows.
const HIDDEN_STUDIO_ERROR =
  "Screen capture failed: the screenshot did not complete within 15000 ms. The Studio viewport may not be rendering (for example when the window is minimized or hidden), or another screenshot request outside screen_capture may have replaced this one";
const LANTERN_ID = "775f5d9c-d0f7-410c-aaf4-06cf0415cc8c";
const LANTERN_ATTRIBUTES = [
  { name: "GlowColor", value: "1, 0.66, 0.31" },
  { name: "StoneMaterial", value: "Concrete" },
  { name: "StoneColor", value: "0.70, 0.72, 0.70" },
];
// inspect_instance on a generated procedural model, as the live server returns it.
const lantern = (generationId: string, pivot: string) => ({
  path: "Workspace.JapaneseLantern",
  name: "JapaneseLantern",
  className: "ProceduralModel",
  attributes: {
    GlowColor: "1, 0.66, 0.31",
    RBX_AI_GENERATED: true,
    RBX_AI_GENERATION_ID: generationId,
    RBX_AI_MODEL_FLOW: "procedural",
  },
  properties: { "WorldPivot.Position": pivot, Size: "4, 10, 4" },
});

type Request = { method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
type Models = NightshiftModelsState;

const started = Effect.fn("NightshiftModelsTest.started")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const project = yield* setup(name);
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "nightshift-models-fake-" });
  const scenarioFile = path.join(scratch, "scenario.json");
  const log = path.join(scratch, "log.jsonl");
  const writeScenario = (changes: Record<string, unknown> = {}) =>
    fs.writeFileString(scenarioFile, JSON.stringify({ ...SCENARIO, log, ...changes }));
  yield* writeScenario();
  const { projectId } = project;
  const connect = {
    type: "connectStudio",
    projectId,
    command: { command: process.execPath, args: [FAKE, scenarioFile] },
  } as const satisfies NightshiftCommand;
  yield* project.execute({ type: "enable", projectId, name: "Heist" });
  const models = (state: Parameters<typeof enabled>[0]) => enabled(state).models!;
  const run = (command: NightshiftCommand) => project.execute(command).pipe(Effect.map(models));
  // The first snapshot where `done` holds; jobs finish in the background.
  const until = (done: (models: Models) => boolean, service = project.service) =>
    service
      .subscribe(projectId)
      .pipe(
        Stream.map(models),
        Stream.filter(done),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.timeout("20 seconds"),
      );
  const calls = () =>
    fs.readFileString(log).pipe(
      Effect.map((text) =>
        text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Request)
          .filter((request) => request.method === "tools/call"),
      ),
    );
  return { ...project, writeScenario, connect, run, until, calls, models };
});

const generate = (projectId: ProjectId, art = "", fields: Record<string, unknown> = {}) =>
  ({
    type: "generateModel",
    projectId,
    name: "Guard booth",
    kind: "procedural",
    prompt: "A small guard booth",
    expectedPrompt: composeModelPrompt("A small guard booth", [], art),
    ...fields,
  }) as NightshiftCommand;

const versionOf = (models: Models, index = 0, version?: number) => {
  const entry = models.models[index]!;
  return entry.versions.find((v) => v.version === (version ?? entry.model.currentVersion))!;
};

it.layer(layerTest)("Nightshift sandbox and models", (it) => {
  describe("allowlists", () => {
    it("keeps the write list apart from the read list, and exactly four tools", () => {
      expect(STUDIO_SANDBOX_WRITE_TOOLS).toEqual([
        "generate_procedural_model",
        "generate_mesh",
        "generate_texture",
        "wait_job_finished",
      ]);
      expect(STUDIO_READ_TOOLS.filter((tool) => STUDIO_SANDBOX_WRITE_TOOLS.includes(tool))).toEqual(
        [],
      );
      // Luau goes only through the fixed-script path, never through either list.
      expect([...STUDIO_READ_TOOLS, ...STUDIO_SANDBOX_WRITE_TOOLS]).not.toContain("execute_luau");
    });
  });

  describe("reading Studio's undocumented replies", () => {
    it("takes a job id, a status and one instance path, and gives up rather than guess", () => {
      expect(jobIdFrom('{"jobId":"abc-1"}')).toBe("abc-1");
      expect(jobIdFrom("Started. Job ID: 7f3e2a")).toBe("7f3e2a");
      expect(jobIdFrom('{"jobId":"../../evil"}')).toBeUndefined();
      expect(jobIdFrom("Generated the model.")).toBeUndefined();
      expect(jobStatusFrom('{"status":"Completed"}')).toBe("completed");
      expect(jobStatusFrom("Status: Cancelled")).toBe("cancelled");
      expect(jobStatusFrom("Job is Running")).toBe("running");
      expect(jobStatusFrom("Running ... Completed")).toBe("unknown");
      expect(jobStatusFrom("")).toBe("unknown");
      expect(instancePathFrom('{"result":{"instancePath":"game.Workspace.Booth"}}')).toBe(
        "Workspace.Booth",
      );
      expect(instancePathFrom("Inserted Workspace.Booth into the place")).toBe("Workspace.Booth");
      expect(instancePathFrom("Workspace.A and Workspace.B")).toBeUndefined();
      expect(instancePathFrom('{"path":"C:/Windows/system32"}')).toBeUndefined();
      expect(boundsOf({ Position: "1, 2, 3", Size: [4, 5, 6] })).toEqual({
        center: [1, 2, 3],
        size: [4, 5, 6],
      });
      expect(boundsOf({ Position: "1, 2, 3" })).toBeNull();
      // The live replies of wait_job_finished for a procedural model.
      expect(
        jobStatusFrom(
          '{"status":"Running"}Job b2de4628-0241-4e11-9449-fc33bb12c4ed is still running. Call wait_job_finished again to keep waiting.',
        ),
      ).toBe("running");
      const done = JSON.stringify({
        status: "Completed",
        jobResult: {
          structuredContent: { generationName: "JapaneseLantern", generationId: LANTERN_ID },
          isError: false,
        },
      });
      expect(jobStatusFrom(done)).toBe("completed");
      expect(instancePathFrom(done)).toBeUndefined();
      expect(generationFrom(done)).toEqual({ path: "Workspace.JapaneseLantern", id: LANTERN_ID });
      expect(generationFrom(done.replace("JapaneseLantern", "../Evil"))).toBeUndefined();
      expect(generationFrom('{"generationName":"Lantern"}')).toBeUndefined();
    });
  });

  it.effect("designates the sandbox only on a scratch place, and clears it at any time", () =>
    Effect.gen(function* () {
      const { projectId, run, failure, connect, file } = yield* started("models-designate");
      const fs = yield* FileSystem.FileSystem;
      expect(yield* failure({ type: "designateSandbox", projectId, studioId: S2 })).toMatchObject({
        reason: "studio-not-connected",
      });
      yield* run(connect);
      yield* run({ type: "bindStudio", projectId, studioId: S1 });
      // The game place itself.
      expect(yield* failure({ type: "designateSandbox", projectId, studioId: S1 })).toMatchObject({
        reason: "wrong-place",
      });
      const designated = yield* run({ type: "designateSandbox", projectId, studioId: S2 });
      expect(designated.sandbox).toMatchObject({
        studioId: S2,
        name: "Scratch",
        file: "Scratch.rbxl",
      });
      expect(designated.sandboxStatus).toBe("ok");
      expect(designated.sandboxMode).toBe("Edit");
      expect(
        yield* failure({ type: "designateSandbox", projectId, studioId: "gone" }),
      ).toMatchObject({
        reason: "binding-stale",
      });
      const cleared = yield* run({ type: "clearSandbox", projectId });
      expect(cleared.sandbox).toBeNull();
      expect(yield* fs.exists(file("sandbox.json"))).toBe(false);
      // Clearing again, and after a disconnect, is always allowed.
      yield* run({ type: "disconnectStudio", projectId });
      expect((yield* run({ type: "clearSandbox", projectId })).sandboxStatus).toBe("none");
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("generates, polls to ready with pictures, changes and picks versions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { projectId, run, failure, connect, until, calls, file, readText } =
        yield* started("models-generate");
      yield* run(connect);
      yield* run({ type: "bindStudio", projectId, studioId: S1 });
      expect(yield* failure(generate(projectId))).toMatchObject({
        reason: "binding-stale",
        detail: "Mark a sandbox place in the Studio tab first.",
      });
      yield* run({ type: "designateSandbox", projectId, studioId: S2 });
      yield* run({ type: "setArtDirection", projectId, text: " muted 1950s palette " });

      // The prompt shown must be the one sent: here it lacks the art direction.
      expect(yield* failure(generate(projectId))).toMatchObject({ reason: "invalid-input" });
      expect(yield* fs.exists(file("models"))).toBe(false);

      const art = "muted 1950s palette";
      const sent = yield* run(generate(projectId, art));
      expect(sent.artDirection).toBe(art);
      expect(sent.generationsToday).toBe(1);
      expect(sent.models).toHaveLength(1);
      const first = versionOf(sent);
      expect(first).toMatchObject({
        version: 1,
        state: "generating",
        jobId: "job-1",
        prompt: "A small guard booth. Art direction: muted 1950s palette",
        tool: "generate_procedural_model",
        generatedBy: "user",
        studioId: S2,
      });

      // Studio's live procedural reply names no path: the instance is found by its generation.
      const ready = yield* until((models) => versionOf(models).state === "ready");
      const v1 = versionOf(ready);
      expect(v1).toMatchObject({
        instancePath: "Workspace.JapaneseLantern",
        views: expect.any(Array),
        attributes: LANTERN_ATTRIBUTES,
      });
      expect(v1.viewsNote).toBeUndefined();
      // Moved to its own spot before the pictures: pad 0, 60 studs east of the spawn.
      expect(v1).toMatchObject({ pad: 0, generationId: LANTERN_ID });
      expect(v1.padNote).toBeUndefined();
      expect(v1.views.map((view) => [view.name, view.file, view.width])).toEqual(
        CORNERS.map((name) => [name, `${name}.jpg`, 8]),
      );
      expect(v1.rawReply).toContain("Completed");
      const modelId = ready.models[0]!.model.id;
      for (const name of CORNERS) {
        expect(yield* fs.exists(file(`models/${modelId}/versions/1/views/${name}.jpg`))).toBe(true);
      }

      // Writes went to the sandbox session only, with a short wait; pictures from the sandbox.
      const sentCalls = yield* calls();
      const writes = sentCalls.filter((call) =>
        STUDIO_SANDBOX_WRITE_TOOLS.includes(call.params!.name!),
      );
      expect(writes.map((call) => call.params!.name)).toEqual([
        "generate_procedural_model",
        "wait_job_finished",
        "wait_job_finished",
      ]);
      expect(writes[0]!.params!.arguments).toEqual({
        prompt: "A small guard booth. Art direction: muted 1950s palette",
        async: true,
        studio_id: S2,
      });
      expect(writes[1]!.params!.arguments).toEqual({ jobId: "job-1", timeout: 5, studio_id: S2 });
      const captures = sentCalls.filter((call) => call.params!.name === "screen_capture");
      expect(captures).toHaveLength(4);
      expect(captures.every((call) => call.params!.arguments!.studio_id === S2)).toBe(true);
      expect(captures[0]!.params!.arguments!.look_at_position).toEqual([60, 5, 0]);
      const scripts = sentCalls.filter((call) => call.params!.name === "execute_luau");
      expect(scripts.map((call) => call.params!.arguments)).toEqual([
        {
          code: (
            buildFixedScript("arrange", {
              name: "JapaneseLantern",
              generationId: LANTERN_ID,
              x: 60,
              z: 0,
            }) as { code: string }
          ).code,
          datamodel_type: "Edit",
          studio_id: S2,
        },
      ]);
      expect(
        sentCalls
          .filter((call) => call.params!.name === "inspect_instance")
          .map((call) => call.params!.arguments),
      ).toEqual([
        { studio_id: S2, path: "Workspace.JapaneseLantern" },
        { studio_id: S2, path: "Workspace.Camera" },
      ]);

      // Every write is in the sandbox log, with its arguments and result.
      const logged = (yield* readText("sandbox-log.jsonl"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(logged.map((line) => [line.tool, line.result, line.session])).toEqual([
        ["generate_procedural_model", "ok", S2],
        ["wait_job_finished", "ok", S2],
        ["wait_job_finished", "ok", S2],
        ["execute_luau", "ok", S2],
      ]);
      expect(logged[0]!.arguments).toMatchObject({ async: true });
      expect(logged[3]!.arguments).toEqual({
        script: "arrange",
        name: "JapaneseLantern",
        generationId: LANTERN_ID,
        x: 60,
        z: 0,
      });

      // A change composes the prompt from the base and every change, as a new version.
      const changePrompt = composeModelPrompt("A small guard booth", ["taller roof"], art);
      expect(changePrompt).toBe(
        "A small guard booth. Changes: taller roof. Art direction: muted 1950s palette",
      );
      yield* run({
        type: "changeModel",
        projectId,
        modelId,
        change: "taller roof",
        expectedPrompt: changePrompt,
      });
      const changed = yield* until((models) => versionOf(models, 0, 2)?.state === "ready");
      expect(changed.models[0]!.model.currentVersion).toBe(2);
      expect(changed.models[0]!.versionCount).toBe(2);
      expect(versionOf(changed, 0, 2)).toMatchObject({
        changes: ["taller roof"],
        prompt: changePrompt,
        pad: 1,
      });
      // A slot is the version's for good.
      expect(versionOf(changed, 0, 1).pad).toBe(0);
      expect(versionOf(changed, 0, 1).prompt).toBe(first.prompt);

      const picked = yield* run({ type: "useModelVersion", projectId, modelId, version: 1 });
      expect(picked.models[0]!.model.currentVersion).toBe(1);
      expect(
        yield* failure({ type: "useModelVersion", projectId, modelId, version: 9 }),
      ).toMatchObject({ reason: "invalid-input" });
      // Only a mesh is re-textured.
      expect(
        yield* failure({
          type: "retextureModel",
          projectId,
          modelId,
          version: 1,
          text: "rusty",
          expectedPrompt: composeModelPrompt("rusty", [], art),
        }),
      ).toMatchObject({ reason: "invalid-input", detail: "Only a mesh can be re-textured." });
      expect((yield* run({ type: "refreshStudios", projectId })).generationsToday).toBe(2);
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect(
    "keeps a generation's path only when Studio confirms its id, and no blank pictures",
    () =>
      Effect.gen(function* () {
        const { projectId, run, failure, connect, until, calls, snapshot, writeScenario } =
          yield* started("models-lantern");
        yield* run(connect);
        yield* run({ type: "designateSandbox", projectId, studioId: S2 });
        const next = (name: string) =>
          Effect.gen(function* () {
            yield* run(generate(projectId, "", { name }));
            return versionOf(yield* until((models) => versionOf(models).state !== "generating"));
          });

        // An instance at that path from another generation is not this model.
        yield* writeScenario({
          instances: { [S2]: { "Workspace.JapaneseLantern": lantern("someone-else", "1, 1, 1") } },
        });
        const other = yield* next("Other");
        expect(other).toMatchObject({ state: "ready", views: [], viewsNote: NO_BOUNDS });
        expect(other.instancePath).toBeUndefined();
        expect(other.attributes).toBeUndefined();

        // Several instances at that path: the one carrying the id is pictured.
        yield* writeScenario({
          instances: {
            [S2]: {
              "Workspace.JapaneseLantern": {
                matches: [lantern("older", "50, 5, 50"), lantern(LANTERN_ID, "-8, 5, 3")],
                count: 2,
              },
            },
          },
        });
        const picked = yield* next("Picked");
        expect(picked).toMatchObject({
          state: "ready",
          instancePath: "Workspace.JapaneseLantern",
          attributes: [{ name: "GlowColor", value: "1, 0.66, 0.31" }],
        });
        expect(picked.views).toHaveLength(4);

        // A minimized Studio: the version is ready with no pictures and says why.
        yield* writeScenario({ image: "blank" });
        const blank = yield* next("Blank");
        expect(blank).toMatchObject({
          state: "ready",
          instancePath: "Workspace.JapaneseLantern",
          views: [],
          viewsNote: NOT_DRAWING,
          attributes: LANTERN_ATTRIBUTES,
        });

        // A Studio hidden behind other windows: its error stops at the first picture, the
        // version is ready with the same note, and the connection stays.
        yield* writeScenario({ errorOn: "screen_capture", errorText: HIDDEN_STUDIO_ERROR });
        const before = (yield* calls()).filter((c) => c.params!.name === "screen_capture").length;
        const hidden = yield* next("Hidden");
        expect(hidden).toMatchObject({ state: "ready", views: [], viewsNote: NOT_DRAWING });
        expect((yield* calls()).filter((c) => c.params!.name === "screen_capture")).toHaveLength(
          before + 1,
        );
        const state = enabled(yield* snapshot());
        expect(state.studio.status).toBe("connected");
        const modelId = state.models!.models[0]!.model.id;
        const retake = {
          type: "retakeModelPictures",
          projectId,
          modelId,
          version: 1,
        } as const satisfies NightshiftCommand;

        // Taking them again while Studio is still hidden changes nothing and says why.
        expect(yield* failure(retake)).toMatchObject({
          reason: "studio-failed",
          detail: NOT_DRAWING,
        });
        expect(versionOf(yield* run({ type: "refreshStudios", projectId }))).toMatchObject({
          views: [],
          viewsNote: NOT_DRAWING,
        });

        // Once the window shows, Retake pictures stores them and clears the note, in place.
        yield* writeScenario();
        const arranged = (yield* calls()).filter((c) => c.params!.name === "execute_luau").length;
        const retaken = versionOf(yield* run(retake));
        expect(retaken.state).toBe("ready");
        expect(retaken.views.map((view) => view.name)).toEqual(CORNERS);
        expect(retaken.viewsNote).toBeUndefined();
        expect((yield* calls()).filter((c) => c.params!.name === "execute_luau")).toHaveLength(
          arranged,
        );
        // A version without a confirmed instance path has nothing to take pictures of.
        const otherId = state.models!.models.find((entry) => entry.model.name === "Other")!.model
          .id;
        expect(yield* failure({ ...retake, modelId: otherId })).toMatchObject({
          reason: "invalid-input",
        });
      }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect(
    "re-textures a mesh, records failures and unreadable replies, and pictures nothing without bounds",
    () =>
      Effect.gen(function* () {
        const { projectId, run, connect, until, calls, writeScenario } =
          yield* started("models-mesh");
        yield* run(connect);
        yield* run({ type: "designateSandbox", projectId, studioId: S2 });
        yield* run(
          generate(projectId, "", {
            name: "Crate",
            kind: "mesh",
            prompt: "A wooden crate",
            expectedPrompt: "A wooden crate",
            size: { x: 2, y: 2, z: 2 },
            maxTriangles: 500,
          }),
        );
        const mesh = yield* until((models) => versionOf(models).state === "ready");
        const modelId = mesh.models[0]!.model.id;
        yield* run({
          type: "retextureModel",
          projectId,
          modelId,
          version: 1,
          text: "rusty metal",
          expectedPrompt: "rusty metal",
        });
        const textured = yield* until((models) => versionOf(models, 0, 2)?.state === "ready");
        expect(versionOf(textured, 0, 2)).toMatchObject({
          textureOnly: true,
          textureText: "rusty metal",
          tool: "generate_texture",
          basePrompt: "A wooden crate",
          parameters: { size: { x: 2, y: 2, z: 2 }, maxTriangles: 500 },
        });
        const sent = (yield* calls()).filter((call) => call.params!.name!.startsWith("generate_"));
        expect(sent.map((call) => call.params!.arguments)).toEqual([
          {
            textPrompt: "A wooden crate",
            async: true,
            size: { x: 2, y: 2, z: 2 },
            maxTriangles: 500,
            studio_id: S2,
          },
          {
            instance_path: "Workspace.Generated",
            textPrompt: "rusty metal",
            async: true,
            studio_id: S2,
          },
        ]);

        // Studio says the job failed.
        yield* writeScenario({ waitReplies: ["Status: Failed (quota)"] });
        yield* run(generate(projectId, "", { name: "Broken" }));
        const failed = yield* until((models) => versionOf(models).state !== "generating");
        expect(versionOf(failed)).toMatchObject({ state: "failed" });
        expect(versionOf(failed).error).toContain("Studio reported the job failed");

        // A reply Nightshift cannot read is unknown, never ready.
        yield* writeScenario({ waitReplies: ["the job did a thing"] });
        yield* run(generate(projectId, "", { name: "Odd" }));
        const odd = yield* until((models) => versionOf(models).state !== "generating");
        expect(versionOf(odd)).toMatchObject({ state: "unknown" });

        // A completed job whose instance has no size is ready, with no pictures and a note.
        yield* writeScenario({
          instances: {
            [S2]: {
              "Workspace.Generated": { ...GENERATED, properties: {} },
              "Workspace.JapaneseLantern": { ...lantern(LANTERN_ID, "0, 0, 0"), properties: {} },
            },
          },
        });
        yield* run(generate(projectId, "", { name: "Flat" }));
        const flat = yield* until((models) => versionOf(models).state !== "generating");
        expect(versionOf(flat)).toMatchObject({ state: "ready", views: [], viewsNote: NO_BOUNDS });
      }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect(
    "keeps a version ready where it was when it cannot be moved, then gives it a spot",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { projectId, run, connect, until, calls, writeScenario, file, readText } =
          yield* started("models-pads");
        // This Studio rejects every script, as one with another execute_luau would.
        yield* writeScenario({ fixedScripts: {} });
        yield* run(connect);
        yield* run({ type: "designateSandbox", projectId, studioId: S2 });
        yield* run(generate(projectId));
        const stuck = versionOf(yield* until((models) => versionOf(models).state === "ready"));
        expect(stuck.pad).toBeUndefined();
        expect(stuck.padNote).toContain("Could not move this version to its own spot: ");
        expect(stuck.views).toHaveLength(4);
        const pictured = (yield* calls()).filter((call) => call.params!.name === "screen_capture");
        expect(pictured[0]!.params!.arguments!.look_at_position).toEqual([0.55, 5, 0.89]);

        // An older record without the stored id: the generation is read from Studio's reply.
        const modelId = (yield* run({ type: "refreshStudios", projectId })).models[0]!.model.id;
        const record = JSON.parse(yield* readText(`models/${modelId}/versions/1/version.json`));
        delete record.generationId;
        yield* fs.writeFileString(
          file(`models/${modelId}/versions/1/version.json`),
          JSON.stringify(record),
        );

        yield* writeScenario();
        const arranged = yield* run({ type: "arrangeModels", projectId });
        expect(versionOf(arranged)).toMatchObject({
          pad: 1,
          generationId: LANTERN_ID,
          state: "ready",
        });
        expect(versionOf(arranged).padNote).toBeUndefined();
        expect(versionOf(arranged).views).toHaveLength(4);
        const retaken = (yield* calls()).filter((call) => call.params!.name === "screen_capture");
        expect(retaken.at(-1)!.params!.arguments!.look_at_position).toEqual([100, 5, 0]);
        // Nothing left without a spot: arranging again sends nothing.
        const before = (yield* calls()).length;
        yield* run({ type: "arrangeModels", projectId });
        expect((yield* calls()).length).toBe(before);
        // Every script sent was Nightshift's own.
        for (const call of (yield* calls()).filter((c) => c.params!.name === "execute_luau")) {
          expect(fixedScriptKind(String(call.params!.arguments!.code))).toBe("arrange");
        }
      }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("arranges only through the sandbox guard, logging each refusal", () =>
    Effect.gen(function* () {
      const { projectId, run, failure, connect, writeScenario, calls, until, readText } =
        yield* started("models-arrange-guard");
      yield* run(connect);
      expect(yield* failure({ type: "arrangeModels", projectId })).toMatchObject({
        reason: "binding-stale",
        detail: "Mark a sandbox place in the Studio tab first.",
      });
      yield* run({ type: "designateSandbox", projectId, studioId: S2 });
      // A version that could not be moved when it finished, so it still needs a spot.
      yield* writeScenario({ fixedScripts: {} });
      yield* run(generate(projectId));
      yield* until((models) => versionOf(models).state === "ready");
      yield* writeScenario();
      const sentBefore = (yield* calls()).filter((call) => call.params!.name === "execute_luau");

      const refused = (studios: unknown, reason: string) =>
        Effect.gen(function* () {
          yield* writeScenario({ studios });
          expect(yield* failure({ type: "arrangeModels", projectId })).toMatchObject({ reason });
        });
      yield* refused([GAME, { ...SANDBOX, mode: "Play" }], "studio-failed");
      yield* refused([GAME], "binding-stale");
      yield* refused([GAME, { ...SANDBOX, name: "Other", file: "Other.rbxl" }], "binding-mismatch");
      // The game is bound to the sandbox's place.
      yield* writeScenario({ studios: [GAME, SANDBOX, { ...SANDBOX, id: "studio-copy" }] });
      yield* run({ type: "bindStudio", projectId, studioId: "studio-copy" });
      expect(yield* failure({ type: "arrangeModels", projectId })).toMatchObject({
        reason: "wrong-place",
      });

      // Nothing was sent after a refusal, and each refusal is in the sandbox log.
      const sentAfter = (yield* calls()).filter((call) => call.params!.name === "execute_luau");
      expect(sentAfter).toHaveLength(sentBefore.length);
      const refusals = (yield* readText("sandbox-log.jsonl"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { tool: string; result: string })
        .filter((line) => line.tool === "execute_luau" && line.result === "refused");
      expect(refusals).toHaveLength(4);
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("refuses every write the sandbox rules do not allow, writing nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { projectId, run, failure, connect, writeScenario, calls, file } =
        yield* started("models-refusals");
      yield* run(connect);
      yield* run({ type: "designateSandbox", projectId, studioId: S2 });
      const refused = (studios: unknown, reason: string, extra: Record<string, unknown> = {}) =>
        Effect.gen(function* () {
          yield* writeScenario({ studios, ...extra });
          expect(yield* failure(generate(projectId))).toMatchObject({ reason });
        });
      // Play mode, the session gone, another place open in it, and a list that cannot be read.
      yield* refused([GAME, { ...SANDBOX, mode: "Play" }], "studio-failed");
      yield* refused([GAME], "binding-stale");
      yield* refused([GAME, { ...SANDBOX, name: "Other", file: "Other.rbxl" }], "binding-mismatch");
      yield* refused([GAME, SANDBOX], "studio-failed", { errorOn: "list_roblox_studios" });
      // The game is bound to the sandbox's place after it was designated.
      yield* writeScenario({ studios: [GAME, SANDBOX, { ...SANDBOX, id: "studio-copy" }] });
      yield* run({ type: "bindStudio", projectId, studioId: "studio-copy" });
      expect(yield* failure(generate(projectId))).toMatchObject({ reason: "wrong-place" });
      yield* run({ type: "unbindStudio", projectId });
      // Not connected.
      yield* run({ type: "disconnectStudio", projectId });
      expect(yield* failure(generate(projectId))).toMatchObject({ reason: "studio-not-connected" });

      expect(yield* fs.exists(file("models"))).toBe(false);
      expect(
        (yield* calls()).some((call) => STUDIO_SANDBOX_WRITE_TOOLS.includes(call.params!.name!)),
      ).toBe(false);
      const log = (yield* fs.readFileString(file("sandbox-log.jsonl"))).trim().split("\n");
      expect(
        log.every((line) => (JSON.parse(line) as { result: string }).result === "refused"),
      ).toBe(true);
    }).pipe(Effect.scoped, TestClock.withLive),
  );

  it.effect("caps jobs at two and generations per day, and a restart leaves jobs unknown", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { projectId, run, failure, connect, writeScenario, file, until } =
        yield* started("models-caps");
      yield* writeScenario({ waitReplies: ["Status: Running"] });
      yield* run(connect);
      yield* run({ type: "designateSandbox", projectId, studioId: S2 });
      yield* run(generate(projectId));
      const two = yield* run(generate(projectId, "", { name: "Second" }));
      expect(two.running).toBe(2);
      expect(yield* failure(generate(projectId, "", { name: "Third" }))).toMatchObject({
        reason: "invalid-input",
        detail: "2 generations are already running. Wait for one to finish.",
      });

      // A server restart: the new process polls nothing, so those jobs are unknown.
      const restarted = yield* startService;
      const after = yield* until((models) => models.models.length === 2, restarted);
      expect(
        after.models.map((entry) => versionOf(after, after.models.indexOf(entry)).state),
      ).toEqual(["unknown", "unknown"]);
      expect(versionOf(after).error).toBe(INTERRUPTED);
      expect(after.running).toBe(0);

      // The daily cap, read from generation.json.
      const today = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
      yield* fs.writeFileString(
        file("generation.json"),
        JSON.stringify({ schemaVersion: 1, dailyCap: 2, day: today, count: 2 }),
      );
      const capped = yield* restarted
        .execute(generate(projectId, "", { name: "Fourth" }))
        .pipe(Effect.flip);
      expect(capped).toMatchObject({ reason: "invalid-input" });
      expect(capped.detail).toContain("All 2 generations for today are used");
    }).pipe(Effect.scoped, TestClock.withLive),
  );
});
