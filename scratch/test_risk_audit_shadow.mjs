import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { arch, platform } from 'node:os';
import {
    analyzeStaticImpact,
    auditSnapshot,
    inspectRegistryChange,
    mergeImpactAnalyses,
    parseNameStatus,
} from './risk_audit_shadow.mjs';

const declaration = {
    schemaVersion: 1,
    targetBranch: 'AoT261225',
    baseCommit: 'a'.repeat(40),
    taskBranch: 'aot-task/AoT261225/tooling/risk-based-audit-foundation-v1',
    files: ['scratch/risk_audit_shadow.mjs', 'scratch/test_risk_audit_shadow.mjs', 'scratch/RISK_AUDIT_SHADOW.md', 'scratch/test_registry.json'],
};
const digest = createHash('sha256').update(`${JSON.stringify(declaration, null, 2)}\n`).digest('hex');
const registry = { schemaVersion: 1, tests: [{ path: 'scratch/test_alpha.mjs', suite: 'existing', entryPoints: ['scratch/run_full_inspection.mjs'] }] };
const inputs = { runnerSha256: '1'.repeat(64), registrySha256: '2'.repeat(64), packageLockSha256: null };

function snapshot(overrides = {}) {
    const headSha = 'b'.repeat(40);
    const tree = 'c'.repeat(40);
    return {
        baseCommit: declaration.baseCommit,
        targetSha: declaration.baseCommit,
        branch: declaration.taskBranch,
        authorizedBranch: declaration.targetBranch,
        authorizedTaskBranch: declaration.taskBranch,
        headSha,
        headTree: tree,
        observedHeadTree: tree,
        baseAncestor: true,
        changes: [{ status: 'M', paths: ['scratch/risk_audit_shadow.mjs'] }],
        impact: { complete: true, unresolved: [], direct: ['scratch/test_alpha.mjs'], transitive: [], testCandidates: [] },
        baselineRegistry: registry,
        currentRegistry: registry,
        receipt: {
            schemaVersion: 1, kind: 'AOT_FULL_INSPECTION_RECEIPT', outcome: 'PASS', gitClean: true,
            headSha, treeSha: tree, branch: declaration.taskBranch,
            targetBranch: declaration.targetBranch, targetSha: declaration.baseCommit,
            elapsedSeconds: 3.2, environment: { node: process.version, platform: platform(), arch: arch() }, inputs,
        },
        environment: { node: process.version, platform: platform(), arch: arch() },
        inputs,
        ...overrides,
    };
}

assert.deepEqual(parseNameStatus('M\tscratch/a.mjs\nD\tscratch/b.mjs\nR100\tscratch/old.mjs\tscratch/new.mjs'), [
    { status: 'M', paths: ['scratch/a.mjs'] },
    { status: 'D', paths: ['scratch/b.mjs'] },
    { status: 'R', paths: ['scratch/old.mjs', 'scratch/new.mjs'] },
]);
assert.deepEqual(parseNameStatus('M\0manual/日本語.md\0D\0scratch/gone.mjs\0'), [
    { status: 'M', paths: ['manual/日本語.md'] },
    { status: 'D', paths: ['scratch/gone.mjs'] },
]);

const clean = auditSnapshot(snapshot(), declaration, digest);
assert.equal(clean.declarationValid, true);
assert.deepEqual(clean.testCandidates, ['scratch/test_alpha.mjs']);
assert.equal(clean.effectiveRisk, 'R3');
assert.equal(clean.fullInspectionRequired, true);
assert.equal(clean.testSkippingAllowed, false);

const undeclared = auditSnapshot(snapshot({ changes: [{ status: 'A', paths: ['game/src/new.mjs'] }] }), declaration, digest);
assert.ok(undeclared.violations.includes('UNDECLARED_CHANGE:game/src/new.mjs'));

const deleted = auditSnapshot(snapshot({ changes: [{ status: 'D', paths: ['scratch/RISK_AUDIT_SHADOW.md'] }] }), declaration, digest);
assert.ok(deleted.violations.includes('DELETION_DETECTED'));

const renamed = auditSnapshot(snapshot({ changes: [{ status: 'R', paths: ['scratch/RISK_AUDIT_SHADOW.md', 'scratch/changed.md'] }] }), declaration, digest);
assert.ok(renamed.violations.includes('RENAME_DETECTED'));
assert.ok(renamed.violations.includes('UNDECLARED_CHANGE:scratch/changed.md'));

const protectedChange = auditSnapshot(snapshot({ changes: [{ status: 'M', paths: ['scratch/pre_write_linter.py'] }] }), declaration, digest);
assert.ok(protectedChange.violations.includes('PROTECTED_CHANGE:scratch/pre_write_linter.py'));

const selfChange = auditSnapshot(snapshot({ changes: [{ status: 'M', paths: ['scratch/risk_audit_shadow.mjs'] }] }), declaration, digest);
assert.ok(selfChange.violations.includes('AUDIT_MECHANISM_SELF_CHANGE'));
assert.ok(selfChange.riskReasons.includes('AUDIT_MECHANISM_CHANGED'));

const registryWithoutTest = { schemaVersion: 1, tests: [] };
assert.deepEqual(inspectRegistryChange(registry, registryWithoutTest), ['TEST_REGISTRATION_REMOVED:scratch/test_alpha.mjs']);
const registryQuarantined = { schemaVersion: 1, tests: [{ ...registry.tests[0], suite: 'quarantined' }] };
assert.ok(inspectRegistryChange(registry, registryQuarantined).includes('EXISTING_TEST_WEAKENED:scratch/test_alpha.mjs:quarantined'));
assert.ok(inspectRegistryChange({ schemaVersion: 1, tests: [] }, registryQuarantined).includes('QUARANTINE_ADDED:scratch/test_alpha.mjs'));
const registrationRemoved = auditSnapshot(snapshot({ currentRegistry: registryWithoutTest }), declaration, digest);
assert.ok(registrationRemoved.violations.includes('TEST_REGISTRATION_REMOVED:scratch/test_alpha.mjs'));

const dependencyUnknown = auditSnapshot(snapshot({ impact: { complete: false, unresolved: ['scratch/x.mjs -> ./missing'], direct: [], transitive: [] } }), declaration, digest);
assert.ok(dependencyUnknown.riskReasons.includes('DEPENDENCY_ANALYSIS_INCOMPLETE'));

const badReceipt = auditSnapshot(snapshot({ receipt: { outcome: 'PASS', gitClean: true, headSha: 'f'.repeat(40) } }), declaration, digest);
assert.equal(badReceipt.inspectionReceipt, 'BLOCKED');
assert.ok(badReceipt.riskReasons.includes('RECEIPT_INVALID_OR_MISSING'));

const authMismatch = auditSnapshot(snapshot({ authorizedBranch: 'main' }), declaration, digest);
assert.ok(authMismatch.violations.includes('AUTHORIZATION_MISMATCH'));

const baseMismatch = auditSnapshot(snapshot({ baseCommit: 'd'.repeat(40) }), declaration, digest);
assert.ok(baseMismatch.violations.includes('BASE_HEAD_TREE_MISMATCH'));
const treeMismatch = auditSnapshot(snapshot({ observedHeadTree: 'e'.repeat(40) }), declaration, digest);
assert.ok(treeMismatch.violations.includes('BASE_HEAD_TREE_MISMATCH'));

const changedDeclaration = auditSnapshot(snapshot(), declaration, '0'.repeat(64));
assert.equal(changedDeclaration.declarationValid, false);
assert.ok(changedDeclaration.violations.includes('DECLARATION_DIGEST_MISMATCH'));

const impact = analyzeStaticImpact({
    root: process.cwd(),
    trackedFiles: ['scratch/changed.mjs', 'scratch/direct.mjs', 'scratch/indirect.mjs'],
    changedFiles: ['scratch/changed.mjs'],
    sourceFor: (file) => ({
        'scratch/changed.mjs': 'export const value = 1;',
        'scratch/direct.mjs': ['import', " './changed.mjs';"].join(''),
        'scratch/indirect.mjs': ['import', " './direct.mjs';"].join(''),
    })[file],
});
assert.deepEqual(impact.direct, ['scratch/direct.mjs']);
assert.deepEqual(impact.transitive, ['scratch/indirect.mjs']);

const unresolvedImpact = analyzeStaticImpact({
    root: process.cwd(),
    trackedFiles: ['scratch/changed.mjs', 'scratch/dynamic.mjs'],
    changedFiles: ['scratch/changed.mjs'],
    sourceFor: (file) => file.endsWith('dynamic.mjs') ? ['await import', '(runtimePath);'].join('') : 'export const value = 1;',
});
assert.equal(unresolvedImpact.complete, false);
assert.ok(unresolvedImpact.unresolved.includes('scratch/dynamic.mjs'));
assert.deepEqual(mergeImpactAnalyses(impact, unresolvedImpact).complete, false);

console.log('Risk audit shadow: 31 assertions passed.');
