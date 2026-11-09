import { Database } from "bun:sqlite"
import { createDecipheriv, createHash, pbkdf2Sync, timingSafeEqual } from "node:crypto"
import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

// Only session cookies for the destination we read, never a whole browser cookie jar.
const SESSION_NAME = /^(?:wos-session|__Secure-session|ollama_session|__Secure-next-auth\.session-token|next-auth\.session-token)(?:\.\d+)?$/
const BROWSERS = [
  { directory: "Microsoft Edge", service: "Microsoft Edge Safe Storage", account: "Microsoft Edge" },
  { directory: "Google/Chrome", service: "Chrome Safe Storage", account: "Chrome" },
  { directory: "BraveSoftware/Brave-Browser", service: "Brave Safe Storage", account: "Brave" },
]

interface CookieRow {
  host_key: string
  name: string
  value: string
  encrypted_value: Uint8Array
  path: string
  expires_utc: number
}

export function decryptChromiumCookie(encrypted: Uint8Array, password: string, host: string, version: number): string {
  const bytes = Buffer.from(encrypted)
  if (bytes.subarray(0, 3).toString() !== "v10") throw new Error("Unsupported cookie encryption")
  const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1")
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20))
    const plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()])
    if (version >= 24) {
      const digest = createHash("sha256").update(host).digest()
      if (plain.length < 32 || !timingSafeEqual(plain.subarray(0, 32), digest)) throw new Error("Cookie host mismatch")
      return plain.subarray(32).toString("utf8")
    }
    return plain.toString("utf8")
  } finally {
    key.fill(0)
  }
}

async function keychainPassword(service: string, account: string): Promise<string | null> {
  const proc = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", service, "-a", account, "-w"], {
    stdout: "pipe", stderr: "ignore",
  })
  const timeout = setTimeout(() => proc.kill(), 15_000)
  try {
    const output = await new Response(proc.stdout).text()
    return await proc.exited === 0 ? output.trimEnd() || null : null
  } finally {
    clearTimeout(timeout)
  }
}

export function sessionCookieHeaders(cookies: { name: string; value: string }[]): string[] {
  const groups = new Map<string, { name: string; value: string }[]>()
  for (const cookie of cookies) {
    if (!SESSION_NAME.test(cookie.name) || !cookie.value || /[\x00-\x20\x7f;]/.test(cookie.value)) continue
    const base = cookie.name.replace(/\.\d+$/, "")
    const group = groups.get(base) ?? []
    group.push(cookie)
    groups.set(base, group)
  }
  return [...groups.values()].flatMap(group => {
    const whole = group.find(c => !/\.\d+$/.test(c.name))
    if (whole) return [`${whole.name}=${whole.value}`]
    group.sort((a, b) => Number(a.name.split(".").pop()) - Number(b.name.split(".").pop()))
    if (!group.every((c, index) => c.name.endsWith(`.${index}`))) return []
    return [group.map(c => `${c.name}=${c.value}`).join("; ")]
  })
}

/** Read-only Chromium databases; secrets stay in memory and are never logged or cached to disk. */
export async function* ollamaBrowserCookies(): AsyncGenerator<string> {
  if (process.platform !== "darwin") return
  for (const browser of BROWSERS) {
    const root = join(homedir(), "Library/Application Support", browser.directory)
    let profiles: string[]
    try {
      profiles = (await readdir(root, { withFileTypes: true }))
        .filter(e => e.isDirectory() && /^(Default|Profile \d+)$/.test(e.name)).map(e => e.name).sort()
    } catch { continue }
    let password: string | null | undefined
    for (const profile of profiles) {
      for (const relative of ["Cookies", "Network/Cookies"]) {
        let db: Database | undefined
        let rows: CookieRow[]
        let version: number
        try {
          const path = join(root, profile, relative)
          if (!await Bun.file(path).exists()) continue
          db = new Database(path, { readonly: true })
          // Restrict the SQL read itself, not just the returned/decrypted values.
          rows = db.query<CookieRow, []>(`SELECT host_key, name, value, encrypted_value, path, expires_utc
            FROM cookies WHERE host_key IN ('ollama.com', '.ollama.com')
            AND (name IN ('wos-session', '__Secure-session', 'ollama_session',
              '__Secure-next-auth.session-token', 'next-auth.session-token')
              OR name GLOB 'wos-session.[0-9]*'
              OR name GLOB '__Secure-next-auth.session-token.[0-9]*'
              OR name GLOB 'next-auth.session-token.[0-9]*')`).all()
          version = Number(db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'version'").get()?.value)
          if (!Number.isFinite(version)) continue
        } catch { continue } finally { db?.close() }
        const valid = rows.filter(c => SESSION_NAME.test(c.name)
          && (c.path === "/" || c.path === "/settings")
          && (c.expires_utc === 0 || c.expires_utc / 1000 - 11644473600000 > Date.now()))
        if (!valid.length) continue
        if (valid.some(c => c.encrypted_value.length) && password === undefined) {
          try { password = await keychainPassword(browser.service, browser.account) } catch { password = null }
        }
        for (const host of ["ollama.com", ".ollama.com"]) {
          const decoded: { name: string; value: string }[] = []
          for (const c of valid.filter(c => c.host_key === host)) {
            try {
              const value = c.encrypted_value.length
                ? password ? decryptChromiumCookie(c.encrypted_value, password, host, version) : ""
                : c.value
              decoded.push({ name: c.name, value })
            } catch { /* Unsupported or undecryptable cookies are not sent. */ }
          }
          for (const header of sessionCookieHeaders(decoded)) yield header
        }
      }
    }
  }
}
