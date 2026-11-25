import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommand, evaluateCommand, verifyAgentEnvelopeScope } from "../src/coldChainAuthority.js";
import { ASSURANCE_KEY } from "../src/coldChainAssurance.js";
import { createExecutor, EXECUTOR_KEY } from "../src/coldChainExecutor.js";

function fixture(options = {}) {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  let tail = Promise.resolve();
  const withLock = work => {
    const next = tail.then(work);
    tail = next.catch(() => {});
    return next;
  };
  const args = { storage, withLock, ...options };
  return { executor: createExecutor(args), restart: () => createExecutor(args), storage, args };
}
const policy = { legitimacy: { status: "legitimate", version: 1 } };
const entry = (f, id) => f.executor.snapshot().commands[id];

test("scenario controls distinguish cryptographic checks from client scope checks", () => {
  for (const [id, expected] of [
    ["normal", "allowed"], ["compressor", "allowed"], ["authorised-recovery", "allowed"],
    ["attack", "denied"], ["correct-but-unauthorised", "denied"], ["authority-breakout-attempt", "denied"],
  ]) assert.equal(evaluateCommand(createCommand(id), policy).decision, expected, id);
  const breakout = evaluateCommand(createCommand("authority-breakout-attempt"), policy);
  assert.equal(breakout.verification.valid, true);
  assert.equal(breakout.scope.reasonCode, "authority.parameter_denied");
  assert.equal(breakout.outcome, null); // Admission is NOT completion.
});

test("new events get distinct bounded authority, not a reused one-use capability", () => {
  const a = createCommand("normal"), b = createCommand("normal");
  assert.notEqual(a.payload.commandId, b.payload.commandId);
  assert.notEqual(a.record.actionEnvelopeHash, b.record.actionEnvelopeHash);
  assert.equal(a.record.actionEnvelope.decayPolicy.mode, "BOTH");
  assert.equal(a.record.actionEnvelope.limits.maxUses, 1);
  assert.ok(a.record.actionEnvelope.timeWindow.notAfter > Date.now());
  assert.equal(JSON.stringify(a).includes("actionSeedHex"), false);
});

test("client scope binds actual target and numeric parameters, not just labels", () => {
  const packet = createCommand("authorised-recovery");
  assert.equal(verifyAgentEnvelopeScope(packet.record, packet.payload).valid, true);
  assert.equal(verifyAgentEnvelopeScope(packet.record, { ...packet.payload, storeId: "999" }).valid, false);
  assert.equal(verifyAgentEnvelopeScope(packet.record, { ...packet.payload, operation: "alert_engineer" }).reasonCode, "authority.operation_denied");
  assert.equal(verifyAgentEnvelopeScope(packet.record, { ...packet.payload, value: 5 }).reasonCode, "authority.parameter_denied");
  assert.equal(verifyAgentEnvelopeScope(packet.record, { ...packet.payload, value: 50 }).valid, false);
  assert.equal(verifyAgentEnvelopeScope(packet.record, { ...packet.payload, unit: "f" }).valid, false);
});

test("future and expired envelopes are denied", () => {
  assert.equal(evaluateCommand(createCommand("normal", { now: Date.now() + 60000 }), policy).decision, "denied");
  assert.equal(evaluateCommand(createCommand("normal", { now: Date.now() - 600000 }), policy).decision, "denied");
});

test("fresh local legitimacy is checked rather than reference presence", async () => {
  const f = fixture();
  const id = await f.executor.queue("authorised-recovery");
  await f.executor.setLegitimacy("suspended");
  assert.equal((await f.executor.run(id)).evidence.reasonCode, "client.legitimacy_denied");
  assert.equal(entry(f, id).effectCount, 0);
  await f.executor.setLegitimacy("legitimate");
  assert.equal((await f.executor.run(id)).executionStatus, "completed");
  assert.equal(entry(f, id).effectCount, 1);
});

test("duplicate delivery and restart do not repeat completed effects", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  assert.equal((await f.executor.run(id)).executionStatus, "completed");
  assert.equal((await f.restart().run(id)).evidence.reasonCode, "client.already_completed");
  assert.equal(entry(f, id).effectCount, 1);
  assert.equal(Object.values(f.executor.snapshot().uses)[0], 1);
});

test("resuming an old alert does not undo a later authorised temperature change", async () => {
  const f = fixture();
  const alert = await f.executor.queue("normal");
  const recovery = await f.executor.queue("authorised-recovery");
  await f.executor.run(recovery);
  assert.equal(f.executor.snapshot().temperature, 4);
  await f.executor.run(alert);
  assert.equal(f.executor.snapshot().temperature, 4);
  assert.equal(entry(f, alert).effectCount, 1);
});

test("the simulated refrigeration loop cools telemetry without consuming another command", async () => {
  const f = fixture();
  for (const temperature of [4.5, 5, 5.5, 6, 6.5]) {
    assert.equal((await f.executor.restockStep()).temperature, temperature);
  }
  assert.deepEqual(f.executor.snapshot().order, []);
  assert.equal(f.executor.snapshot().compressorFault, false);
  const id = await f.executor.queue("normal");
  await f.executor.run(id);
  assert.equal(f.executor.snapshot().temperature, 6.5);
  assert.equal(await f.executor.coolStep(), 6.3);
  assert.equal(entry(f, id).effectCount, 1);
  assert.deepEqual(f.executor.assuranceSnapshot().records.map(({ event }) => event.kind),
    ["attempt.observed", "attempt.admitted", "execution.completed"]);
  assert.equal(Object.hasOwn(f.executor.snapshot(), "ledger"), false);
});

test("existing executor state survives the switch to the Assurance journal", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  const legacyLedger = [{ sequence: 1, entryHash: "historical-entry" }];
  f.storage.setItem(EXECUTOR_KEY, JSON.stringify({ ...f.executor.snapshot(), ledger: legacyLedger }));
  assert.equal((await f.restart().run(id)).executionStatus, "completed");
  assert.deepEqual(JSON.parse(f.storage.getItem(EXECUTOR_KEY)).ledger, legacyLedger);
  assert.equal(f.executor.assuranceSnapshot().checkpoint.height, 3);
});

test("all three blocked requests leave telemetry and cooling alone and record the rejection", async () => {
  let hostedCalls = 0;
  const f = fixture({ hosted: { prepare() { hostedCalls += 1; throw new Error("Unexpected hosted call"); } } });
  assert.equal((await f.executor.restockStep()).temperature, 4.5);
  for (const [scenario, reason] of [
    ["attack", "authority.not_found"],
    ["correct-but-unauthorised", "authority.operation_denied"],
    ["authority-breakout-attempt", "authority.parameter_denied"],
  ]) {
    const id = await f.executor.queue(scenario, { mode: "hosted" });
    assert.equal(f.executor.snapshot().temperature, 4.5);
    assert.equal((await f.executor.run(id)).evidence.reasonCode, reason);
    assert.equal(entry(f, id).effectCount, 0);
    assert.equal(f.executor.snapshot().temperature, 4.5);
    assert.equal(f.executor.snapshot().compressorFault, false);
    const events = f.executor.assuranceSnapshot().records.filter(({ event }) => event.correlationId === id);
    assert.deepEqual(events.map(({ event }) => event.kind), ["attempt.observed", "attempt.rejected", "execution.not_started"]);
    assert.equal(events[1].event.reasonCode, reason);
  }
  assert.equal(hostedCalls, 0);
  assert.equal(await f.executor.coolStep(), 4.3);
});

test("a compressor fault persists through alerts and dispatch until recovery executes", async () => {
  const f = fixture();
  const dispatch = await f.executor.queue("compressor");
  assert.equal((await f.executor.run(dispatch)).executionStatus, "completed");
  assert.equal(f.restart().snapshot().compressorFault, true);
  const alert = await f.executor.queue("normal");
  await f.executor.run(alert);
  assert.equal(await f.executor.coolStep(), 9.2);
  const recovery = await f.executor.queue("authorised-recovery");
  assert.equal(f.executor.snapshot().temperature, 9.2);
  assert.equal((await f.executor.run(recovery)).executionStatus, "completed");
  assert.equal(f.restart().snapshot().compressorFault, false);
  assert.equal(f.executor.snapshot().temperature, 4);
});

test("older executor state restores an outstanding compressor fault or a confirmed repair", async () => {
  const f = fixture();
  await f.executor.queue("compressor");
  const persistLegacyState = () => {
    const { compressorFault, ...state } = f.executor.snapshot();
    f.storage.setItem(EXECUTOR_KEY, JSON.stringify(state));
  };
  persistLegacyState();
  assert.equal(f.restart().snapshot().compressorFault, true);
  const recovery = await f.executor.queue("authorised-recovery");
  await f.executor.run(recovery);
  persistLegacyState();
  assert.equal(f.restart().snapshot().compressorFault, false);
});

test("records a rejected attempt with the Assurance SDK before reaching hosted services", async () => {
  let hostedCalls = 0;
  const f = fixture({ hosted: { prepare() { hostedCalls += 1; throw new Error("Unexpected hosted call"); } } });
  const id = await f.executor.queue("attack", { mode: "hosted" });
  assert.equal((await f.executor.run(id)).evidence.reasonCode, "authority.not_found");
  assert.equal(hostedCalls, 0);
  assert.equal(entry(f, id).effectCount, 0);

  const saved = f.restart().assuranceSnapshot();
  assert.equal(saved.error, "");
  assert.equal(saved.checkpoint.height, 3);
  const events = saved.records.map(({ event }) => event);
  assert.deepEqual(events.map(event => event.kind), ["attempt.observed", "attempt.rejected", "execution.not_started"]);
  assert.equal(events[1].reasonCode, "authority.not_found");
  assert.ok(events.every(event => event.correlationId === id && event.subjectDigest === events[0].subjectDigest));
  await f.executor.reset();
  assert.equal(f.restart().assuranceSnapshot().checkpoint, null);
});

test("an Assurance storage error surfaces as an evidence gap without changing a host decision", async () => {
  const f = fixture();
  const save = f.storage.setItem;
  f.storage.setItem = (key, value) => {
    if (key === ASSURANCE_KEY) throw new Error("Evidence store unavailable");
    save(key, value);
  };
  const id = await f.executor.queue("normal");
  assert.equal((await f.executor.run(id)).executionStatus, "completed");
  assert.equal(entry(f, id).effectCount, 1);
  assert.equal(f.executor.assuranceSnapshot().error, "Evidence store unavailable");
});

for (const fault of ["before-read", "after-read"]) test(fault + " resumes the SAME command after restart", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  const original = structuredClone(entry(f, id).packet);
  const interrupted = await f.executor.run(id, { fault });
  if (fault === "before-read") assert.deepEqual(interrupted.evidence.checks, {});
  assert.equal(entry(f, id).effectCount, 0);
  assert.equal((await f.restart().run(id)).executionStatus, "completed");
  assert.deepEqual(entry(f, id).packet, original);
  assert.equal(f.executor.snapshot().order.length, 1);
});

test("a queued command that expires during downtime halts without replacement", async t => {
  const f = fixture();
  const id = await f.executor.queue("normal", { validityMs: 5000 });
  await f.executor.run(id, { fault: "before-read" });
  const future = Date.now() + 10000;
  t.mock.method(Date, "now", () => future);
  assert.equal((await f.restart().run(id)).decision, "denied");
  assert.equal(entry(f, id).effectCount, 0);
  assert.equal(f.executor.snapshot().order.length, 1);
});

for (const [fault, effects] of [["before-effect", 0], ["after-effect", 1]]) test(fault + " remains uncertain and cannot replay", async () => {
  const f = fixture();
  const queued = await f.executor.queue("normal");
  const id = await f.executor.queue("authorised-recovery");
  assert.equal((await f.executor.run(id, { fault })).executionStatus, "unknown");
  assert.equal((await f.restart().run(id)).executionStatus, "unknown");
  assert.equal(entry(f, id).effectCount, effects);
  assert.equal((await f.executor.run(queued)).evidence.reasonCode, "client.other_outcome_unknown");
  await assert.rejects(f.executor.queue("normal"), /uncertain/);
  assert.equal((await f.executor.receipt(id)).outcome, null);
});

test("lost receipt is recoverable after expiry without a second effect", async t => {
  const f = fixture();
  const id = await f.executor.queue("normal", { validityMs: 5000 });
  assert.equal((await f.executor.run(id, { fault: "receipt-lost" })).outcome, null);
  const saved = entry(f, id).receipt;
  const future = Date.now() + 10000;
  t.mock.method(Date, "now", () => future);
  const result = await f.restart().receipt(id);
  assert.deepEqual(result.outcome, saved);
  assert.equal(result.evidence.reasonCode, "client.receipt_recovered");
  assert.deepEqual(result.evidence.checks, {});
  assert.equal(entry(f, id).effectCount, 1);
});

test("two executor instances share the lock and only one acts", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  const results = await Promise.all([f.executor.run(id), f.restart().run(id)]);
  assert.equal(results.filter(r => r.evidence.reasonCode === "client.admitted").length, 1);
  assert.equal(entry(f, id).effectCount, 1);
});

test("corrupt storage is not silently reset", async () => {
  const f = fixture();
  f.storage.setItem(EXECUTOR_KEY, "{broken");
  await assert.rejects(f.executor.queue("normal"), /corrupt/);
});

test("failure to persist the execution reservation prevents the effect", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  const save = f.storage.setItem;
  f.storage.setItem = (key, value) => {
    if (key === EXECUTOR_KEY && JSON.parse(value).commands[id]?.stage === "executing") throw new Error("Disk full");
    save(key, value);
  };
  await assert.rejects(f.executor.run(id), /Disk full/);
  assert.equal(entry(f, id).effectCount, 0);
});

test("a persisted executing marker becomes uncertain after an abrupt restart", async () => {
  const f = fixture();
  const id = await f.executor.queue("normal");
  const state = f.executor.snapshot();
  state.commands[id].stage = "executing";
  state.uses[state.commands[id].packet.record.actionEnvelopeHash] = 1;
  f.storage.setItem(EXECUTOR_KEY, JSON.stringify(state));
  assert.equal((await f.restart().run(id)).executionStatus, "unknown");
});

function hostedFixture() {
  const calls = [];
  const hosted = {
    prepare(config, result) { calls.push("prepare"); return { packet: { scenario: result.scenario, payload: result.payload, record: result.record, signature: result.signature } }; },
    async admit(config, context, save) { calls.push("admit"); context.report = { valid: true }; save(context); },
    async submit(config, context, receipt) { calls.push("submit"); assert.equal(receipt.status, "completed"); return { accepted: true }; },
  };
  return { ...fixture({ hosted }), hosted, calls };
}

test("offline execution makes no hosted calls", async () => {
  const f = hostedFixture();
  const id = await f.executor.queue("normal");
  await f.executor.run(id);
  assert.deepEqual(f.calls, []);
});

test("hosted admission failure prevents effects and completion reports", async () => {
  const f = hostedFixture();
  f.hosted.admit = async () => { throw new Error("Budget exhausted"); };
  const id = await f.executor.queue("authorised-recovery", { mode: "hosted" });
  assert.equal((await f.executor.run(id)).evidence.reasonCode, "hosted.admission_failed");
  assert.equal(entry(f, id).effectCount, 0);
  assert.equal(entry(f, id).receipt, null);
  assert.equal(f.calls.includes("submit"), false);
});

test("hosted admission precedes effects; completion reporting follows effects", async () => {
  const f = hostedFixture();
  const id = await f.executor.queue("normal", { mode: "hosted" });
  f.hosted.admit = async () => { assert.equal(entry(f, id).effectCount, 0); f.calls.push("admit"); };
  f.hosted.submit = async () => { assert.equal(entry(f, id).effectCount, 1); f.calls.push("submit"); return { accepted: true }; };
  await f.executor.run(id);
  assert.deepEqual(f.calls, ["prepare", "admit", "submit"]);
});

test("hosted reporting failure retains receipt; retry does not mint or act again", async () => {
  const f = hostedFixture();
  const id = await f.executor.queue("normal", { mode: "hosted" });
  f.hosted.submit = async () => { throw new Error("Report service down"); };
  await f.executor.run(id);
  assert.equal(entry(f, id).stage, "completed");
  assert.match(entry(f, id).reportError, /down/);
  f.hosted.submit = async () => { f.calls.push("retry-report"); return { accepted: true }; };
  await f.restart().receipt(id);
  assert.deepEqual(f.calls, ["prepare", "admit", "retry-report"]);
  assert.equal(entry(f, id).effectCount, 1);
  assert.equal(entry(f, id).reportError, null);
});

test("expiry during hosted admission is rechecked before the effect", async t => {
  const f = hostedFixture();
  const id = await f.executor.queue("normal", { mode: "hosted", validityMs: 5000 });
  const future = Date.now() + 10000;
  f.hosted.admit = async () => { t.mock.method(Date, "now", () => future); };
  assert.equal((await f.executor.run(id)).decision, "denied");
  assert.equal(entry(f, id).effectCount, 0);
  assert.equal(entry(f, id).receipt, null);
});
