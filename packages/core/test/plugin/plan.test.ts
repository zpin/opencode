import { describe, expect } from "bun:test"
import { ToolFailure } from "@opencode/ai/effect"
import { DateTime, Effect, Option, Types } from "effect"
import type { ToolHooks } from "@opencode/plugin/effect/tool"
import { Agent } from "@opencode/core/agent"
import { Environment } from "@opencode/core/environment/index"
import { PlanPlugin } from "@opencode/core/plugin/plan"
import { Permission } from "@opencode/core/permission"
import { Session } from "@opencode/core/session"
import { modeHeaders } from "@opencode/core/session/model-request"
import { SessionMessage } from "@opencode/core/session/message"
import { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import path from "path"
import { it } from "../lib/effect"
import { host } from "./host"

const sessionID = Session.ID.make("ses_plan_test")
const plan = Agent.ID.make("plan")
const home = "/home/plan-test"
const planDirectory = path.join(home, ".opencode", "plan")

/** Runs the plan plugin against stubbed domains, capturing the plan agent and the tool hook. */
const run = Effect.fnUntraced(function* () {
  let toolHook: ((input: ToolHooks["execute.after"]) => Effect.Effect<void>) | undefined
  const defaults = Agent.Info.default(plan)
  const planAgent: Types.DeepMutable<Agent.Info> = {
    ...defaults,
    permissions: [...defaults.permissions],
  }
  const driver = Environment.makeMemoryDriver()
  yield* PlanPlugin.Plugin.effect(
    host({
      agent: {
        get: () => Effect.die("unused agent.get"),
        list: () => Effect.die("unused agent.list"),
        reload: () => Effect.die("unused agent.reload"),
        transform: (callback) => {
          callback({
            list: () => [planAgent],
            get: (id) => (id === plan ? planAgent : undefined),
            default: () => {},
            update: (id, update) => {
              if (id === plan) update(planAgent)
            },
            remove: () => {},
          })
          return Effect.succeed({ dispose: Effect.void })
        },
      },
      tool: {
        transform: () => Effect.die("unused tool.transform"),
        reload: () => Effect.die("unused tool.reload"),
        list: () => Effect.die("unused tool.list"),
        hook: (name, callback) => {
          if (name === "execute.after") {
            // Hook names and callbacks are correlated, but TypeScript does not narrow this generic registration API.
            // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
            toolHook = callback as unknown as (input: ToolHooks["execute.after"]) => Effect.Effect<void>
          }
          return Effect.succeed({ dispose: Effect.void })
        },
      },
    }),
  ).pipe(
    Effect.provideService(Global.Service, Global.Service.of({ ...Global.make(), home })),
    Effect.provideService(Environment.Service, Environment.make(Environment.localID, driver)),
  )
  if (!toolHook) return yield* Effect.die("plan plugin did not register a tool hook")
  return { toolHook, files: Environment.makeFiles(driver), planAgent }
})

type ToolErrorEvent = Extract<ToolHooks["execute.after"], { readonly status: "error" }>

const toolError = (tool: "edit" | "write" | "patch", error: Tool.Error): ToolErrorEvent => ({
  tool,
  codemode: false,
  input: {},
  sessionID,
  agent: plan,
  messageID: SessionMessage.ID.make("msg_plan_tool"),
  id: Tool.CallID.make("call_plan_tool"),
  status: "error",
  error,
})

describe("plan plugin instructions", () => {
  it.effect("keeps mode headers stable across repeated switches", () =>
    Effect.sync(() => {
      const build = Agent.ID.make("build")
      const base = { id: SessionMessage.ID.create(), time: { created: DateTime.makeUnsafe(1) } }
      const user = SessionMessage.User.make({ ...base, type: "user", text: "hello" })
      const select = (agent: Agent.ID) => SessionMessage.AgentSelected.make({ ...base, type: "agent-switched", agent })
      const history = [user, select(plan), user, user]
      const prior = modeHeaders(history, plan)
      const next = modeHeaders([...history, select(build), user], build)
      expect(next.slice(0, prior.length)).toEqual(prior)
      expect(next.filter(Boolean)).toEqual([
        "<system-reminder>Mode: BUILD</system-reminder>",
        "<system-reminder>Mode: PLAN (mode changed this turn)</system-reminder>",
        "<system-reminder>Mode: PLAN</system-reminder>",
        "<system-reminder>Mode: BUILD (mode changed this turn)</system-reminder>",
      ])
    }),
  )

  it.effect("defines static mode rules without repeated Plan instructions", () =>
    Effect.gen(function* () {
      const { planAgent } = yield* run()
      expect(planAgent.system).toBeUndefined()
      expect(planAgent.instructions).toBeUndefined()
      expect(PlanPlugin.modes(home)).toContain("use the `question` tool when available")
      expect(PlanPlugin.modes(home)).toContain(`explicitly requested plan files in ${planDirectory}`)
    }),
  )
})

describe("plan plugin mutations", () => {
  it.effect("does not create the Plan directory during activation", () =>
    Effect.gen(function* () {
      const { files } = yield* run()
      expect(Option.isNone(yield* files.stat(planDirectory).pipe(Effect.option))).toBe(true)
    }),
  )

  it.effect("allows edits only inside the Plan directory", () =>
    Effect.gen(function* () {
      const { planAgent } = yield* run()
      expect(Permission.evaluate("edit", path.join(planDirectory, "work.md"), planAgent.permissions).effect).toBe(
        "allow",
      )
      expect(Permission.evaluate("edit", "/workspace/source.ts", planAgent.permissions).effect).toBe("deny")
      expect(Permission.evaluate("edit", "source.ts", planAgent.permissions).effect).toBe("deny")
    }),
  )

  it.effect("allows external directories without asking", () =>
    Effect.gen(function* () {
      const { planAgent } = yield* run()
      expect(
        Permission.evaluate("external_directory", path.join(planDirectory, "*"), planAgent.permissions).effect,
      ).toBe("allow")
      expect(Permission.evaluate("external_directory", "/outside/*", planAgent.permissions).effect).toBe("allow")
    }),
  )

  it.effect("rewrites blocked mutation failures with the Plan directory", () =>
    Effect.gen(function* () {
      const { toolHook } = yield* run()
      for (const tool of ["edit", "write", "patch"] as const) {
        const event = toolError(
          tool,
          new ToolFailure({
            message: "Unable to modify file",
            error: new Permission.BlockedError({
              rules: [],
              permission: "edit",
              resources: ["source.ts"],
            }),
          }),
        )
        yield* toolHook(event)
        expect(event.error.message).toContain("outside the Plan directory")
        expect(event.error.message).toContain(planDirectory)
      }
    }),
  )

  it.effect("preserves mutation failures unrelated to permissions", () =>
    Effect.gen(function* () {
      const { toolHook } = yield* run()
      const error = new ToolFailure({ message: "oldString was not found" })
      const event = toolError("edit", error)
      yield* toolHook(event)
      expect(event.error).toBe(error)
    }),
  )
})
