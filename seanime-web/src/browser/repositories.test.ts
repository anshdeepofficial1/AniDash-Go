import { describe, expect, it } from "vitest"
import { parseRepository } from "./repositories"

const url = "https://example.org/repo/index.json"
const pkg = { id: "licensed", name: "Licensed anime", version: 2, manifest: "episodes.json", sha256: "a".repeat(64) }
const input = (packages: unknown[] = [pkg]) => JSON.stringify({ version: 1, name: "My catalog", packages })

describe("repositories", () => {
    it("keeps packages on the HTTPS repository origin", () => {
        expect(parseRepository(input(), url).packages[0].manifest).toBe("https://example.org/repo/episodes.json")
        for (const manifest of ["http://example.org/a", "https://evil.example/a", "https://user:pass@example.org/a", "https://example.org/a?token=x"])
            expect(() => parseRepository(input([{ ...pkg, manifest }]), url)).toThrow()
    })
    it("rejects duplicates, bad versions, bad checksums and private hosts", () => {
        expect(() => parseRepository(input([pkg, pkg]), url)).toThrow()
        expect(() => parseRepository(input([{ ...pkg, version: 0 }]), url)).toThrow()
        expect(() => parseRepository(input([{ ...pkg, sha256: "no" }]), url)).toThrow()
        expect(() => parseRepository(input(), "https://127.0.0.1/index")).toThrow()
    })
})
