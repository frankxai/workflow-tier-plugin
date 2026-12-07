#!/usr/bin/env node
// Zero-dependency Mission DAG v1 validator and CLI.
// Validates structural schema, acyclic graph (Kahn's topological sort),
// parallel write-lane isolation, Maker != Checker separation,
// protected-path human gates, and typed run_receipt requirements.

import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const VALID_HUMAN_GATE_SURFACES = new Set([
  'github_workflows',
  'package_manifest',
  'auth',
  'billing',
  'dns',
  'deploy_prod',
  'secrets',
  'other',
])

const VALID_APPROVAL_MECHANISMS = new Set([
  'workflow-gates',
  'pr-gate',
  'human-ack',
])

const VALID_MODEL_TIERS = new Set(['haiku', 'sonnet', 'opus', 'inherit'])

const REQUIRED_RECEIPT_FIELDS = [
  'mission_id',
  'head_sha',
  'node_outcomes',
  'verifier_verdict',
]

export function normalizeWritePath(raw) {
  return String(raw)
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
}

function globSegmentMatches(patternSeg, targetSeg) {
  if (patternSeg === '*' || patternSeg === '**') return true
  if (!patternSeg.includes('*')) return patternSeg === targetSeg
  const escaped = patternSeg
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`).test(targetSeg)
}

/**
 * Returns true if two write_paths share an exact file, directory prefix, or overlapping glob.
 */
export function pathsOverlap(rawA, rawB) {
  const a = normalizeWritePath(rawA)
  const b = normalizeWritePath(rawB)
  if (!a || !b) return true
  if (a === '.' || b === '.' || a === '*' || b === '*' || a === '**' || b === '**') {
    return true
  }

  const segA = a.split('/')
  const segB = b.split('/')
  const minLen = Math.min(segA.length, segB.length)

  for (let i = 0; i < minLen; i++) {
    const sA = segA[i]
    const sB = segB[i]
    if (sA === '**' || sB === '**') return true
    if (sA.includes('*') || sB.includes('*')) {
      const matches = globSegmentMatches(sA, sB) || globSegmentMatches(sB, sA)
      if (!matches) return false
      if ((sA === '*' && i === segA.length - 1) || (sB === '*' && i === segB.length - 1)) {
        return true
      }
      continue
    }
    if (sA !== sB) return false
  }

  return true
}

/**
 * Detects protected surfaces touched by a write path.
 * Returns an array of protected_surface identifiers required in human_gates.
 */
export function detectProtectedSurfaces(rawPath) {
  const p = normalizeWritePath(rawPath).toLowerCase()
  const surfaces = new Set()

  if (p === '.github/workflows' || p.startsWith('.github/workflows/') || p.includes('/.github/workflows/')) {
    surfaces.add('github_workflows')
  }
  if (
    p === 'package.json' ||
    p.endsWith('/package.json') ||
    p === 'package-lock.json' ||
    p.endsWith('/package-lock.json') ||
    p === 'pnpm-lock.yaml' ||
    p.endsWith('/pnpm-lock.yaml') ||
    p === 'yarn.lock' ||
    p.endsWith('/yarn.lock')
  ) {
    surfaces.add('package_manifest')
  }
  if (/(?:^|[/_-])auth(?:$|[._/-])/.test(p) || /(?:^|[/_-])(oauth|rbac)(?:$|[._/-])/.test(p)) {
    surfaces.add('auth')
  }
  if (/(?:^|[/_-])(billing|stripe|whop|checkout|pricing|payments?)(?:$|[._/-])/.test(p)) {
    surfaces.add('billing')
  }
  if (/(?:^|[/_-])(dns|cloudflare-dns|route53)(?:$|[._/-])/.test(p)) {
    surfaces.add('dns')
  }

  return [...surfaces]
}

/**
 * Performs Kahn's topological sort on nodes.
 * Assumes node IDs and valid dependency edges are provided.
 */
export function kahnTopologicalSort(nodes) {
  const nodeMap = new Map()
  const inDegree = new Map()
  const dependents = new Map()

  for (const node of nodes) {
    nodeMap.set(node.id, node)
    inDegree.set(node.id, 0)
    dependents.set(node.id, [])
  }

  for (const node of nodes) {
    for (const dep of node.depends_on) {
      if (!nodeMap.has(dep) || dep === node.id) continue
      dependents.get(dep).push(node.id)
      inDegree.set(node.id, inDegree.get(node.id) + 1)
    }
  }

  const queue = []
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id)
  }

  const order = []
  while (queue.length > 0) {
    const current = queue.shift()
    order.push(current)
    for (const next of dependents.get(current)) {
      const updated = inDegree.get(next) - 1
      inDegree.set(next, updated)
      if (updated === 0) queue.push(next)
    }
  }

  const cycleNodes = [...inDegree.entries()]
    .filter(([, deg]) => deg > 0)
    .map(([id]) => id)

  return {
    acyclic: order.length === nodes.length && cycleNodes.length === 0,
    order,
    cycleNodes,
  }
}

function computeReachability(nodes) {
  const dependents = new Map()
  for (const node of nodes) dependents.set(node.id, [])
  for (const node of nodes) {
    for (const dep of node.depends_on) {
      if (dependents.has(dep)) dependents.get(dep).push(node.id)
    }
  }

  const reachable = new Map()
  for (const node of nodes) {
    const visited = new Set()
    const stack = [...(dependents.get(node.id) || [])]
    while (stack.length > 0) {
      const cur = stack.pop()
      if (visited.has(cur)) continue
      visited.add(cur)
      for (const next of dependents.get(cur) || []) {
        if (!visited.has(next)) stack.push(next)
      }
    }
    reachable.set(node.id, visited)
  }
  return reachable
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validateStructure(dag, errors) {
  if (!isPlainObject(dag)) {
    errors.push('DAG root must be a JSON object')
    return false
  }

  if (dag.schema_version !== 'mission-dag.v1') {
    errors.push(`schema_version must be "mission-dag.v1", got ${JSON.stringify(dag.schema_version)}`)
  }
  if (typeof dag.mission_id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(dag.mission_id) || dag.mission_id.length < 2) {
    errors.push('mission_id must be a kebab/snake string (minLength 2)')
  }
  if (typeof dag.title !== 'string' || dag.title.trim().length < 3) {
    errors.push('title must be a non-empty string (minLength 3)')
  }

  // Validate typed run_receipt contract
  if (!isPlainObject(dag.run_receipt)) {
    errors.push('run_receipt contract object is required')
  } else {
    const rr = dag.run_receipt
    if (rr.receipt_schema !== 'run-receipt.v1') {
      errors.push(`run_receipt.receipt_schema must be "run-receipt.v1", got ${JSON.stringify(rr.receipt_schema)}`)
    }
    if (rr.head_sha_binding !== true) {
      errors.push('run_receipt.head_sha_binding must be true')
    }
    if (rr.verifier_signoff_required !== true) {
      errors.push('run_receipt.verifier_signoff_required must be true')
    }
    if (!Array.isArray(rr.required_fields) || rr.required_fields.length === 0) {
      errors.push('run_receipt.required_fields must be a non-empty string array')
    } else {
      for (const reqField of REQUIRED_RECEIPT_FIELDS) {
        if (!rr.required_fields.includes(reqField)) {
          errors.push(`run_receipt.required_fields missing required field "${reqField}"`)
        }
      }
    }
    if (!Array.isArray(rr.artifact_paths) || rr.artifact_paths.length === 0 || rr.artifact_paths.some(p => typeof p !== 'string' || !p.trim())) {
      errors.push('run_receipt.artifact_paths must be a non-empty array of non-empty path strings')
    }
  }

  if (!Array.isArray(dag.nodes) || dag.nodes.length === 0) {
    errors.push('nodes must be a non-empty array')
    return false
  }

  const seenIds = new Set()
  for (let idx = 0; idx < dag.nodes.length; idx++) {
    const node = dag.nodes[idx]
    const prefix = `nodes[${idx}]`
    if (!isPlainObject(node)) {
      errors.push(`${prefix} must be an object`)
      continue
    }
    if (typeof node.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(node.id)) {
      errors.push(`${prefix}.id must match ^[a-z0-9][a-z0-9_-]*$`)
    } else if (seenIds.has(node.id)) {
      errors.push(`duplicate node id "${node.id}"`)
    } else {
      seenIds.add(node.id)
    }

    if (typeof node.role !== 'string' || node.role.trim().length < 2) {
      errors.push(`${prefix} (${node.id || '?'}): role must be a non-empty string`)
    }
    if (node.model_tier !== undefined && !VALID_MODEL_TIERS.has(node.model_tier)) {
      errors.push(`${prefix} (${node.id || '?'}): invalid model_tier "${node.model_tier}"`)
    }
    if (!Array.isArray(node.depends_on) || node.depends_on.some(d => typeof d !== 'string' || !d.trim())) {
      errors.push(`${prefix} (${node.id || '?'}): depends_on must be an array of node ID strings`)
    }
    if (!Array.isArray(node.write_paths)) {
      errors.push(`${prefix} (${node.id || '?'}): write_paths must be an array of path strings`)
    } else {
      for (const wp of node.write_paths) {
        if (typeof wp !== 'string' || !wp.trim()) {
          errors.push(`${prefix} (${node.id || '?'}): write_paths entries must be non-empty strings`)
        } else if (wp.includes('..')) {
          errors.push(`${prefix} (${node.id || '?'}): write_paths entry "${wp}" must not contain parent traversal ".."`)
        }
      }
    }
    if (typeof node.is_independent_verifier !== 'boolean') {
      errors.push(`${prefix} (${node.id || '?'}): is_independent_verifier must be a boolean`)
    }
    if (!Array.isArray(node.human_gates)) {
      errors.push(`${prefix} (${node.id || '?'}): human_gates must be an array`)
    } else {
      for (let gIdx = 0; gIdx < node.human_gates.length; gIdx++) {
        const g = node.human_gates[gIdx]
        const gPrefix = `${prefix} (${node.id || '?'}).human_gates[${gIdx}]`
        if (!isPlainObject(g)) {
          errors.push(`${gPrefix} must be an object`)
          continue
        }
        if (typeof g.gate_id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(g.gate_id)) {
          errors.push(`${gPrefix}.gate_id must be a valid identifier`)
        }
        if (!VALID_HUMAN_GATE_SURFACES.has(g.protected_surface)) {
          errors.push(`${gPrefix}.protected_surface "${g.protected_surface}" is not recognized`)
        }
        if (typeof g.reason !== 'string' || g.reason.trim().length < 5) {
          errors.push(`${gPrefix}.reason must be a descriptive string (minLength 5)`)
        }
        if (!VALID_APPROVAL_MECHANISMS.has(g.approval_mechanism)) {
          errors.push(`${gPrefix}.approval_mechanism "${g.approval_mechanism}" must be one of workflow-gates, pr-gate, human-ack`)
        }
      }
    }
  }

  return errors.length === 0
}

/**
 * Validates a Mission DAG v1 object against all structural, graph, isolation,
 * Maker != Checker, protected-path gate, and run_receipt invariants.
 */
export function validateMissionDag(dag) {
  const errors = []
  const warnings = []

  validateStructure(dag, errors)

  const nodes = Array.isArray(dag?.nodes) ? dag.nodes.filter(isPlainObject) : []
  const nodeIds = new Set(nodes.map(n => n.id).filter(Boolean))

  // Verify dependency references and self-loops
  const validNodes = nodes.filter(
    n => typeof n.id === 'string' && Array.isArray(n.depends_on) && Array.isArray(n.write_paths)
  )

  for (const node of validNodes) {
    for (const dep of node.depends_on) {
      if (dep === node.id) {
        errors.push(`self-dependency detected on node "${node.id}"`)
      } else if (!nodeIds.has(dep)) {
        errors.push(`node "${node.id}" depends_on unknown node "${dep}"`)
      }
    }
  }

  // 1. Acyclic check via Kahn's topological sort
  const topo = kahnTopologicalSort(validNodes)
  if (!topo.acyclic) {
    errors.push(`cycle detected in dependency graph involving nodes: ${topo.cycleNodes.join(', ')}`)
  }

  // 2. Parallel write-lane isolation
  const reachable = computeReachability(validNodes)
  for (let i = 0; i < validNodes.length; i++) {
    for (let j = i + 1; j < validNodes.length; j++) {
      const a = validNodes[i]
      const b = validNodes[j]
      if (a.write_paths.length === 0 || b.write_paths.length === 0) continue

      const aBeforeB = reachable.get(a.id)?.has(b.id) ?? false
      const bBeforeA = reachable.get(b.id)?.has(a.id) ?? false
      if (aBeforeB || bBeforeA) continue

      for (const pathA of a.write_paths) {
        for (const pathB of b.write_paths) {
          if (pathsOverlap(pathA, pathB)) {
            errors.push(
              `parallel write-lane collision between "${a.id}" (${pathA}) and "${b.id}" (${pathB}) with no sequential dependency edge`
            )
          }
        }
      }
    }
  }

  // 3. Maker != Checker enforcement
  const verifiers = validNodes.filter(n => n.is_independent_verifier === true)
  const makers = validNodes.filter(n => n.is_independent_verifier === false && n.write_paths.length > 0)
  const nonVerifiers = validNodes.filter(n => n.is_independent_verifier === false)

  if (verifiers.length === 0) {
    errors.push('Maker != Checker violation: DAG must contain at least one node with is_independent_verifier: true')
  }

  for (const v of verifiers) {
    if (v.write_paths.length > 0) {
      errors.push(
        `Maker != Checker violation: independent verifier "${v.id}" must have empty write_paths ([]), got [${v.write_paths.join(', ')}]`
      )
    }
  }

  const requiredMakerIds = (makers.length > 0 ? makers : nonVerifiers).map(n => n.id)
  const qualifyingVerifier = verifiers.find(v => {
    if (v.write_paths.length > 0) return false
    const depSet = new Set(v.depends_on)
    return requiredMakerIds.every(makerId => depSet.has(makerId))
  })

  if (verifiers.length > 0 && !qualifyingVerifier) {
    errors.push(
      `Maker != Checker violation: at least one independent verifier with empty write_paths must directly depend_on all maker nodes [${requiredMakerIds.join(', ')}]`
    )
  }

  // 4. Protected-path human gates
  let gatedNodeCount = 0
  for (const node of validNodes) {
    const gates = Array.isArray(node.human_gates) ? node.human_gates : []
    if (gates.length > 0) gatedNodeCount++

    const declaredSurfaces = new Set(gates.map(g => g?.protected_surface).filter(Boolean))
    for (const wp of node.write_paths) {
      const requiredSurfaces = detectProtectedSurfaces(wp)
      for (const surface of requiredSurfaces) {
        if (!declaredSurfaces.has(surface)) {
          errors.push(
            `protected-path gate missing on node "${node.id}": write_path "${wp}" touches protected surface "${surface}" without a matching entry in human_gates`
          )
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    topoOrder: topo.acyclic ? topo.order : [],
    summary: {
      missionId: typeof dag?.mission_id === 'string' ? dag.mission_id : null,
      nodeCount: validNodes.length,
      makerCount: makers.length,
      verifierCount: verifiers.length,
      gatedNodeCount,
    },
  }
}

async function validateFile(filePath) {
  const raw = await readFile(filePath, 'utf8')
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      file: filePath,
      valid: false,
      errors: [`JSON parse error: ${err.message}`],
      warnings: [],
      topoOrder: [],
      summary: null,
    }
  }
  const result = validateMissionDag(parsed)
  return { file: filePath, ...result }
}

function parseCliArgs(argv) {
  const opts = { dag: null, dir: null, json: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dag' && argv[i + 1]) opts.dag = argv[++i]
    else if (a === '--dir' && argv[i + 1]) opts.dir = argv[++i]
    else if (a === '--json') opts.json = true
    else if (a === '--help' || a === '-h') opts.help = true
    else return { error: `Unknown or incomplete argument: ${a}` }
  }
  return opts
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.error) {
    console.error(opts.error)
    process.exit(2)
  }
  if (opts.help || (!opts.dag && !opts.dir)) {
    console.log('Usage: node scripts/validate-mission-dag.mjs (--dag <path> | --dir <dir>) [--json]')
    process.exit(opts.help ? 0 : 2)
  }

  const targets = []
  if (opts.dag) targets.push(resolve(opts.dag))
  if (opts.dir) {
    const dirPath = resolve(opts.dir)
    const entries = (await readdir(dirPath)).filter(f => f.endsWith('.json')).sort()
    for (const entry of entries) targets.push(join(dirPath, entry))
  }

  if (targets.length === 0) {
    console.error('No .json DAG files found to validate.')
    process.exit(1)
  }

  const results = []
  for (const target of targets) {
    results.push(await validateFile(target))
  }

  const allValid = results.every(r => r.valid)
  if (opts.json) {
    console.log(JSON.stringify(results, null, 2))
  } else {
    const okCount = results.filter(r => r.valid).length
    console.log(`\nMission DAG validation: ${okCount}/${results.length} ok\n`)
    for (const r of results) {
      const badge = r.valid ? '✓' : '✗'
      const label = r.summary?.missionId || r.file
      console.log(`${badge} ${label} (${r.summary?.nodeCount ?? 0} nodes, ${r.summary?.verifierCount ?? 0} verifier, ${r.summary?.gatedNodeCount ?? 0} gated)`)
      if (r.valid && r.topoOrder.length > 0) {
        console.log(`    order: ${r.topoOrder.join(' -> ')}`)
      }
      for (const err of r.errors) {
        console.log(`    ERR: ${err}`)
      }
    }
    console.log('')
  }

  process.exit(allValid ? 0 : 1)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await runCli()
}
