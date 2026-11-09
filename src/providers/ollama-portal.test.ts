import { afterEach, expect, test } from "bun:test"
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { decryptChromiumCookie, sessionCookieHeaders } from "./ollama-cookies"
import { fetchOllamaPortal, parseOllamaPortal } from "./ollama-portal"

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const fixture = () => Bun.file(new URL("../../tests/fixtures/ollama-monthly.html", import.meta.url)).text()

async function* candidates() { yield "wos-session=expired"; yield "__Secure-session=valid" }

test("parses dashboard monthly quota independently of added credits and request spending", async () => {
  const html = await Bun.file(new URL("../../tests/fixtures/ollama-dashboard.html", import.meta.url)).text()
  expect(parseOllamaPortal(html)).toEqual([
    { label: "Month", pct: 16.83 / 60 * 100, detail: "$16.83 / $60.00" },
    { label: "Used / limit", pct: null, detail: "$16.83 / $60.00" },
    { label: "Refills", pct: null, detail: "November 30, 2026" },
  ])
  expect(parseOllamaPortal(html.replace('>$0<', '>$100<').replace('>$16.83<', '>$200<'))[0]?.pct).toBe(16.83 / 60 * 100)
  expect(parseOllamaPortal(html.replaceAll('$43.17', '$60'))[0]?.pct).toBe(0)
  expect(parseOllamaPortal(html.replaceAll('$43.17', '$0'))[0]?.pct).toBe(100)
  expect(parseOllamaPortal(html.replace('Refills to $60', 'Refills to $0'))).toEqual([])
  expect(parseOllamaPortal(html.replaceAll('$43.17', '$70'))).toEqual([])
  expect(parseOllamaPortal(html.replace('Monthly credits</span>', 'Other credits</span>'))).toEqual([])
})

test("parses the credits layout using the meter quota, not balances or model percentages", async () => {
  const html = await Bun.file(new URL("../../tests/fixtures/ollama-credits.html", import.meta.url)).text()
  const rows = parseOllamaPortal(html)
  expect(rows).toEqual([
    { label: "Month", pct: 9.36 / 60 * 100, detail: "$9.36 / $60.00", resetsAt: undefined, windowMs: undefined },
    { label: "Used / limit", pct: null, detail: "$9.36 / $60.00" },
  ])
  const withReset = `${html}<div data-time="2026-10-30T21:01:00Z">Refills soon</div>`
  expect(parseOllamaPortal(withReset)[0]?.resetsAt).toBe(Date.parse("2026-10-30T21:01:00Z"))
  expect(parseOllamaPortal(html.replace("$9.36 of $60", "$0 of $60"))[0]?.pct).toBe(0)
  expect(parseOllamaPortal(html.replace("$9.36 of $60", "$9.36 of $0"))).toEqual([])
  expect(parseOllamaPortal(html.replace('aria-label="Monthly credits used: $9.36 of $60"', ""))).toEqual([])
})

test("parses observed monthly dollars instead of the rounded zero-percent meter", async () => {
  const rows = parseOllamaPortal(await fixture())
  expect(rows).toEqual([
    { label: "Month", pct: 0.02 / 60 * 100, detail: "$0.02 / $60.00", resetsAt: Date.parse("2026-10-30T21:01:00Z"), windowMs: undefined },
    { label: "Used / limit", pct: null, detail: "$0.02 / $60.00" },
  ])
})

test("keeps legacy windows separate and preserves sub-one percentages", () => {
  const rows = parseOllamaPortal(`<span>Session usage</span><span>0% used</span>
    <div data-time="2026-10-07T23:00:00Z"></div>
    <span>Weekly usage</span><span>0.5% used</span><div data-time="2026-10-12T00:00:00Z"></div>`)
  expect(rows.map(r => [r.label, r.pct, r.resetsAt])).toEqual([
    ["Session 5h", 0, Date.parse("2026-10-07T23:00:00Z")],
    ["Week", 0.5, Date.parse("2026-10-12T00:00:00Z")],
  ])
})

test("rejects missing or invalid quota rather than using unrelated purchase fields", () => {
  expect(parseOllamaPortal('<span>Monthly usage</span><span>$0 of $0 used</span>')).toEqual([])
  expect(parseOllamaPortal('<span>Monthly usage</span><form><span>90% used</span></form>')).toEqual([])
  expect(parseOllamaPortal('<html><form>Sign in</form></html>')).toEqual([])
})

test("tries next session after a login redirect and reads the dashboard", async () => {
  const calls: string[] = []
  const html = await fixture()
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe("https://ollama.com/dashboard")
    expect(init?.redirect).toBe("manual")
    const headers = new Headers(init?.headers)
    expect(headers.has("Authorization")).toBe(false)
    calls.push(headers.get("Cookie")!)
    return calls.length === 1 ? new Response(null, { status: 302, headers: { Location: "https://auth.example/signin" } }) : new Response(html)
  }) as unknown as typeof fetch
  expect((await fetchOllamaPortal(candidates())).rows[0]?.pct).toBeCloseTo(0.0333333)
  expect(calls).toEqual(["wos-session=expired", "__Secure-session=valid"])
})

test("falls back to settings when the dashboard lacks quota or is unavailable", async () => {
  const html = await fixture()
  for (const status of [200, 404]) {
    const paths: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      paths.push(String(input))
      return paths.length === 1 ? new Response('<h1>Dashboard</h1>', { status }) : new Response(html)
    }) as unknown as typeof fetch
    expect((await fetchOllamaPortal(candidates())).rows[0]?.detail).toBe('$0.02 / $60.00')
    expect(paths).toEqual(['https://ollama.com/dashboard', 'https://ollama.com/settings'])
  }
})

test("reports expired and unavailable sessions", async () => {
  globalThis.fetch = (async () => new Response(null, { status: 302 })) as unknown as typeof fetch
  expect((await fetchOllamaPortal(candidates())).note).toContain("session expired")
  async function* empty() {}
  expect((await fetchOllamaPortal(empty())).note).toContain("Sign in")
})

test("only builds recognized session headers and requires complete ordered chunks", () => {
  expect(sessionCookieHeaders([
    { name: "wos-session.1", value: "second" }, { name: "wos-session.0", value: "first" },
    { name: "unrelated", value: "secret" }, { name: "__Secure-session", value: "bad\r\nheader" },
  ])).toEqual(["wos-session.0=first; wos-session.1=second"])
  expect(sessionCookieHeaders([{ name: "wos-session.1", value: "incomplete" }])).toEqual([])
})

test("decrypts macOS Chromium cookies and verifies the version-24 host digest", () => {
  const host = "ollama.com"
  const password = "test-only-password"
  function encrypt(version: number) {
    const cipher = createCipheriv("aes-128-cbc", pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1"), Buffer.alloc(16, 0x20))
    const plain = Buffer.concat([version >= 24 ? createHash("sha256").update(host).digest() : Buffer.alloc(0), Buffer.from("test-session")])
    return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()])
  }
  expect(decryptChromiumCookie(encrypt(23), password, host, 23)).toBe("test-session")
  expect(decryptChromiumCookie(encrypt(24), password, host, 24)).toBe("test-session")
  expect(() => decryptChromiumCookie(encrypt(24), password, "other.example", 24)).toThrow("host mismatch")
  expect(() => decryptChromiumCookie(Buffer.from("v20unsupported"), password, host, 24)).toThrow("Unsupported")
})
