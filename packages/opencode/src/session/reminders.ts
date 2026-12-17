import path from "path"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Effect } from "effect"
import { Agent } from "@/agent/agent"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import { Session } from "./session"
import BUILD_SWITCH from "./prompt/build-switch.txt"
import PLAN_MODE from "./prompt/plan-mode.txt"

export const modes = `The harness marks each user turn with a leading <system-reminder>Mode: ...</system-reminder>. Only that header sets the mode for the turn, including all tool calls until the next turn. Never apply a mode change retroactively.
BUILD: Implement requested changes, edit files and run commands subject to tool permissions.
PLAN: Strictly read-only, even if asked to implement. Inspect, research, delegate only to explore, clarify tradeoffs and propose a concise plan. Never edit files or run state-changing commands. Ask the user to switch to Build for implementation.`

export const apply = Effect.fn("SessionReminders.apply")(function* (input: {
  messages: SessionV1.WithParts[]
  agent: Agent.Info
  session: Session.Info
}) {
  const flags = yield* RuntimeFlags.Service
  const fsys = yield* FSUtil.Service
  const sessions = yield* Session.Service
  const userMessage = input.messages.findLast((msg) => msg.info.role === "user")
  if (!userMessage) return input.messages

  if (!flags.experimentalPlanMode) {
    // Reconstruct the same header from persisted user turns on every replay, including tool loops.
    let previous: string | undefined
    return input.messages.map((msg) => {
      if (msg.info.role !== "user") return msg
      const mode = msg.info.agent
      const from = previous
      previous = mode
      if (mode !== "build" && mode !== "plan") return msg
      const change =
        from !== mode && (from === "build" || from === "plan") ? ` (changed from ${from.toUpperCase()})` : ""
      const header: SessionV1.WithParts["parts"][number] = {
        id: PartID.ascending(),
        messageID: msg.info.id,
        sessionID: msg.info.sessionID,
        type: "text",
        text: `<system-reminder>Mode: ${mode.toUpperCase()}${change}</system-reminder>`,
        synthetic: true,
      }
      return { ...msg, parts: [header, ...msg.parts] }
    })
  }

  const assistantMessage = input.messages.findLast((msg) => msg.info.role === "assistant")
  if (input.agent.name !== "plan" && assistantMessage?.info.agent === "plan") {
    const ctx = yield* InstanceState.context
    const plan = Session.plan(input.session, ctx)
    const exists = yield* fsys.existsSafe(plan)
    const part = yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: userMessage.info.id,
      sessionID: userMessage.info.sessionID,
      type: "text",
      text: exists
        ? `${BUILD_SWITCH}\n\nA plan file exists at ${plan}. You should execute on the plan defined within it`
        : BUILD_SWITCH,
      synthetic: true,
    })
    userMessage.parts.push(part)
    return input.messages
  }

  if (input.agent.name !== "plan" || assistantMessage?.info.agent === "plan") return input.messages

  const ctx = yield* InstanceState.context
  const plan = Session.plan(input.session, ctx)
  const exists = yield* fsys.existsSafe(plan)
  if (!exists) yield* fsys.ensureDir(path.dirname(plan)).pipe(Effect.catch(Effect.die))
  const part = yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: userMessage.info.id,
    sessionID: userMessage.info.sessionID,
    type: "text",
    text: PLAN_MODE.replace("${planInfo}", () =>
      exists
        ? `A plan file already exists at ${plan}. You can read it and make incremental edits using the edit tool.`
        : `No plan file exists yet. You should create your plan at ${plan} using the write tool.`,
    ),
    synthetic: true,
  })
  userMessage.parts.push(part)
  return input.messages
})

export * as SessionReminders from "./reminders"
