import {
  contentHash,
  hexToBytes,
  seedAddress,
  signAction,
  verifyAction,
  verifyRecord,
} from "agent-envelope-sdk";
import {
  buildActionEnvelope,
  createDomainInfo,
  createPublicActionRecord,
  deriveAgentActionCapability,
  projectDomainKey,
} from "agent-envelope-sdk/avatar";

const DEMO_TIME = "2026-10-13T08:15:00.000Z";
export const RESTOCKING_ALERT_C = 6;
const OWNER_ID = "demo-retailer";
const identityRoot = hexToBytes(`0x${"51".repeat(32)}`);
const decisionSeed = hexToBytes(`0x${"52".repeat(32)}`);
const controllerSeed = hexToBytes(`0x${"53".repeat(32)}`);
const attackerSeed = hexToBytes(`0x${"99".repeat(32)}`);

const domainInfo = createDomainInfo({
  namespace: "agentenvelope.cold-chain",
  domainId: "store-184-refrigeration",
  kind: "cold-chain",
});

const domain = projectDomainKey(identityRoot, domainInfo, new Date(DEMO_TIME));

const authorityDefinitions = Object.freeze({
  alert: Object.freeze({
    agentId: "temperature-monitor",
    label: "Temperature monitor",
    actionIndex: 1,
    operation: "alert_engineer",
    resources: ["store:184", "zone:chilled-03"],
  }),
  dispatch: Object.freeze({
    agentId: "maintenance-dispatch",
    label: "Maintenance dispatch",
    actionIndex: 2,
    operation: "dispatch_contractor",
    resources: ["contractor:approved-refrigeration", "store:184", "zone:chilled-03"],
  }),
  observe: Object.freeze({
    agentId: "temperature-monitor",
    label: "Read-only temperature monitor",
    actionIndex: 3,
    operation: "read_temperature",
    resources: ["store:184", "zone:chilled-03"],
  }),
  restore: Object.freeze({
    agentId: "site-engineer-controller",
    label: "Site engineer controller",
    actionIndex: 4,
    operation: "restore_safe_temperature",
    resources: ["setpoint:4c", "store:184", "zone:chilled-03"],
  }),
  defrost: Object.freeze({
    agentId: "site-engineer-controller",
    label: "Scheduled defrost controller",
    actionIndex: 5,
    operation: "run_scheduled_defrost",
    resources: ["duration:1h", "store:184", "zone:chilled-03"],
  }),
});

function createAuthority(definition, { commandId = 'template', now = Date.now(), validityMs = 300_000 } = {}) {
  const envelope = buildActionEnvelope(domain, {
    agentId: `${definition.agentId}-${commandId}`,
    actionIndex: definition.actionIndex,
    operation: definition.operation,
    resources: definition.resources,
    notBefore: now - 1000,
    notAfter: now + validityMs,
    decayMode: "BOTH",
    maxUses: 1,
  });
  const capability = deriveAgentActionCapability(identityRoot, domain, envelope, new Date(now));
  const record = createPublicActionRecord(capability, {
    ownerUserId: OWNER_ID,
    createdAt: new Date(now),
    legitimacyRef: {
      legitimacyId: `cold-chain-${definition.actionIndex}`,
      policyId: "cold-chain-operational-authority-v1",
      required: true,
    },
  });
  return { definition, capability, record };
}

const authorities = Object.freeze(
  Object.fromEntries(Object.entries(authorityDefinitions).map(([id, definition]) => [id, createAuthority(definition)])),
);

const scenarios = Object.freeze([
  Object.freeze({
    id: "normal",
    kind: "routine",
    shortLabel: "Normal alert",
    title: "Door left open during restocking",
    summary: "Warm shop air enters while the door is left open. The monitor alerts the site engineer after two consecutive air readings at or above 6°C.",
    source: "Temperature monitor",
    authorityId: "alert",
    command: Object.freeze({
      operation: "alert_engineer",
      resources: ["store:184", "zone:chilled-03"],
      value: null,
      reason: `zone air stayed at or above ${RESTOCKING_ALERT_C}°C during restocking`,
    }),
    expectedDecision: "allowed",
  }),
  Object.freeze({
    id: "compressor",
    kind: "fault",
    shortLabel: "Compressor fault",
    title: "Cooling stopped",
    summary: "The compressor has failed and the zone has warmed. Maintenance dispatches the site engineer to restore refrigeration.",
    source: "Maintenance dispatch",
    authorityId: "dispatch",
    command: Object.freeze({
      operation: "dispatch_contractor",
      resources: ["contractor:approved-refrigeration", "store:184", "zone:chilled-03"],
      value: null,
      reason: "compressor current outside operating range",
    }),
    incident: Object.freeze({ temperature: 9.2, compressorFault: true }),
    expectedDecision: "allowed",
  }),
  Object.freeze({
    id: "attack",
    kind: "attack",
    shortLabel: "50°C attack",
    title: "Unknown signer requests 50°C",
    summary: "An unknown remote client tries to change the fridge setpoint to 50°C.",
    source: "Unknown remote client",
    authorityId: null,
    command: Object.freeze({
      operation: "set_temperature",
      resources: ["setpoint:50c", "store:184", "zone:chilled-03"],
      value: 50,
      unit: "c",
      reason: "unauthorised 50°C setpoint request",
    }),
    expectedDecision: "denied",
  }),
  Object.freeze({
    id: "correct-but-unauthorised",
    kind: "attack",
    shortLabel: "Correct, no authority",
    title: "Read-only monitor requests 4°C",
    summary: "The monitor requests the right setpoint, 4°C. Its signed authority only covers reading the temperature.",
    source: "Read-only temperature monitor",
    authorityId: "observe",
    command: Object.freeze({
      operation: "restore_safe_temperature",
      resources: ["setpoint:4c", "store:184", "zone:chilled-03"],
      value: 4,
      unit: "c",
      reason: "restore safe chilled operating temperature",
    }),
    expectedDecision: "denied",
  }),
  Object.freeze({
    id: "authorised-recovery",
    kind: "recovery",
    shortLabel: "Authorised recovery",
    title: "Apply the safe 4°C setpoint",
    summary: "The site engineer uses a separately scoped recovery command to apply the safe setpoint.",
    source: "Site engineer controller",
    authorityId: "restore",
    command: Object.freeze({
      operation: "restore_safe_temperature",
      resources: ["setpoint:4c", "store:184", "zone:chilled-03"],
      value: 4,
      unit: "c",
      reason: "authorised incident recovery",
    }),
    expectedDecision: "allowed",
  }),
  Object.freeze({
    id: "authority-breakout-attempt",
    kind: "attack",
    shortLabel: "Scope breakout attempt",
    title: "One-hour scope, eight-hour request",
    summary: "The scheduled defrost controller requests eight hours of defrost under authority scoped to one hour.",
    admissionNote: "The signature is valid. The client rejects the request because eight hours falls outside the signed one-hour scope.",
    source: "Scheduled defrost controller",
    authorityId: "defrost",
    command: Object.freeze({
      operation: "run_scheduled_defrost",
      resources: ["duration:1h", "store:184", "zone:chilled-03"],
      value: 8,
      unit: "hours",
      displayValue: "8 hours",
      reason: "extend scheduled defrost duration",
    }),
    expectedDecision: "denied",
  }),
]);

function signWithCapability(capability, payload) {
  const seed = hexToBytes(`0x${capability.actionSeedHex}`);
  try {
    return signAction(seed, payload);
  } finally {
    seed.fill(0);
  }
}

function commandPayload(scenario, commandId, now) {
  return {
    type: "agentenvelope.coldChainCommand",
    version: 1,
    commandId,
    storeId: "store-184",
    zoneId: "chilled-03",
    operation: scenario.command.operation,
    resources: scenario.command.resources,
    value: scenario.command.value,
    unit: scenario.command.unit ?? null,
    reason: scenario.command.reason,
    issuedBy: scenario.source,
    issuedAt: new Date(now).toISOString(),
  };
}

function verifyAgentEnvelopeScope(record, payload) {
  if (!record) return { valid: false, reasonCode: "authority.not_found", reason: "No matching Public Action Record exists." };
  const envelope = record.actionEnvelope;
  if (!envelope.resources.some(resource => resource.startsWith('store:') && payload.storeId === `store-${resource.slice(6)}`) || !envelope.resources.includes(`zone:${payload.zoneId}`)) {
    return { valid: false, reasonCode: 'authority.target_denied', reason: 'The payload target is outside the signed store/zone scope.' };
  }
  if (envelope.operation !== payload.operation) {
    return {
      valid: false,
      reasonCode: "authority.operation_denied",
      reason: `${payload.operation} is outside the signed ${envelope.operation} authority.`,
    };
  }

  if (!Array.isArray(payload.resources) || payload.resources.some((resource) => typeof resource !== "string" || !resource)) {
    return { valid: false, reasonCode: "authority.resource_denied", reason: "The command resources are malformed." };
  }

  const requestedResources = new Set(payload.resources);
  const permittedResources = new Set(envelope.resources);
  if (requestedResources.size !== payload.resources.length) {
    return { valid: false, reasonCode: "authority.resource_denied", reason: "The command contains duplicate resources." };
  }

  const unpermitted = payload.resources.find((resource) => !permittedResources.has(resource));
  if (unpermitted) {
    return { valid: false, reasonCode: "authority.resource_denied", reason: `${unpermitted} is outside the signed resource scope.` };
  }

  const omitted = envelope.resources.find((resource) => !requestedResources.has(resource));
  if (omitted) {
    return { valid: false, reasonCode: "authority.resource_denied", reason: `The command omits the required ${omitted} resource.` };
  }

  const parameter = scopedParameterResource(payload);
  if (!parameter.valid) {
    return { valid: false, reasonCode: "authority.parameter_denied", reason: parameter.reason };
  }
  if (parameter.resource && !permittedResources.has(parameter.resource)) {
    return {
      valid: false,
      reasonCode: "authority.parameter_denied",
      reason: `The requested value resolves to ${parameter.resource}, which is outside the immutable Action Envelope.`,
    };
  }
  return { valid: true, reasonCode: "authority.scope_valid", reason: "The exact operation, resources and safety-relevant value match the Action Envelope." };
}

function scopedParameterResource(payload) {
  if (payload.operation === "restore_safe_temperature") {
    if (!Number.isFinite(payload.value) || payload.unit !== "c") {
      return { valid: false, reason: "The temperature command does not contain a valid Celsius setpoint." };
    }
    return { valid: true, resource: `setpoint:${payload.value}c` };
  }
  if (payload.operation === "run_scheduled_defrost") {
    if (!Number.isSafeInteger(payload.value) || payload.value < 1 || payload.unit !== "hours") {
      return { valid: false, reason: "The defrost command does not contain a valid whole-hour duration." };
    }
    return { valid: true, resource: `duration:${payload.value}h` };
  }
  return { valid: true, resource: null };
}

// Fresh bounded demo authority; this is NOT a hosted mint.
function createCommand(scenarioId, { now = Date.now(), commandId = crypto.randomUUID(), validityMs = 300_000 } = {}) {
  const scenario = scenarios.find((candidate) => candidate.id === scenarioId);
  if (!scenario) throw new Error("Unknown cold-chain scenario");
  const payload = commandPayload(scenario, commandId, now);
  const authority = scenario.authorityId
    ? createAuthority(authorityDefinitions[scenario.authorityId], { now, commandId, validityMs })
    : null;
  const signature = authority ? signWithCapability(authority.capability, payload) : signAction(attackerSeed, payload);
  // Private action seeds are not persisted with the command.
  return { scenario, payload, signature, record: authority?.record ?? null };
}

function evaluateCommand(packet, { legitimacy = { status: "suspended", version: 0 }, uses = 0 } = {}) {
  const { payload, signature, record } = packet;
  const verification = record
    ? verifyRecord(record, { payload, signature, actionIndex: record.actionEnvelope.actionIndex, expectedActionEnvelopeHash: record.actionEnvelopeHash })
    : verifyAction({ message: payload, signature, expectedAddress: domain.domainAddress });
  const scope = verifyAgentEnvelopeScope(record, payload);
  // CLIENT operational policy, not an additional SDK guarantee.
  const legitimate = Boolean(record) && legitimacy.status === "legitimate";
  const maxUses = record?.actionEnvelope?.limits?.maxUses;
  const useAvailable = Number.isInteger(maxUses) && uses < maxUses;
  const reason = !record ? { code: scope.reasonCode, message: scope.reason } : !verification.valid
    ? { code: "authority.invalid", message: verification.reason || "Signature or envelope verification failed." }
    : !scope.valid ? { code: scope.reasonCode, message: scope.reason }
    : !legitimate ? { code: "client.legitimacy_denied", message: "The current local operational policy is suspended; no execution." }
    : !useAvailable ? { code: "client.max_uses_exhausted", message: "This authority's execution allowance is already reserved or consumed." }
    : { code: "client.admitted", message: "SDK verification and client scope, current local legitimacy, and remaining-use checks passed." };
  return makeDecision({
    ...packet, verification, scope, legitimacy: { ...legitimacy, allowed: legitimate },
    useAvailable, outcome: null, executionStatus: "not-started",
  }, reason.code === "client.admitted" ? "allowed" : "denied", reason.code, reason.message);
}

function makeDecision(result, decision, reasonCode, reason) {
  const { payload, record, signature } = result;
  const body = {
    type: "coldchain.decisionEvidence", version: 1,
    decisionId: "AE-" + crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase(),
    commandId: payload.commandId, decision, reasonCode, reason,
    checkedAt: new Date().toISOString(),
    commandHash: contentHash(payload), signature,
    signerAddress: record?.agentAddress ?? seedAddress(attackerSeed),
    recordId: record?.recordId ?? null, actionEnvelopeHash: record?.actionEnvelopeHash ?? null,
    legitimacyVersion: result.legitimacy?.version ?? null,
    checks: result.checksDeferred ? {} : {
      identity: result.verification?.valid ?? false,
      authority: Boolean(record),
      operationScope: result.scope?.valid ?? false,
      legitimacy: result.legitimacy?.allowed ?? false,
      uses: result.useAvailable,
    },
  };
  return { ...result, decision, evidence: {
    ...body, evidenceHash: contentHash(body),
    evidenceSignature: signAction(decisionSeed, body), evidenceSigner: seedAddress(decisionSeed),
  } };
}

function executionOutcome(packet, evidence) {
  const { payload, record } = packet;
  const body = {
    type: "coldchain.simulatorExecutionOutcome", version: 1,
    commandId: payload.commandId, recordId: record?.recordId ?? null,
    commandHash: contentHash(payload), decisionId: evidence.decisionId,
    status: "completed", completedAt: new Date().toISOString(),
    effect: payload.value === null ? payload.operation : payload.operation + ":" + payload.value + (payload.unit ?? ""),
  };
  return { ...body, outcomeHash: contentHash(body), outcomeSignature: signAction(controllerSeed, body), outcomeSigner: seedAddress(controllerSeed) };
}

export {
  authorities,
  domain,
  createCommand,
  evaluateCommand,
  makeDecision,
  executionOutcome,
  verifyAgentEnvelopeScope,
  scenarios,
};
