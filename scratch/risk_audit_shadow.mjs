import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { arch, platform } from 'node:os';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const SELF_PATHS = new Set(['scratch/risk_audit_shadow.mjs', 'scratch/test_risk_audit_shadow.mjs']);
const PROTECTED_EXACT = new Set([
    'AGENTS.md', 'scratch/pre_write_linter.py', 'scratch/run_full_inspection.mjs',
    'scratch/run_full_inspection_quiet.mjs', 'scratch/verify_full_inspection_reuse.mjs',
    'scratch/scratch_registry.mjs', 'scratch/task_health.mjs', 'scratch/task_branch_contract.mjs',
    'scratch/merge_decision_core.mjs',
]);
const PROTECTED_PATTERNS = [
    /^\.github\/workflows\//,
    /^scratch\/test_.*\.(?:mjs|js|py)$/,
    /(?:auth|authorization|credential|secret|token)/i,
];
const IMPORT_PATTERN = /(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const SOURCE_EXTENSIONS = ['', '.mjs', '.js', '.json', '.py', '.ts'];
const SOURCE_FILE = /\.(?:mjs|cjs|js|py|ts)$/;

function git(args, cwd) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}

export function parseNameStatus(output) {
    if (output.includes('\0')) {
        const tokens = output.split('\0').filter(Boolean);
        const parsed = [];
        for (let index = 0; index < tokens.length;) {
            const status = tokens[index++];
            if (status.startsWith('R') || status.startsWith('C')) {
                const oldPath = tokens[index++];
                const newPath = tokens[index++];
                if (!oldPath || !newPath) throw new Error(`INVALID_RENAME_STATUS:${status}`);
                parsed.push({ status: status[0], paths: [oldPath, newPath] });
            } else {
                const file = tokens[index++];
                if (!file) throw new Error(`INVALID_NAME_STATUS:${status}`);
                parsed.push({ status: status[0], paths: [file] });
            }
        }
        return parsed;
    }
    return output.split(/\r?\n/).filter(Boolean).map((line) => {
        const [status, ...paths] = line.split('\t');
        if (!status || paths.length === 0) throw new Error(`INVALID_NAME_STATUS:${line}`);
        if (status.startsWith('R') || status.startsWith('C')) {
            if (paths.length !== 2) throw new Error(`INVALID_RENAME_STATUS:${line}`);
            return { status: status[0], paths };
        }
        return { status: status[0], paths: [paths[0]] };
    });
}

export function isProtectedPath(file) {
    return PROTECTED_EXACT.has(file) || PROTECTED_PATTERNS.some((pattern) => pattern.test(file));
}

function normalizedChanges(changes) {
    return changes.flatMap(({ status, paths }) => paths.map((file) => ({ status, file })));
}

function registryMap(registry) {
    return new Map((registry?.tests || []).map((entry) => [entry.path, entry]));
}

export function inspectRegistryChange(baseline, current) {
    const before = registryMap(baseline);
    const after = registryMap(current);
    const violations = [];
    for (const [file, entry] of before) {
        const next = after.get(file);
        if (!next) violations.push(`TEST_REGISTRATION_REMOVED:${file}`);
        else if (entry.suite === 'existing' && next.suite !== 'existing') violations.push(`EXISTING_TEST_WEAKENED:${file}:${next.suite}`);
        else if (entry.suite === 'supplemental' && next.suite === 'quarantined') violations.push(`TEST_QUARANTINED:${file}`);
        else if (entry.entryPoints?.some((point) => !next.entryPoints?.includes(point))) violations.push(`TEST_ENTRYPOINT_REMOVED:${file}`);
    }
    for (const [file, entry] of after) {
        if (entry.suite === 'quarantined' && before.get(file)?.suite !== 'quarantined') violations.push(`QUARANTINE_ADDED:${file}`);
    }
    return violations;
}

function staticDependencies(source, fromFile) {
    const dependencies = new Set();
    let dynamicUnresolved = false;
    for (const match of source.matchAll(IMPORT_PATTERN)) {
        const specifier = (match[1] || match[2] || match[3]).split(/[?#]/, 1)[0];
        if (!specifier?.startsWith('.')) continue;
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
        if (base.startsWith('../') || base === '..') {
            dynamicUnresolved = true;
            continue;
        }
        dependencies.add(base);
    }
    if (/\b(?:import|require)\s*\(\s*(?!['"])/.test(source)) dynamicUnresolved = true;
    return { dependencies: [...dependencies], dynamicUnresolved };
}

function resolveTrackedDependency(root, candidate, tracked) {
    void root;
    for (const suffix of SOURCE_EXTENSIONS) {
        const resolved = `${candidate}${suffix}`;
        if (tracked.has(resolved)) return resolved;
    }
    for (const suffix of SOURCE_EXTENSIONS) {
        const resolved = `${candidate}/index${suffix}`;
        if (tracked.has(resolved)) return resolved;
    }
    return null;
}

export function analyzeStaticImpact({ root, trackedFiles, changedFiles, sourceFor }) {
    const tracked = new Set(trackedFiles);
    const reverse = new Map();
    let complete = true;
    const unresolved = [];
    for (const file of tracked) {
        if (!SOURCE_FILE.test(file)) continue;
        const source = sourceFor(file);
        if (source === null) continue;
        const parsed = staticDependencies(source, file);
        if (parsed.dynamicUnresolved) {
            complete = false;
            unresolved.push(file);
        }
        for (const rawDependency of parsed.dependencies) {
            const dependency = resolveTrackedDependency(root, rawDependency, tracked);
            if (!dependency) {
                complete = false;
                unresolved.push(`${file} -> ${rawDependency}`);
                continue;
            }
            const consumers = reverse.get(dependency) || new Set();
            consumers.add(file);
            reverse.set(dependency, consumers);
        }
    }
    const direct = new Set();
    const transitive = new Set();
    const queue = [];
    for (const changed of changedFiles) {
        for (const consumer of reverse.get(changed) || []) {
            if (!direct.has(consumer)) { direct.add(consumer); queue.push(consumer); }
        }
    }
    while (queue.length) {
        const item = queue.shift();
        for (const consumer of reverse.get(item) || []) {
            if (direct.has(consumer) || transitive.has(consumer)) continue;
            transitive.add(consumer);
            queue.push(consumer);
        }
    }
    return { complete, unresolved: [...new Set(unresolved)].sort(), direct: [...direct].sort(), transitive: [...transitive].sort() };
}

export function mergeImpactAnalyses(...analyses) {
    return {
        complete: analyses.every((analysis) => analysis.complete),
        unresolved: [...new Set(analyses.flatMap((analysis) => analysis.unresolved || []))].sort(),
        direct: [...new Set(analyses.flatMap((analysis) => analysis.direct || []))].sort(),
        transitive: [...new Set(analyses.flatMap((analysis) => analysis.transitive || []))].sort(),
    };
}

export function classifyRisk({ paths, impactComplete, protectedPaths, selfChanged, registryViolations, receiptValid, authorizationValid, baseValid }) {
    const reasons = [];
    if (protectedPaths.length) reasons.push('PROTECTED_PATH_CHANGED');
    if (selfChanged) reasons.push('AUDIT_MECHANISM_CHANGED');
    if (!impactComplete) reasons.push('DEPENDENCY_ANALYSIS_INCOMPLETE');
    if (registryViolations.length) reasons.push('TEST_REGISTRY_WEAKENED');
    if (!receiptValid) reasons.push('RECEIPT_INVALID_OR_MISSING');
    if (!authorizationValid) reasons.push('AUTHORIZATION_MISMATCH');
    if (!baseValid) reasons.push('BASE_OR_HEAD_MISMATCH');
    if (reasons.length) return { candidateRisk: 'R3', reasons };
    if (paths.length === 0) return { candidateRisk: 'R0', reasons: ['NO_TRACKED_CHANGES'] };
    if (paths.some((file) => /(?:\.github\/|package\.json|package-lock\.json|scratch\/test_registry\.json)/.test(file))) {
        return { candidateRisk: 'R2', reasons: ['WORKFLOW_DEPENDENCY_OR_TEST_CATALOG_CHANGE'] };
    }
    if (paths.some((file) => /\.(?:mjs|js|py|ts)$/.test(file))) return { candidateRisk: 'R1', reasons: ['SOURCE_CODE_CHANGE'] };
    return { candidateRisk: 'R0', reasons: ['DOCUMENTATION_OR_NONEXECUTABLE_CHANGE'] };
}

export function auditSnapshot(snapshot, declaration, declaredDigest) {
    const declarationDigest = sha256(`${JSON.stringify(declaration, null, 2)}\n`);
    const declarationValid = declarationDigest === declaredDigest;
    const changes = normalizedChanges(snapshot.changes || []);
    const changedPaths = [...new Set(changes.map(({ file }) => file))].sort();
    const declared = new Set(declaration.files || []);
    const undeclaredChanges = changedPaths.filter((file) => !declared.has(file));
    const protectedPaths = changedPaths.filter(isProtectedPath);
    const selfChanged = changedPaths.some((file) => SELF_PATHS.has(file));
    const registryViolations = inspectRegistryChange(snapshot.baselineRegistry, snapshot.currentRegistry);
    const authorizationValid = declarationValid
        && snapshot.authorizedBranch === declaration.targetBranch
        && snapshot.authorizedTaskBranch === declaration.taskBranch
        && snapshot.branch === declaration.taskBranch;
    const baseValid = snapshot.baseCommit === declaration.baseCommit
        && snapshot.targetSha === declaration.baseCommit
        && snapshot.baseAncestor === true
        && snapshot.headTree === snapshot.observedHeadTree;
    const receiptValid = Boolean(snapshot.receipt)
        && snapshot.receipt.schemaVersion === 1
        && snapshot.receipt.kind === 'AOT_FULL_INSPECTION_RECEIPT'
        && snapshot.receipt.outcome === 'PASS'
        && snapshot.receipt.gitClean === true
        && snapshot.receipt.headSha === snapshot.headSha
        && snapshot.receipt.treeSha === snapshot.headTree
        && snapshot.receipt.branch === declaration.taskBranch
        && snapshot.receipt.targetBranch === declaration.targetBranch
        && snapshot.receipt.targetSha === declaration.baseCommit
        && Number.isFinite(snapshot.receipt.elapsedSeconds)
        && snapshot.receipt.elapsedSeconds >= 0
        && snapshot.receipt.environment?.node === snapshot.environment?.node
        && snapshot.receipt.environment?.platform === snapshot.environment?.platform
        && snapshot.receipt.environment?.arch === snapshot.environment?.arch
        && snapshot.receipt.inputs?.runnerSha256 === snapshot.inputs?.runnerSha256
        && snapshot.receipt.inputs?.registrySha256 === snapshot.inputs?.registrySha256
        && (snapshot.receipt.inputs?.packageLockSha256 || null) === (snapshot.inputs?.packageLockSha256 || null);
    const declaredMismatch = undeclaredChanges.length > 0 || changes.some(({ status }) => status === 'D' || status === 'R');
    const risk = classifyRisk({
        paths: changedPaths,
        impactComplete: snapshot.impact?.complete === true,
        protectedPaths,
        selfChanged,
        registryViolations,
        receiptValid,
        authorizationValid,
        baseValid,
    });
    const scopeViolations = [];
    if (undeclaredChanges.length) scopeViolations.push(...undeclaredChanges.map((file) => `UNDECLARED_CHANGE:${file}`));
    if (changes.some(({ status }) => status === 'D')) scopeViolations.push('DELETION_DETECTED');
    if (changes.some(({ status }) => status === 'R')) scopeViolations.push('RENAME_DETECTED');
    if (protectedPaths.length) scopeViolations.push(...protectedPaths.map((file) => `PROTECTED_CHANGE:${file}`));
    if (selfChanged) scopeViolations.push('AUDIT_MECHANISM_SELF_CHANGE');
    if (!declarationValid) scopeViolations.push('DECLARATION_DIGEST_MISMATCH');
    if (!authorizationValid) scopeViolations.push('AUTHORIZATION_MISMATCH');
    if (!baseValid) scopeViolations.push('BASE_HEAD_TREE_MISMATCH');
    scopeViolations.push(...registryViolations);
    const registeredTests = new Set((snapshot.currentRegistry?.tests || [])
        .filter((entry) => entry.suite === 'existing' || entry.suite === 'supplemental')
        .map((entry) => entry.path));
    const testCandidates = [...new Set([
        ...(snapshot.impact?.direct || []), ...(snapshot.impact?.transitive || []), ...(snapshot.impact?.testCandidates || []),
    ].filter((file) => registeredTests.has(file)))].sort();
    return Object.freeze({
        schemaVersion: 1,
        mode: 'SHADOW',
        declarationValid,
        declarationDigest,
        headSha: snapshot.headSha,
        headTree: snapshot.headTree,
        baseCommit: snapshot.baseCommit,
        targetBranch: declaration.targetBranch,
        taskBranch: declaration.taskBranch,
        changedPaths,
        undeclaredChanges,
        scopeViolations: [...new Set(scopeViolations)],
        impact: snapshot.impact || { complete: false, unresolved: ['IMPACT_NOT_PROVIDED'], direct: [], transitive: [] },
        testCandidates,
        candidateRisk: risk.candidateRisk,
        riskReasons: risk.reasons,
        effectiveRisk: 'R3',
        fullInspectionRequired: true,
        testSkippingAllowed: false,
        inspectionReceipt: receiptValid ? 'CONSISTENT' : 'BLOCKED',
        fullInspectionComparison: {
            selectedCandidateTests: testCandidates,
            candidateCount: testCandidates.length,
            receiptMetrics: snapshot.receipt?.metrics || null,
            receiptElapsedSeconds: snapshot.receipt?.elapsedSeconds ?? null,
            candidateTestOutcomes: 'NOT_INFERRED_FROM_AGGREGATE_RECEIPT',
        },
        receiptAuthenticity: 'NOT_ESTABLISHED_BY_LOCAL_CONSISTENCY_CHECKS',
        violations: declaredMismatch || scopeViolations.length ? [...new Set(scopeViolations)] : [],
    });
}

function readGitFile(ref, file, root) {
    try { return execFileSync('git', ['show', `${ref}:${file}`], { cwd: root, encoding: 'utf8' }); }
    catch { return null; }
}

function collectSnapshot(root, declaration, receiptPath) {
    const baseCommit = git(['config', '--get', 'aot.authorizedBaseCommit'], root);
    const branch = git(['branch', '--show-current'], root);
    const headSha = git(['rev-parse', 'HEAD'], root);
    const headTree = git(['rev-parse', 'HEAD^{tree}'], root);
    const targetSha = git(['rev-parse', `origin/${declaration.targetBranch}`], root);
    let baseAncestor = false;
    try {
        execFileSync('git', ['merge-base', '--is-ancestor', baseCommit, 'HEAD'], { cwd: root, stdio: 'ignore' });
        baseAncestor = true;
    } catch {}
    const nameStatus = execFileSync('git', ['diff', '--name-status', '--no-renames', '-z', baseCommit], { cwd: root, encoding: 'utf8', windowsHide: true });
    const changes = parseNameStatus(nameStatus);
    const untracked = git(['ls-files', '--others', '--exclude-standard'], root).split(/\r?\n/).filter(Boolean);
    for (const file of untracked) changes.push({ status: 'A', paths: [file] });
    const trackedFiles = [...git(['ls-files'], root).split(/\r?\n/).filter((file) => SOURCE_FILE.test(file)), ...untracked.filter((file) => SOURCE_FILE.test(file))];
    const changedFiles = normalizedChanges(changes).map(({ file }) => file);
    const beforeImpact = analyzeStaticImpact({
        root,
        trackedFiles: git(['ls-tree', '-r', '--name-only', baseCommit], root).split(/\r?\n/).filter((file) => SOURCE_FILE.test(file)),
        changedFiles,
        sourceFor: (file) => readGitFile(baseCommit, file, root),
    });
    const afterImpact = analyzeStaticImpact({
        root,
        trackedFiles,
        changedFiles,
        sourceFor: (file) => existsSync(path.join(root, file))
            ? readFileSync(path.join(root, file), 'utf8')
            : null,
    });
    const impact = mergeImpactAnalyses(beforeImpact, afterImpact);
    const baselineRegistry = JSON.parse(readGitFile(baseCommit, 'scratch/test_registry.json', root));
    const currentRegistry = JSON.parse(readFileSync(path.join(root, 'scratch/test_registry.json'), 'utf8'));
    let receipt = null;
    if (receiptPath && existsSync(receiptPath)) receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    const runnerPath = path.join(root, 'scratch', 'run_full_inspection.mjs');
    const registryPath = path.join(root, 'scratch', 'test_registry.json');
    const lockPath = path.join(root, 'package-lock.json');
    const inputs = {
        runnerSha256: sha256(readFileSync(runnerPath)),
        registrySha256: sha256(readFileSync(registryPath)),
        packageLockSha256: existsSync(lockPath) ? sha256(readFileSync(lockPath)) : null,
    };
    const status = git(['status', '--porcelain'], root);
    const treeHashCurrent = git(['rev-parse', 'HEAD^{tree}'], root);
    return {
        baseCommit, targetSha, branch, headSha, headTree, observedHeadTree: treeHashCurrent,
        baseAncestor, authorizedBranch: git(['config', '--get', 'aot.authorizedBranch'], root),
        authorizedTaskBranch: git(['config', '--get', 'aot.authorizedTaskBranch'], root),
        changes, impact, baselineRegistry, currentRegistry, receipt,
        environment: { node: process.version, platform: platform(), arch: arch() }, inputs,
        dirty: status !== '',
    };
}

function parseArgs(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i += 1) {
        const key = argv[i];
        if (!key.startsWith('--')) throw new Error(`UNEXPECTED_ARGUMENT:${key}`);
        if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`MISSING_VALUE:${key}`);
        options[key.slice(2)] = argv[++i];
    }
    return options;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    if (!options.declaration || !options['declaration-sha256']) {
        throw new Error('USAGE: node scratch/risk_audit_shadow.mjs --declaration <external-json> --declaration-sha256 <sha256> [--receipt <receipt-json>]');
    }
    const root = git(['rev-parse', '--show-toplevel'], process.cwd());
    const declaration = JSON.parse(readFileSync(path.resolve(options.declaration), 'utf8'));
    const snapshot = collectSnapshot(root, declaration, options.receipt ? path.resolve(options.receipt) : null);
    const report = auditSnapshot(snapshot, declaration, options['declaration-sha256']);
    console.log(JSON.stringify({ ...report, dirty: snapshot.dirty }, null, 2));
    if (report.violations.length || report.inspectionReceipt !== 'CONSISTENT') process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
    main().catch((error) => {
        console.error(`Risk audit failed closed: ${error.message}`);
        process.exitCode = 1;
    });
}
