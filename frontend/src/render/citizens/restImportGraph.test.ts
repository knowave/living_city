import { describe, expect, it } from 'vitest'

// Static import graph of the REST citizen runtime must not reach mock code (dynamic import() is allowed).
const sources = import.meta.glob<string>('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })
const MOCK = [
  '/src/render/map/generator.ts',
  '/src/render/citizens/mock/mockEngine.ts',
  '/src/render/citizens/mock/travelTime.ts',
  '/src/render/citizens/mock/mockCitizenSystem.ts',
  '/src/api/mockDataSource.ts',
]

function closure(entry: string): Set<string> {
  const seen = new Set<string>()
  const todo = [entry]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f)) continue
    seen.add(f)
    const src = sources[f]
    if (src === undefined) throw new Error(`unresolved module ${f}`)
    const dir = f.slice(0, f.lastIndexOf('/'))
    for (const m of src.matchAll(/^(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) {
      const stack: string[] = []
      for (const p of `${dir}/${m[1]}`.split('/')) {
        if (p === '..') stack.pop()
        else if (p && p !== '.') stack.push(p)
      }
      const base = `/${stack.join('/')}`
      todo.push(['.ts', '.tsx', '/index.ts', ''].map((e) => base + e).find((c) => c in sources) ?? base)
    }
  }
  return seen
}

describe('REST citizen runtime import graph', () => {
  it.each(['/src/render/citizens/CitizenSystem.ts', '/src/render/citizens/CitizenLayer.tsx'])('%s never statically reaches mock code', (entry) => {
    const g = closure(entry)
    expect(g.has('/src/render/citizens/MovementSystem.ts')).toBe(true) // walker sanity
    for (const m of MOCK) expect(g.has(m), `${entry} reaches ${m}`).toBe(false)
  })
  it('the walker sees mock imports where they exist', () => {
    expect(closure('/src/render/citizens/mock/mockCitizenSystem.ts').has('/src/render/citizens/mock/mockEngine.ts')).toBe(true)
  })
})
