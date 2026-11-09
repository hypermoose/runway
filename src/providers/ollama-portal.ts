import type { PanelData, UsageRow } from "../types"
import { ollamaBrowserCookies } from "./ollama-cookies"

const TITLE = "Ollama Cloud"
const HOUR = 3_600_000

function parseDashboard(html: string): UsageRow[] {
  // The dashboard's total balance includes purchased credits, and "Used this
  // month" counts requests. Only the monthly credit balance measures quota.
  const breakdown = html.split(/\bid=["']usage-credits-breakdown["']/i)[1]
    ?.split(/>\s*Added credits\s*</i)[0]
    ?.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/g, " ")
  const credits = breakdown?.match(/Monthly credits\s+\$([\d,]+(?:\.\d+)?)\s+Refills to\s+\$([\d,]+(?:\.\d+)?)\s+on\s+([A-Za-z]+ \d{1,2}, \d{4})\./i)
  if (!credits) return []
  const balance = Number(credits[1]!.replaceAll(",", ""))
  const limit = Number(credits[2]!.replaceAll(",", ""))
  if (!Number.isFinite(balance) || !Number.isFinite(limit) || limit <= 0 || balance > limit) return []
  const used = Math.round((limit - balance) * 100) / 100
  const detail = `$${used.toFixed(2)} / $${limit.toFixed(2)}`
  return [
    { label: "Month", pct: used / limit * 100, detail },
    { label: "Used / limit", pct: null, detail },
    // The page gives a date, not an exact reset timestamp or timezone.
    { label: "Refills", pct: null, detail: credits[3] },
  ]
}

/** Parse individual usage sections, never unrelated purchase forms or model segments. */
export function parseOllamaPortal(html: string): UsageRow[] {
  const dashboard = parseDashboard(html)
  if (dashboard.length) return dashboard
  const labels = [...html.matchAll(/>\s*(Monthly usage|Monthly credits used|Free usage|Session usage|Hourly usage|Weekly usage)\s*</gi)]
  const rows: UsageRow[] = []
  for (const [index, match] of labels.entries()) {
    const start = match.index! + match[0].length - 1
    const end = labels[index + 1]?.index ?? html.length
    const block = html.slice(start, end).split(/<form\b|id=["']extra-usage["']/i)[0]!
    const text = block.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/g, " ")
    const label = match[1]!.toLowerCase()
    // The credits layout puts the used amount and quota together only in the
    // meter's accessible label. Balance and purchase amounts are unrelated.
    const dollars = label === "monthly credits used"
      ? block.match(/\baria-label=["']Monthly credits used:\s*\$([\d,]+(?:\.\d+)?)\s+of\s+\$([\d,]+(?:\.\d+)?)["']/i)
      : text.match(/\$([\d,]+(?:\.\d+)?)\s+of\s+\$([\d,]+(?:\.\d+)?)\s+used/i)
    const percent = text.match(/(\d+(?:\.\d+)?)\s*%\s*used/i)
    let pct: number | undefined
    let detail: string | undefined
    if (dollars) {
      const used = Number(dollars[1]!.replaceAll(",", ""))
      const limit = Number(dollars[2]!.replaceAll(",", ""))
      if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
        pct = used / limit * 100
        detail = `$${used.toFixed(2)} / $${limit.toFixed(2)}`
      }
    } else if (percent) pct = Number(percent[1])
    if (pct === undefined || !Number.isFinite(pct) || pct < 0) continue
    const resetValue = block.match(/\bdata-time=["']([^"']+)["']/i)?.[1]
    const reset = resetValue ? Date.parse(resetValue) : NaN
    rows.push({
      label: label === "monthly usage" || label === "monthly credits used" ? "Month" : label === "free usage" ? "Free usage"
        : label === "weekly usage" ? "Week" : label === "hourly usage" ? "Hour" : "Session 5h",
      pct,
      detail,
      resetsAt: Number.isFinite(reset) ? reset : undefined,
      // A new-plan migration can create a partial billing interval. Do not invent its start.
      windowMs: label === "weekly usage" ? 7 * 24 * HOUR : label === "session usage" ? 5 * HOUR : undefined,
    })
    // The bar's right-hand side displays the countdown, so keep dollars visible separately.
    if (dollars && detail) rows.push({ label: "Used / limit", pct: null, detail })
  }
  return rows
}

export async function fetchOllamaPortal(
  cookies: AsyncIterable<string> = ollamaBrowserCookies(),
): Promise<PanelData> {
  let note = "Sign in to ollama.com in Edge, Chrome, or Brave"
  try {
    for await (const cookie of cookies) {
      for (const path of ["/dashboard", "/settings"]) {
        let response: Response
        try {
          response = await fetch(`https://ollama.com${path}`, {
            headers: { Cookie: cookie },
            redirect: "manual",
            signal: AbortSignal.timeout(15_000),
          })
          if ((response.status >= 300 && response.status < 400) || response.status === 401 || response.status === 403) {
            note = "Ollama session expired: sign in again in your browser"
            break
          }
          if (response.status === 404 && path === "/dashboard") continue
          if (!response.ok) return { title: TITLE, rows: [], note: `Error ${response.status} from Ollama portal` }
          const rows = parseOllamaPortal(await response.text())
          if (rows.length) return { title: TITLE, rows }
          note = "Ollama portal returned no recognizable usage limits"
        } catch {
          return { title: TITLE, rows: [], note: "Could not read Ollama portal" }
        }
      }
    }
  } catch {
    note = "Could not read Ollama browser session"
  }
  return { title: TITLE, rows: [], note }
}
