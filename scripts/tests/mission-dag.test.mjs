import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  validateMissionDag,
  pathsOverlap,
  detectProtectedSurfaces,
  kahnTopologicalSort,
} from '../validate-mission-dag.mjs'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..', '..')

function makeBaseDag(overrides = {}) {
  return {
    schema_version: 'mission-dag.v1',
    mission_id: 'sample-mission',
    title: 'Sample Valid Mission DAG',
    nodes: [
      {
        id: 'maker-a',
        role: 'maker',
        depends_on: [],
        write_paths: ['src/lane-a/**'],
        is_independent_verifier: false,
        human_gates: [],
      },
      {
        id: 'maker-b',
        role: 'maker',
        depends_on: [],
        write_paths: ['src/lane-b/**'],
        is_independent_verifier: false,
        human_gates: [],
      },
      {
        id: 'verifier',
        role: 'verifier',
        depends_on: ['maker-a', 'maker-b'],
        write_paths: [],
        is_independent_verifier: true,
        human_gates: [],
      },
    ],
    run_receipt: {
      receipt_schema: 'run-receipt.v1',
      head_sha_binding: true,
      verifier_signoff_required: true,
      required_fields: [
        'mission_id',
        'head_sha',
        'node_outcomes',
        'verifier_verdict',
      ],
      artifact_paths: ['reports/mission-receipt.json'],
    },
    ...overrides,
  }
}

test('schema: mission-dag.v1.schema.json parses and defines required node and receipt contracts', async () => {
  const schemaPath = join(ROOT, 'schemas', 'mission-dag.v1.schema.json')
  const schema = JSON.parse(await readFile(schemaPath, 'utf8'))
  assert.equal(schema.properties.schema_version.const, 'mission-dag.v1')
  assert.deepEqual(schema.required, ['schema_version', 'mission_id', 'title', 'nodes', 'run_receipt'])
  const nodeReq = schema.$defs.mission_node.required
  for (const field of ['id', 'role', 'depends_on', 'write_paths', 'is_independent_verifier', 'human_gates']) {
    assert.ok(nodeReq.includes(field), `missing node required field: ${field}`)
  }
  const receiptReq = schema.$defs.run_receipt_contract.required
  for (const field of ['receipt_schema', 'head_sha_binding', 'verifier_signoff_required', 'required_fields', 'artifact_paths']) {
    assert.ok(receiptReq.includes(field), `missing run_receipt required field: ${field}`)
  }
})

test('templates: all 3 DAG templates pass validateMissionDag', async () => {
  const expected = [
    'pr-review-and-gate.dag.json',
    'full-stack-feature-swarm.dag.json',
    'incident-root-cause-and-fix.dag.json',
  ]
  const dir = join(ROOT, 'templates', 'dags')
  const files = await readdir(dir)
  for (const name of expected) {
    assert.ok(files.includes(name), `Missing template: ${name}`)
    const dag = JSON.parse(await readFile(join(dir, name), 'utf8'))
    const res = validateMissionDag(dag)
    assert.equal(res.valid, true, `${name} failed validation: ${res.errors.join('; ')}`)
    assert.ok(res.topoOrder.length === dag.nodes.length, `${name} missing full topological order`)
  }
})

test('cli: validate-mission-dag.mjs --dir templates/dags --json exits 0 and passes all 3 templates', async () => {
  const cliPath = join(ROOT, 'scripts', 'validate-mission-dag.mjs')
  const templatesDir = join(ROOT, 'templates', 'dags')
  const { stdout } = await execFileAsync(process.execPath, [cliPath, '--dir', templatesDir, '--json'])
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.length, 3)
  assert.ok(parsed.every(r => r.valid === true))
})

test('graph: rejects cyclic DAGs via Kahn topological sort', () => {
  const cyclic = makeBaseDag({
    nodes: [
      {
        id: 'node-a',
        role: 'maker',
        depends_on: ['node-b'],
        write_paths: ['src/a/**'],
        is_independent_verifier: false,
        human_gates: [],
      },
      {
        id: 'node-b',
        role: 'maker',
        depends_on: ['node-a'],
        write_paths: ['src/b/**'],
        is_independent_verifier: false,
        human_gates: [],
      },
      {
        id: 'verifier',
        role: 'verifier',
        depends_on: ['node-a', 'node-b'],
        write_paths: [],
        is_independent_verifier: true,
        human_gates: [],
      },
    ],
  })
  const topo = kahnTopologicalSort(cyclic.nodes)
  assert.equal(topo.acyclic, false)
  assert.ok(topo.cycleNodes.includes('node-a'))
  assert.ok(topo.cycleNodes.includes('node-b'))

  const res = validateMissionDag(cyclic)
  assert.equal(res.valid, false)
  assert.ok(res.errors.some(e => /cycle detected/i.test(e)))
})

test('write-lane isolation: rejects parallel exact, prefix, and glob overlaps', () => {
  assert.equal(pathsOverlap('src/api', 'src/api/users.ts'), true)
  assert.equal(pathsOverlap('src/api/**', 'src/api/sub/users.ts'), true)
  assert.equal(pathsOverlap('src/api', 'src/api-v2'), false)

  const exactCollision = makeBaseDag()
  exactCollision.nodes[1].write_paths = ['src/lane-a/index.ts']
  const res = validateMissionDag(exactCollision)
  assert.equal(res.valid, false)
  assert.ok(res.errors.some(e => /parallel write-lane collision/i.test(e)))
})

test('write-lane isolation: allows overlapping write_paths when sequential dependency exists', () => {
  const sequential = makeBaseDag()
  sequential.nodes[1].depends_on = ['maker-a']
  sequential.nodes[1].write_paths = ['src/lane-a/file.ts']
  const res = validateMissionDag(sequential)
  assert.equal(res.valid, true, res.errors.join('; '))
})

test('Maker != Checker: rejects missing verifier, writing verifier, and incomplete verifier depends_on', () => {
  const noVerifier = makeBaseDag()
  noVerifier.nodes = noVerifier.nodes.slice(0, 2)
  const r1 = validateMissionDag(noVerifier)
  assert.equal(r1.valid, false)
  assert.ok(r1.errors.some(e => /Maker != Checker/i.test(e)))

  const writingVerifier = makeBaseDag()
  writingVerifier.nodes[2].write_paths = ['reports/verdict.md']
  const r2 = validateMissionDag(writingVerifier)
  assert.equal(r2.valid, false)
  assert.ok(r2.errors.some(e => /empty write_paths/i.test(e)))

  const partialVerifier = makeBaseDag()
  partialVerifier.nodes[2].depends_on = ['maker-a']
  const r3 = validateMissionDag(partialVerifier)
  assert.equal(r3.valid, false)
  assert.ok(r3.errors.some(e => /depend_on all maker nodes/i.test(e)))
})

test('protected paths: rejects ungated protected paths and accepts properly gated ones', () => {
  const protectedCases = [
    { path: '.github/workflows/ci.yml', surface: 'github_workflows' },
    { path: 'package.json', surface: 'package_manifest' },
    { path: 'src/auth/session.ts', surface: 'auth' },
    { path: 'src/billing/stripe-webhook.ts', surface: 'billing' },
    { path: 'infra/dns/records.tf', surface: 'dns' },
  ]

  for (const c of protectedCases) {
    assert.ok(
      detectProtectedSurfaces(c.path).includes(c.surface),
      `Expected ${c.path} to detect ${c.surface}`
    )

    const ungated = makeBaseDag()
    ungated.nodes[0].write_paths = [c.path]
    const failRes = validateMissionDag(ungated)
    assert.equal(failRes.valid, false, `Expected ungated ${c.path} to fail`)
    assert.ok(failRes.errors.some(e => e.includes(c.surface)))

    const gated = makeBaseDag()
    gated.nodes[0].write_paths = [c.path]
    gated.nodes[0].human_gates = [
      {
        gate_id: `gate-${c.surface}`,
        protected_surface: c.surface,
        reason: `Requires operator signoff before touching ${c.path}.`,
        approval_mechanism: 'pr-gate',
        required_before_merge: true,
      },
    ]
    const passRes = validateMissionDag(gated)
    assert.equal(passRes.valid, true, `Expected gated ${c.path} to pass: ${passRes.errors.join('; ')}`)
  }
})

test('run_receipt: rejects missing head_sha_binding or verifier_signoff_required', () => {
  const badReceipt = makeBaseDag()
  badReceipt.run_receipt.head_sha_binding = false
  const res = validateMissionDag(badReceipt)
  assert.equal(res.valid, false)
  assert.ok(res.errors.some(e => /head_sha_binding/i.test(e)))
})

test('skills: both engineering skills have required files, Inputs/Outputs, valid frontmatter, and zero $<digit> tokens', async () => {
  const skillNames = ['multi-agent-dag-planner', 'fail-closed-release-gate']
  const requiredRelFiles = [
    'SKILL.md',
    join('examples', 'example-run.md'),
    join('evals', 'normal-case.md'),
    join('evals', 'adversarial-no-trigger.md'),
  ]

  for (const skillName of skillNames) {
    const skillDir = join(ROOT, 'skills', skillName)
    for (const rel of requiredRelFiles) {
      const fullPath = join(skillDir, rel)
      assert.ok(existsSync(fullPath), `Missing skill file: ${fullPath}`)
      const content = await readFile(fullPath, 'utf8')
      assert.equal(/\$\d/.test(content), false, `Forbidden $<digit> token found in ${fullPath}`)
    }

    const skillMd = await readFile(join(skillDir, 'SKILL.md'), 'utf8')
    assert.match(skillMd, /^---\r?\n[\s\S]*?\r?\n---/, `${skillName}/SKILL.md missing YAML frontmatter`)
    assert.match(skillMd, new RegExp(`name:\\s*${skillName}\\b`), `${skillName}/SKILL.md name mismatch`)
    assert.match(skillMd, /description:\s*.{40,}/, `${skillName}/SKILL.md description missing or too short`)
    assert.match(skillMd, /^##\s+Inputs\b/m, `${skillName}/SKILL.md missing ## Inputs section`)
    assert.match(skillMd, /^##\s+Outputs\b/m, `${skillName}/SKILL.md missing ## Outputs section`)
  }
})
