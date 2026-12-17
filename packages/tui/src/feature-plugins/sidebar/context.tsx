import type { AssistantMessage } from "@opencode-ai/sdk/v2"
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, Show } from "solid-js"

const id = "internal:sidebar-context"

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

function inputs(tokens: AssistantMessage["tokens"]) {
  return tokens.input + tokens.cache.read + tokens.cache.write
}

function View(props: { api: TuiPluginApi; session_id: string }) {
  const theme = () => props.api.theme.current
  const msg = createMemo(() => props.api.state.session.messages(props.session_id))
  const session = createMemo(() => props.api.state.session.get(props.session_id))
  const cost = createMemo(() => session()?.cost ?? 0)
  const cache = createMemo(() => {
    const user = msg().findLast((item) => item.role === "user")
    if (!user) return
    const requests = msg().filter(
      (item): item is AssistantMessage =>
        item.role === "assistant" && item.parentID === user.id && !item.summary && inputs(item.tokens) > 0,
    )
    const latest = requests.at(-1)
    if (latest) return { first: requests[0].tokens, latest: latest.tokens }
  })

  function rate(tokens: AssistantMessage["tokens"]) {
    const percent = (100 * tokens.cache.read) / inputs(tokens)
    const color = percent >= 90 ? theme().success : percent >= 50 ? theme().warning : theme().error
    return <span style={{ fg: color }}>{percent.toFixed(1)}%</span>
  }

  const state = createMemo(() => {
    const last = msg().findLast((item): item is AssistantMessage => item.role === "assistant" && item.tokens.output > 0)
    if (!last) {
      return {
        tokens: 0,
        percent: null,
      }
    }

    const tokens = inputs(last.tokens) + last.tokens.output + last.tokens.reasoning
    const model = props.api.state.provider.find((item) => item.id === last.providerID)?.models[last.modelID]
    return {
      tokens,
      percent: model?.limit.context ? Math.round((tokens / model.limit.context) * 100) : null,
    }
  })

  return (
    <box>
      <text fg={theme().text}>
        <b>Context</b>
      </text>
      <text fg={theme().textMuted}>{state().tokens.toLocaleString()} tokens</text>
      <text fg={theme().textMuted}>{state().percent ?? 0}% used</text>
      <text fg={theme().textMuted}>{money.format(cost())} spent</text>
      <Show when={cache()}>
        {(usage) => (
          <box marginTop={1}>
            <text fg={theme().text}>
              <b>Cache hit rate</b>
            </text>
            <text fg={theme().textMuted}>Turn start: {rate(usage().first)}</text>
            <text fg={theme().textMuted}>Latest: {rate(usage().latest)}</text>
            <text fg={theme().textMuted}>{usage().latest.cache.read.toLocaleString()} read</text>
            <text fg={theme().textMuted}>{usage().latest.cache.write.toLocaleString()} write</text>
            <text fg={theme().textMuted}>{usage().latest.input.toLocaleString()} uncached</text>
          </box>
        )}
      </Show>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 100,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
