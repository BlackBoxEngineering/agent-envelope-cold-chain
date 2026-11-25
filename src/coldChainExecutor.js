import {
  createCommand, evaluateCommand, makeDecision, executionOutcome, RESTOCKING_ALERT_C,
} from "./coldChainAuthority.js";
import { createColdChainAssurance } from "./coldChainAssurance.js";

export const EXECUTOR_KEY = "agentenvelope:cold-chain-executor:v2";
const emptyState = () => ({
  version: 2, commands: {}, order: [], uses: {}, temperature: 4, compressorFault: false,
  legitimacy: { status: "legitimate", version: 1 },
});

function legacyCompressorFault(state) {
  const commands = state.order.map(id => state.commands[id]).filter(Boolean);
  const fault = commands.find(({ packet }) => packet?.scenario?.id === "compressor");
  if (!fault) return false;
  const faultTime = fault.packet.payload.issuedAt;
  return !commands.some(({ packet, effectCount, receipt }) => effectCount > 0 &&
    packet?.payload?.operation === "restore_safe_temperature" && (receipt?.completedAt ?? packet.payload.issuedAt) >= faultTime);
}

// Browser storage is a DEMO persistence mechanism, not tamper-resistant custody.
// All command transitions use one cross-tab Web Lock; unsupported storage/locks
// fail closed rather than pretending that in-memory checks survive a restart.
export function createExecutor({ storage, withLock, hosted } = {}) {
  if (!storage || !withLock) throw new Error("Persistent storage and executor locking are required.");
  const assurance = createColdChainAssurance(storage);
  function read() {
    const raw = storage.getItem(EXECUTOR_KEY);
    if (raw === null) return emptyState();
    let state;
    try { state = JSON.parse(raw); } catch { throw new Error("Executor history is corrupt; execution is blocked. Explicitly reset the demo to start over."); }
    if (state?.version !== 2 || !state.commands || !Array.isArray(state.order) ||
        !state.uses || !state.legitimacy ||
        !Number.isFinite(state.temperature) ||
        (state.compressorFault !== undefined && typeof state.compressorFault !== "boolean")) throw new Error("Executor history is invalid; execution is blocked.");
    if (state.compressorFault === undefined) state.compressorFault = legacyCompressorFault(state);
    return state;
  }
  function write(state) {
    // Callers do not proceed to effects unless this succeeds.
    storage.setItem(EXECUTOR_KEY, JSON.stringify(state));
  }
  function update(change) {
    const state = read();
    change(state);
    write(state);
    return state;
  }
  function recordResult(id, result, stage) {
    update(state => {
      const entry = state.commands[id];
      if (stage) entry.stage = stage;
      entry.lastResult = result;
    });
    return result;
  }
  function eventReporter({ payload, signature, record }) {
    const subject = { payload, signature, record };
    return (kind, reasonCode, observedAt = Date.now()) => assurance.report({
      kind, reasonCode, observedAt, correlationId: payload.commandId,
    }, subject);
  }
  function currentResult(entry, state) {
    return evaluateCommand(entry.packet, {
      legitimacy: state.legitimacy,
      uses: state.uses[entry.packet.record?.actionEnvelopeHash] ?? 0,
    });
  }
  async function publishReceipt(id, config) {
    let state = read(), entry = state.commands[id];
    if (entry.mode !== "hosted" || !entry.receipt || !entry.receiptDelivered || entry.hosted?.outcomeReceipt) return;
    try {
      const receipt = await hosted.submit(config, entry.hosted, entry.receipt);
      update(s => { s.commands[id].hosted.outcomeReceipt = receipt; s.commands[id].reportError = null; });
    } catch (error) {
      // Completion cannot be undone by an unavailable reporting service.
      update(s => { s.commands[id].reportError = error.message; });
    }
  }
  return {
    snapshot: read,
    assuranceSnapshot: assurance.snapshot,
    queue(scenarioId, { mode = "offline", validityMs = 300_000 } = {}) {
      return withLock(() => {
        if (!["offline", "hosted"].includes(mode)) throw new Error("Invalid execution mode");
        const packet = createCommand(scenarioId, { validityMs });
        const id = packet.payload.commandId;
        update(state => {
          // Do not issue new work around an uncertain prior physical effect.
          if (Object.values(state.commands).some(e => ["executing", "unknown"].includes(e.stage))) {
            throw new Error("An earlier outcome is uncertain. Investigate before issuing more commands.");
          }
          state.commands[id] = { packet, mode, stage: "queued", receipt: null, receiptDelivered: false, effectCount: 0 };
          state.order.unshift(id);
          // Only simulated physical incidents can change the sensor inputs at intake.
          const { incident } = packet.scenario;
          if (incident) {
            state.temperature = Math.max(state.temperature, incident.temperature);
            if (incident.compressorFault) state.compressorFault = true;
          }
        });
        return id;
      });
    },
    restockStep() {
      return withLock(() => update(state => {
        // Net warming of the zone air while the door is open.
        const sample = Math.min(RESTOCKING_ALERT_C + 0.5, state.temperature + 0.5);
        state.temperature = Math.max(state.temperature, Number(sample.toFixed(1)));
      }));
    },
    coolStep() {
      return withLock(() => {
        const state = read();
        if (state.compressorFault || state.temperature <= 4) return state.temperature;
        state.temperature = Number(Math.max(4, state.temperature - 0.2).toFixed(1));
        write(state);
        return state.temperature;
      });
    },
    setLegitimacy(status) {
      return withLock(() => {
        if (!["legitimate", "suspended"].includes(status)) throw new Error("Invalid local policy");
        return update(state => { state.legitimacy = { status, version: state.legitimacy.version + 1 }; });
      });
    },
    run(id, { fault = "none", config } = {}) {
      return withLock(async () => {
        let state = read(), entry = state.commands[id];
        if (!entry) throw new Error("Unknown command");
        const report = eventReporter(entry.packet);
        const finish = async (result, kind, stage) => {
          const saved = recordResult(id, result, stage);
          await report(kind, result.evidence.reasonCode);
          return saved;
        };
        if (fault === "before-read" && entry.stage === "queued") {
          const unread = makeDecision({ ...entry.packet, verification: {}, scope: {}, checksDeferred: true, outcome: null },
            "paused", "client.not_read", "Delivery interrupted before the executor read the command. The original command remains queued; no admission checks ran.");
          return finish({ ...unread, executionStatus: "queued" }, "delivery.interrupted");
        }
        const reject = async (result, stage) => {
          const saved = await finish(result, "attempt.rejected", stage);
          await report("execution.not_started");
          return saved;
        };
        await report("attempt.observed");
        let result = currentResult(entry, state);
        if (entry.stage === "completed") {
          result = makeDecision(result, "denied", "client.already_completed", "Execution refused: this command already completed. Retrieve its stored receipt instead.");
          return reject({ ...result, executionStatus: "completed", outcome: entry.receiptDelivered ? entry.receipt : null });
        }
        if (["executing", "unknown"].includes(entry.stage)) {
          result = makeDecision(result, "paused", "client.outcome_unknown", "A prior attempt may have acted. Execution is blocked pending investigation.");
          return finish({ ...result, executionStatus: "unknown" }, "attempt.paused", "unknown");
        }
        if (Object.entries(state.commands).some(([otherId, item]) => otherId !== id && ["executing", "unknown"].includes(item.stage))) {
          result = makeDecision(result, "paused", "client.other_outcome_unknown", "Another command in this zone has an uncertain outcome. Execution is blocked.");
          return finish({ ...result, executionStatus: entry.stage }, "attempt.paused");
        }
        update(s => { s.commands[id].stage = "received"; });
        if (fault === "after-read") {
          result = makeDecision(result, "paused", "client.not_started", "Read but not started. Resume this original command only if its rules still permit execution.");
          return finish({ ...result, executionStatus: "received" }, "attempt.paused");
        }
        if (result.decision !== "allowed") return reject(result, "received");
        if (entry.mode === "hosted") {
          try {
            if (!entry.hosted) {
              const context = hosted.prepare(config, result);
              update(s => { s.commands[id].hosted = context; s.commands[id].packet = context.packet; });
            }
            entry = read().commands[id];
            await hosted.admit(config, entry.hosted, context => {
              update(s => { s.commands[id].hosted = context; });
            });
          } catch (error) {
            state = read(); entry = state.commands[id];
            result = makeDecision(currentResult(entry, state), "denied", "hosted.admission_failed", error.message);
            return reject(result, "received");
          }
        }
        // The window may have expired while hosted checks were in flight.
        state = read(); entry = state.commands[id];
        result = currentResult(entry, state);
        if (result.decision !== "allowed") return reject(result, "received");
        const authorityKey = entry.packet.record.actionEnvelopeHash;
        const admittedAt = Date.now();
        update(s => {
          s.uses[authorityKey] = (s.uses[authorityKey] ?? 0) + 1;
          s.commands[id].stage = "executing"; // Durable reservation BEFORE effect.
        });
        if (fault === "before-effect") {
          const admissionReason = result.evidence.reasonCode;
          result = makeDecision(result, "paused", "client.outcome_unknown", "Interrupted after reserving execution. After restart the executor must treat the outcome as uncertain.");
          const saved = recordResult(id, { ...result, executionStatus: "unknown" }, "unknown");
          await report("attempt.admitted", admissionReason, admittedAt);
          await report("execution.unknown", result.evidence.reasonCode);
          return saved;
        }
        update(s => {
          // Observation/dispatch must not change the refrigeration controls.
          if (entry.packet.payload.operation === "restore_safe_temperature") {
            s.temperature = entry.packet.payload.value;
            s.compressorFault = false;
          }
          s.commands[id].effectCount += 1; // Observable simulator effect only.
        });
        if (fault === "after-effect") {
          const admissionReason = result.evidence.reasonCode;
          result = makeDecision(result, "paused", "client.outcome_unknown", "The simulator acted but its receipt was not saved. Do not automatically repeat the command.");
          const saved = recordResult(id, { ...result, executionStatus: "unknown" }, "unknown");
          await report("attempt.admitted", admissionReason, admittedAt);
          await report("execution.unknown", result.evidence.reasonCode);
          return saved;
        }
        const receipt = executionOutcome(entry.packet, result.evidence);
        const delivered = fault !== "receipt-lost";
        update(s => {
          const item = s.commands[id];
          item.stage = "completed"; item.receipt = receipt; item.receiptDelivered = delivered;
          item.lastResult = delivered
            ? { ...result, outcome: receipt, executionStatus: "completed" }
            : { ...makeDecision(result, "paused", "client.receipt_lost", "Completed at the simulated device, but the reply was lost. Retrieve the receipt; do not re-execute."),
                outcome: null, executionStatus: "receipt-missing" };
        });
        await report("attempt.admitted", result.evidence.reasonCode, admittedAt);
        await report("execution.completed");
        if (!delivered) await report("receipt.delivery_failed", "client.receipt_lost");
        if (delivered) await publishReceipt(id, config);
        return read().commands[id].lastResult;
      });
    },
    receipt(id, { config } = {}) {
      return withLock(async () => {
        const state = read(), entry = state.commands[id];
        if (!entry) throw new Error("Unknown command");
        const report = eventReporter(entry.packet);
        // Retrieval is historical evidence, not fresh execution permission.
        if (!entry.receipt) {
          const result = recordResult(id, {
            ...makeDecision(currentResult(entry, state), "paused", "client.no_receipt", "No completed receipt is available. This does not prove that no effect occurred."),
            executionStatus: ["executing", "unknown"].includes(entry.stage) ? "unknown" : entry.stage,
          });
          await report("receipt.unavailable", result.evidence.reasonCode);
          return result;
        }
        const result = {
          ...makeDecision({ ...(entry.lastResult ?? entry.packet), checksDeferred: true }, "recorded", "client.receipt_recovered", "Historical completion receipt recovered. No command was executed or minted; no fresh admission checks were made."),
          outcome: entry.receipt, executionStatus: "completed",
        };
        update(s => { s.commands[id].receiptDelivered = true; s.commands[id].lastResult = result; });
        await report("receipt.recovered", result.evidence.reasonCode);
        await publishReceipt(id, config);
        return result;
      });
    },
    reset() { return withLock(() => { write(emptyState()); assurance.reset(); }); },
  };
}
