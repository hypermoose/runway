#!/usr/bin/env bun
import {
  createCliRenderer,
  BoxRenderable,
  TextRenderable,
  ASCIIFontRenderable,
  t,
  fg,
  bold,
  type StyledText,
  type ThemeMode,
} from "@opentui/core"
import { fetchClaude, CLAUDE_TITLE } from "./providers/claude"
import { fetchCodex, CODEX_TITLE } from "./providers/codex"
import { fetchOllama, OLLAMA_TITLE } from "./providers/ollama"
import type { PanelData } from "./types"
import { rowText, noteText } from "./ui"
import { activeTheme, setTheme } from "./theme"

const REFRESH_MS = 180_000 // safe minimum for the Anthropic endpoint
const MANUAL_THROTTLE_MS = 10_000

interface PanelState {
  data: PanelData
  staleNote: string | null
}

const state = {
  claude: { data: { title: CLAUDE_TITLE, rows: [], note: "Loading…" }, staleNote: null } as PanelState,
  codex: { data: { title: CODEX_TITLE, rows: [], note: "Loading…" }, staleNote: null } as PanelState,
  ollama: { data: { title: OLLAMA_TITLE, rows: [], note: "Loading…" }, staleNote: null } as PanelState,
  lastUpdated: null as number | null,
  fetching: false,
  lastManual: 0,
}

const ACCENTS = {
  dark: {
    claude: "#ff8a65",
    codex: "#5eead4",
    ollama: "#60a5fa",
  },
  light: {
    claude: "#b93815",
    codex: "#087f6d",
    ollama: "#1d4ed8",
  },
} as const

function activeAccents() {
  return ACCENTS[activeTheme().mode]
}

const renderer = await createCliRenderer({ exitOnCtrlC: true, targetFps: 10 })

// Terminal theme (light/dark). On terminals set to "system auto" this follows
// the OS appearance. We briefly wait for detection so the first frame already
// uses the right theme; if the terminal doesn't answer, we stay on dark.
setTheme(renderer.themeMode ?? (await renderer.waitForThemeMode(200)))
const initialAccents = activeAccents()

const container = new BoxRenderable(renderer, {
  flexDirection: "column",
  padding: 1,
  gap: 1,
  width: 64,
})
const header = new ASCIIFontRenderable(renderer, {
  text: "Runway",
  font: "tiny",
  color: [initialAccents.claude, initialAccents.codex, initialAccents.ollama],
})
const claudeBox = new BoxRenderable(renderer, {
  border: true,
  borderStyle: "rounded",
  borderColor: activeTheme().border,
  title: ` ✳ ${CLAUDE_TITLE} `,
  titleColor: initialAccents.claude,
  paddingX: 1,
  flexDirection: "column",
  width: "100%",
})
const codexBox = new BoxRenderable(renderer, {
  border: true,
  borderStyle: "rounded",
  borderColor: activeTheme().border,
  title: ` ⬡ ${CODEX_TITLE} `,
  titleColor: initialAccents.codex,
  paddingX: 1,
  flexDirection: "column",
  width: "100%",
})
const ollamaBox = new BoxRenderable(renderer, {
  border: true,
  borderStyle: "rounded",
  borderColor: activeTheme().border,
  title: ` ◆ ${OLLAMA_TITLE} `,
  titleColor: initialAccents.ollama,
  paddingX: 1,
  flexDirection: "column",
  width: "100%",
})
const footer = new TextRenderable(renderer, { content: "" })
container.add(header)
container.add(claudeBox)
container.add(codexBox)
container.add(ollamaBox)
container.add(footer)
renderer.root.add(container)

function panelLines(panel: PanelState, now: number, accent: string): StyledText[] {
  if (panel.data.rows.length > 0) return panel.data.rows.map((row) => rowText(row, now, accent))
  return [noteText(panel.data.note ?? "No data")]
}

function syncPanel(box: BoxRenderable, lines: StyledText[]) {
  const children = box.getChildren() as TextRenderable[]
  if (children.length !== lines.length) {
    for (const child of children) {
      box.remove(child.id)
      child.destroyRecursively()
    }
    for (const line of lines) {
      box.add(new TextRenderable(renderer, { content: line }))
    }
  } else {
    children.forEach((child, i) => {
      child.content = lines[i]!
    })
  }
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

function fmtAgo(since: number, now: number): string {
  const s = Math.floor((now - since) / 1000)
  if (s < 5) return "now"
  if (s < 60) return `${s}s ago`
  return `${Math.floor(s / 60)}m ago`
}

function draw() {
  const now = Date.now()
  // `text` carries an explicit fg: keybind letters use `bold` alone, and
  // OpenTUI's default foreground is white — invisible on a light terminal.
  const { label, text } = activeTheme()
  const accents = activeAccents()
  claudeBox.title = ` ✳ ${state.claude.data.title} `
  syncPanel(claudeBox, panelLines(state.claude, now, accents.claude))
  syncPanel(codexBox, panelLines(state.codex, now, accents.codex))
  syncPanel(ollamaBox, panelLines(state.ollama, now, accents.ollama))
  claudeBox.bottomTitle = state.claude.staleNote ? ` ⚠ ${state.claude.staleNote} `.slice(0, 58) : undefined
  codexBox.bottomTitle = state.codex.staleNote ? ` ⚠ ${state.codex.staleNote} `.slice(0, 58) : undefined
  ollamaBox.bottomTitle = state.ollama.staleNote ? ` ⚠ ${state.ollama.staleNote} `.slice(0, 58) : undefined
  const updated = state.lastUpdated ? fmtAgo(state.lastUpdated, now) : "—"
  const status = state.fetching
    ? fg(accents.codex)(` ${SPINNER[Math.floor(now / 250) % SPINNER.length]} updating`)
    : label(` · ${updated}`)
  footer.content = t` ${bold(text("r"))} ${label("refresh")} ${label("·")} ${bold(text("q"))} ${label("quit")}${status}`
}

// Repaint when the terminal theme changes (e.g. the OS switches to light while
// in "system auto" mode). Text colors resolve on every draw(); the panel border
// has to be updated by hand.
function applyThemeMode(mode: ThemeMode) {
  if (!setTheme(mode)) return
  const { border } = activeTheme()
  const accents = activeAccents()
  claudeBox.borderColor = border
  codexBox.borderColor = border
  ollamaBox.borderColor = border
  claudeBox.titleColor = accents.claude
  codexBox.titleColor = accents.codex
  ollamaBox.titleColor = accents.ollama
  header.color = [accents.claude, accents.codex, accents.ollama]
  draw()
}
renderer.on("theme_mode", applyThemeMode)

function applyResult(panel: PanelState, next: PanelData) {
  if (next.rows.length > 0 || panel.data.rows.length === 0) {
    // fresh data, or we never had any: show whatever came back (note included)
    panel.data = next
    panel.staleNote = null
  } else {
    // refresh failed but we had data: keep it and flag the panel
    panel.staleNote = next.note ?? "not refreshed"
  }
}

async function refresh() {
  if (state.fetching) return
  state.fetching = true
  draw()
  try {
    const [claude, codex, ollama] = await Promise.all([
      fetchClaude(),
      fetchCodex(),
      fetchOllama(),
    ])
    applyResult(state.claude, claude)
    applyResult(state.codex, codex)
    applyResult(state.ollama, ollama)
    state.lastUpdated = Date.now()
  } finally {
    state.fetching = false
    draw()
  }
}

function quit() {
  renderer.destroy()
  process.exit(0)
}

renderer.keyInput.on("keypress", (key) => {
  if (key.name === "q") quit()
  if (key.name === "r" && Date.now() - state.lastManual > MANUAL_THROTTLE_MS) {
    state.lastManual = Date.now()
    void refresh()
  }
})

draw()
void refresh()
setInterval(() => void refresh(), REFRESH_MS)
setInterval(draw, 1000) // countdowns and clock, without refetching

// For non-interactive tests: USAGE_EXIT_AFTER=<seconds>
if (process.env.USAGE_EXIT_AFTER) {
  setTimeout(quit, Number(process.env.USAGE_EXIT_AFTER) * 1000)
}
