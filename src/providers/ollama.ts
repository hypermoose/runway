import type { PanelData, UsageRow } from "../types"
import { fetchOllamaPortal } from "./ollama-portal"

export const OLLAMA_TITLE = "Ollama Cloud"

const USAGE_URL = "https://ollama.com/api/usage"
const HOUR = 3_600_000

function apiKey(): string | null {
  return process.env.OLLAMA_API_KEY?.trim() || null
}

function percentage(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null
  // Ollama currently returns a fraction, but tolerate percentage-shaped
  // responses so a server-side format change does not draw a 0–1% bar.
  return value <= 1 ? value * 100 : value
}

function resetTime(window: any): number | undefined {
  const value = window?.resets_at ?? window?.reset_at ?? window?.period?.ending_at
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000
  if (typeof value !== "string") return undefined
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

function requestDetail(window: any): string | undefined {
  if (!Array.isArray(window?.models)) return undefined
  const requests = window.models.reduce(
    (total: number, model: any) => total + (typeof model?.request_count === "number" ? model.request_count : 0),
    0,
  )
  return requests > 0 ? `${requests} ${requests === 1 ? "request" : "requests"}` : undefined
}

function usageRow(label: string, window: any, windowMs?: number): UsageRow | null {
  const pct = percentage(window?.usage)
  if (pct === null) return null
  return {
    label,
    pct,
    detail: requestDetail(window),
    resetsAt: resetTime(window),
    windowMs,
  }
}

export async function fetchOllama(): Promise<PanelData> {
  if (process.env.OLLAMA_SOURCE !== "api") return fetchOllamaPortal()
  const title = OLLAMA_TITLE
  const key = apiKey()
  if (!key) return { title, rows: [], note: "No key: set OLLAMA_API_KEY" }

  let response: Response
  try {
    response = await fetch(USAGE_URL, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    return { title, rows: [], note: "No connection to ollama.com" }
  }

  if (response.status === 401 || response.status === 403) {
    return { title, rows: [], note: "Invalid Ollama API key" }
  }
  if (!response.ok) return { title, rows: [], note: `Error ${response.status} from the usage endpoint` }

  const data = await response.json().catch(() => null)
  const limits = data?.limits
  if (!limits || typeof limits !== "object") {
    // The current API may return activity history instead of quota windows.
    // Request counts cannot be converted into quota percentages.
    const count = data?.totals?.request_count
    if (Array.isArray(data?.buckets) && Number.isSafeInteger(count) && count >= 0) {
      const range = typeof data.range === "string" && /^\d+[dhwmy]$/.test(data.range) ? ` (${data.range})` : ""
      return {
        title,
        rows: [
          { label: `Requests${range}`, pct: null, detail: String(count) },
          { label: "Quota", pct: null, detail: "Not provided by API" },
        ],
      }
    }
    return { title, rows: [], note: "The endpoint returned no usage limits" }
  }

  const rows = [
    usageRow("Session 5h", limits.session, 5 * HOUR),
    usageRow("Week", limits.weekly, 7 * 24 * HOUR),
    usageRow("Month", limits.monthly, 30 * 24 * HOUR),
  ].filter((row): row is UsageRow => row !== null)

  if (rows.length === 0) return { title, rows, note: "The endpoint returned no usage limits" }
  return { title, rows }
}
