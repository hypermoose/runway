import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { fetchOllama } from "./ollama"

const originalFetch = globalThis.fetch
const originalKey = process.env.OLLAMA_API_KEY
const originalSource = process.env.OLLAMA_SOURCE

beforeEach(() => {
  process.env.OLLAMA_SOURCE = "api"
  delete process.env.OLLAMA_API_KEY
})

afterEach(() => {
  if (originalSource === undefined) delete process.env.OLLAMA_SOURCE
  else process.env.OLLAMA_SOURCE = originalSource
  globalThis.fetch = originalFetch
  if (originalKey === undefined) delete process.env.OLLAMA_API_KEY
  else process.env.OLLAMA_API_KEY = originalKey
})

describe("fetchOllama", () => {
  test("shows activity-only responses without inventing quota percentages", async () => {
    process.env.OLLAMA_API_KEY = "ollama-key"
    globalThis.fetch = (async () => Response.json({
      range: "7d", scope: "self", granularity: "day",
      totals: { request_count: 2271 },
      buckets: [{ from: "2026-10-07T00:00:00Z", request_count: 96 }],
    })) as unknown as typeof fetch
    expect(await fetchOllama()).toEqual({
      title: "Ollama Cloud",
      rows: [
        { label: "Requests (7d)", pct: null, detail: "2271" },
        { label: "Quota", pct: null, detail: "Not provided by API" },
      ],
    })
  })

  test("accepts zero requests but rejects malformed activity counts", async () => {
    process.env.OLLAMA_API_KEY = "ollama-key"
    for (const count of [0, -1, "2271", null, 1.5]) {
      globalThis.fetch = (async () => Response.json({ totals: { request_count: count }, buckets: [] })) as unknown as typeof fetch
      const result = await fetchOllama()
      if (count === 0) expect(result.rows[0]).toEqual({ label: "Requests", pct: null, detail: "0" })
      else expect(result.note).toBe("The endpoint returned no usage limits")
    }
  })

  test("fetches session and weekly limits with the Ollama API key", async () => {
    process.env.OLLAMA_API_KEY = "ollama-key"
    let requestUrl = ""
    let authorization: string | null = null
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requestUrl = String(input)
      authorization = new Headers(init?.headers).get("Authorization")
      return Response.json({
        limits: {
          session: {
            usage: 0.425,
            models: [
              { name: "glm-5:cloud", request_count: 2 },
              { name: "kimi-k2.5:cloud", request_count: 1 },
            ],
          },
          weekly: { usage: 0.12, models: [] },
        },
      })
    }) as unknown as typeof fetch

    const result = await fetchOllama()

    expect(requestUrl).toBe("https://ollama.com/api/usage")
    expect(String(authorization)).toBe("Bearer ollama-key")
    expect(result).toEqual({
      title: "Ollama Cloud",
      rows: [
        { label: "Session 5h", pct: 42.5, detail: "3 requests", resetsAt: undefined, windowMs: 18_000_000 },
        { label: "Week", pct: 12, detail: undefined, resetsAt: undefined, windowMs: 604_800_000 },
      ],
    })
  })

  test("supports a monthly window and reset timestamp", async () => {
    process.env.OLLAMA_API_KEY = "ollama-key"
    globalThis.fetch = (async () =>
      Response.json({
        limits: { monthly: { usage: 75, resets_at: "2026-09-30T12:00:00Z" } },
      })) as unknown as typeof fetch

    const result = await fetchOllama()

    expect(result.rows).toEqual([
      {
        label: "Month",
        pct: 75,
        detail: undefined,
        resetsAt: Date.parse("2026-09-30T12:00:00Z"),
        windowMs: 2_592_000_000,
      },
    ])
  })

  test("returns setup guidance when no API key is available", async () => {
    expect(await fetchOllama()).toEqual({
      title: "Ollama Cloud",
      rows: [],
      note: "No key: set OLLAMA_API_KEY",
    })
  })

  test("reports rejected credentials, malformed data, and network errors", async () => {
    process.env.OLLAMA_API_KEY = "ollama-key"
    globalThis.fetch = (async () => new Response(null, { status: 401 })) as unknown as typeof fetch
    expect((await fetchOllama()).note).toBe("Invalid Ollama API key")

    globalThis.fetch = (async () => Response.json({ activity: {} })) as unknown as typeof fetch
    expect((await fetchOllama()).note).toBe("The endpoint returned no usage limits")

    globalThis.fetch = (async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    expect((await fetchOllama()).note).toBe("No connection to ollama.com")
  })
})
