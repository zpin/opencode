import { Plugin } from "@opencode/plugin/tui"
import { SessionTurn } from "@opencode/util/session-turn"
import { createMemo, Show } from "solid-js"
import { contextUsage } from "../../util/session"

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
})

export function SidebarContext(props: { context: Plugin.Context; sessionID: string }) {
  const theme = props.context.theme
  const msg = createMemo(() => props.context.data.session.message.list(props.sessionID))
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const cost = createMemo(() => props.context.data.session.cost(props.sessionID))
  const subagentCost = createMemo(() => {
    const info = session()
    if (!info || info.parentID) return 0
    return Math.max(0, cost() - (info.cost ?? 0))
  })
  const cache = createMemo(() => {
    const messages = msg()
    const boundary = session()?.revert?.messageID
    const end = boundary ? messages.findIndex((m) => m.id === boundary) : messages.length
    if (end < 1) return
    const start = messages.findLastIndex((m, i) => i < end && m.type === "user")
    if (start < 0) return
    const steps = messages.slice(start + 1, end).flatMap((m) => {
      if (m.type !== "assistant" || !m.tokens) return []
      const percent = SessionTurn.cacheHitPercent(m.tokens)
      return percent === undefined ? [] : [{ percent, tokens: m.tokens }]
    })
    const latest = steps.at(-1)
    if (latest) return { first: steps[0].percent, latest: latest.percent, tokens: latest.tokens }
  })

  function rate(percent: number) {
    const status = percent >= 90 ? "success" : percent >= 50 ? "warning" : "error"
    return <span style={{ fg: theme.text.feedback[status].base }}>{percent}%</span>
  }

  const state = createMemo(() =>
    contextUsage(msg(), props.context.data.location.model.list(session()?.location), session()?.revert?.messageID),
  )

  return (
    <Show when={state() || cost() > 0 || cache()}>
      <box>
        <text fg={theme.text.base}>
          <b>Context</b>
        </text>
        <Show when={state()}>
          {(value) => (
            <>
              <text fg={theme.text.muted}>{value().tokens.toLocaleString()} tokens</text>
              <Show when={value().percent !== undefined}>
                <text fg={theme.text.muted}>{value().percent}% used</text>
              </Show>
              <Show when={value().cacheHitPercent !== undefined && (!cache() || value().coldStart)}>
                <text fg={theme.text.muted}>
                  {value().coldStart ? "cold start · 0% cached" : `${value().cacheHitPercent}% cached`}
                </text>
              </Show>
            </>
          )}
        </Show>
        <Show when={cost() > 0}>
          <text fg={theme.text.muted}>{money.format(cost())} spent</text>
          <Show when={subagentCost() > 0}>
            <text fg={theme.text.muted}>{money.format(subagentCost())} subagents</text>
          </Show>
        </Show>
        <Show when={cache()}>
          {(usage) => (
            <box marginTop={1}>
              <text fg={theme.text.base}>
                <b>Cache hit rate</b>
              </text>
              <text fg={theme.text.muted}>Turn start: {rate(usage().first)}</text>
              <text fg={theme.text.muted}>Latest: {rate(usage().latest)}</text>
              <text fg={theme.text.muted}>{usage().tokens.cache.read.toLocaleString()} read</text>
              <text fg={theme.text.muted}>{usage().tokens.cache.write.toLocaleString()} write</text>
              <text fg={theme.text.muted}>{usage().tokens.input.toLocaleString()} uncached</text>
            </box>
          )}
        </Show>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "opencode.sidebar.context",
  setup(context) {
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SidebarContext context={context} sessionID={props.sessionID} />,
    })
  },
})
