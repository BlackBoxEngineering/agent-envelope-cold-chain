import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleOff,
  ClipboardCheck,
  DatabaseZap,
  DoorOpen,
  FileCheck2,
  Fingerprint,
  Gauge,
  KeyRound,
  Link2,
  LockKeyhole,
  Play,
  RadioTower,
  RotateCcw,
  ServerCog,
  ShieldCheck,
  Snowflake,
  Thermometer,
  TriangleAlert,
  UserRoundCheck,
  X,
  XCircle,
} from "lucide-react";
import { authorities, domain, scenarios, RESTOCKING_ALERT_C } from "./coldChainAuthority.js";
import {
  clearHostedConfig,
  hostedConfigStatus,
  hostedRoleSummaries,
  initialHostedConfig,
  prepareHostedCommand,
  admitHostedCommand,
  submitHostedCompletion,
  saveHostedConfig,
} from "./coldChainHosted.js";

import { createExecutor } from "./coldChainExecutor.js";

const viewIds = new Set(["run", "authority", "evidence", "setup"]);
const VIEW_KEY = "agent-envelope-cold-chain:view";
const incidentScenarios = [
  ...scenarios.filter(item => item.id !== "authorised-recovery"),
  scenarios.find(item => item.id === "authorised-recovery"),
].filter(Boolean);

function initialView() {
  const requested = new URLSearchParams(window.location.search).get("view");
  if (viewIds.has(requested)) return requested;
  const stored = window.localStorage.getItem(VIEW_KEY);
  return viewIds.has(stored) ? stored : "run";
}

function App() {
  const [view, setView] = useState(initialView);
  const executor = useRef(null);
  if (!executor.current) executor.current = createExecutor({
    storage: window.localStorage,
    withLock: (work) => {
      if (!navigator.locks) return Promise.reject(new Error("This demo requires Web Locks; execution is blocked in this browser."));
      return navigator.locks.request("cold-chain-executor-v2", work);
    },
    hosted: { prepare: prepareHostedCommand, admit: admitHostedCommand, submit: submitHostedCompletion },
  });
  const [clientError, setClientError] = useState("");
  const [snapshot, setSnapshot] = useState(() => {
    try { return executor.current.snapshot(); }
    catch { return { commands: {}, order: [], temperature: 4, compressorFault: false, legitimacy: { status: "suspended" } }; }
  });
  const [activeId, setActiveId] = useState(snapshot.order[0] ?? "");
  const [scenarioId, setScenarioId] = useState(snapshot.commands[activeId]?.packet.scenario.id ?? "normal");
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState("paused");
  const [mode, setMode] = useState("offline");
  const [fault, setFault] = useState("none");
  const [validityMs, setValidityMs] = useState(300_000);
  const [engineerVisit, setEngineerVisit] = useState(null);
  const [hostedConfig, setHostedConfig] = useState(() => initialHostedConfig());
  const timers = useRef(new Set());
  const active = snapshot.commands[activeId];
  const result = active?.lastResult ?? null;
  const assurance = view === "run" || view === "evidence" ? executor.current.assuranceSnapshot() : null;
  const engineerNotices = assurance?.records.filter(({ event }) => event.kind === "attempt.rejected") ?? [];
  const hasEngineerNotice = result?.decision === "denied" && engineerNotices.some(({ event }) =>
    event.correlationId === activeId && event.reasonCode === result.evidence.reasonCode &&
    event.observedAt >= Date.parse(result.evidence.checkedAt));
  const { temperature, compressorFault } = snapshot;
  const coolingNeeded = !compressorFault && temperature > 4 && phase !== "restocking";
  const scenario = scenarios.find(item => item.id === scenarioId) ?? scenarios[0];
  const displayedMode = active?.mode ?? mode;
  const hostedState = {
    ...hostedConfigStatus(hostedConfig),
    label: displayedMode === "offline" ? "offline" : active?.reportError ? "report pending" : active?.hosted?.outcomeReceipt ? "recorded" : active?.hosted?.report?.valid ? "admitted" : "approval required",
    message: displayedMode === "offline" ? "Local SDK verification plus client execution policy. No hosted calls."
      : active?.reportError ? "Execution completed; reporting remains pending: " + active.reportError
      : active?.hosted?.outcomeReceipt ? "Completion report accepted. See the receipt for witness and MIR status."
      : "Hosted mint, registration and current verification must succeed before the simulated effect.",
    publishing: phase === "verifying" && displayedMode === "hosted",
    records: active?.hosted?.outcomeReceipt ? [{
      roleLabel: active.hosted.roleLabel, record: active.packet.record,
      report: active.hosted.report, outcomeReceipt: active.hosted.outcomeReceipt,
    }] : [],
    recordUrl: active?.hosted?.registered ? "https://agentenvelope.io/records/" + active.packet.record.recordId : "",
    ledgerUrl: active?.hosted?.registered ? "https://agentenvelope.io/ledger?tab=activity" : "",
  };

  function clearScheduledWork() {
    timers.current.forEach(timer => window.clearTimeout(timer));
    timers.current.clear();
  }
  function schedule(callback, delay) {
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      callback();
    }, delay);
    timers.current.add(timer);
  }
  useEffect(() => () => clearScheduledWork(), []);
  useEffect(() => {
    const syncView = () => {
      const next = initialView();
      setView(next);
      window.localStorage.setItem(VIEW_KEY, next);
    };
    window.addEventListener("popstate", syncView);
    return () => window.removeEventListener("popstate", syncView);
  }, []);
  useEffect(() => {
    const refresh = () => { try { setSnapshot(executor.current.snapshot()); } catch (error) { setClientError(error.message); } };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  useEffect(() => {
    if (!running || !coolingNeeded) return undefined;
    let cancelled = false;
    const interval = window.setInterval(() => {
      void executor.current.coolStep()
        .then(() => { if (!cancelled) setSnapshot(executor.current.snapshot()); })
        .catch(error => { if (!cancelled) setClientError(error.message); });
    }, 900);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [running, coolingNeeded]);
  function sync(id = activeId) {
    const state = executor.current.snapshot();
    setSnapshot(state);
    setActiveId(id);
    if (state.commands[id]) setScenarioId(state.commands[id].packet.scenario.id);
    return state.commands[id]?.lastResult;
  }
  async function perform(work, { settle = true } = {}) {
    clearScheduledWork();
    setClientError("");
    setPhase("verifying");
    try {
      const id = await work();
      const next = sync(id);
      setPhase(next?.decision === "denied" ? "denied" : next?.executionStatus === "completed" ? "allowed" : "monitoring");
      if (settle) schedule(() => setPhase("monitoring"), 700);
      return { id, result: next };
    } catch (error) {
      setClientError(error.message);
      try { sync(executor.current.snapshot().order[0] ?? ""); } catch {}
      setPhase("monitoring");
      return null;
    }
  }
  function selectScenario(id) {
    if (!running || phase !== "monitoring") return;
    setEngineerVisit(null);
    setScenarioId(id);
    if (id === "normal") {
      clearScheduledWork();
      setClientError("");
      setActiveId("");
      setPhase("restocking");
      document.getElementById("refrigeration")?.scrollIntoView({ block: "nearest" });
      sampleOpenDoor();
      return;
    }
    submitScenario(id);
  }
  function sampleOpenDoor(previousSampleHigh = false) {
    schedule(() => {
      void executor.current.restockStep().then(state => {
        setSnapshot(state);
        const sampleHigh = state.temperature >= RESTOCKING_ALERT_C;
        // The restocking crew closes the door when the monitor raises the alert.
        if (sampleHigh && previousSampleHigh) submitScenario("normal");
        else sampleOpenDoor(sampleHigh);
      }).catch(error => {
        setClientError(error.message);
        setPhase("monitoring");
      });
    }, 500);
  }
  function submitScenario(id) {
    const automaticRecovery = id === "compressor" && fault === "none";
    void perform(async () => {
      const commandId = await executor.current.queue(id, { mode, validityMs });
      setActiveId(commandId);
      await executor.current.run(commandId, { fault, config: hostedConfig });
      return commandId;
    }, { settle: !automaticRecovery }).then(completed => {
      if (!automaticRecovery) return;
      if (completed?.result?.executionStatus !== "completed") {
        schedule(() => setPhase("monitoring"), 700);
        return;
      }
      setEngineerVisit("called");
      schedule(() => {
        setPhase("recovering");
        setEngineerVisit("arrived");
        setScenarioId("authorised-recovery");
        schedule(() => {
          setEngineerVisit("repairing");
          schedule(() => {
            void perform(async () => {
              const recoveryId = await executor.current.queue("authorised-recovery", { mode, validityMs });
              setActiveId(recoveryId);
              await executor.current.run(recoveryId, { config: hostedConfig });
              return recoveryId;
            }).then(recovery => {
              setEngineerVisit(recovery?.result?.executionStatus === "completed" ? "departed" : "blocked");
            });
          }, 900);
        }, 1200);
      }, 1200);
    });
  }
  function resume() {
    void perform(async () => {
      await executor.current.run(activeId, { config: hostedConfig });
      return activeId;
    });
  }
  function retrieve() {
    void perform(async () => {
      await executor.current.receipt(activeId, { config: hostedConfig });
      return activeId;
    });
  }
  async function changeLegitimacy() {
    await executor.current.setLegitimacy(snapshot.legitimacy.status === "legitimate" ? "suspended" : "legitimate");
    sync();
  }
  function changeView(next, section = "") {
    if (!viewIds.has(next) || next === view) return;
    setView(next);
    window.localStorage.setItem(VIEW_KEY, next);
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    url.hash = section;
    window.history.replaceState({}, "", url);
    window.scrollTo(0, 0);
  }
  function updateHostedConfig(patch) { setHostedConfig(current => ({ ...current, ...patch })); }
  function saveHostedSession() { saveHostedConfig(hostedConfig); }
  function clearHostedSession() { clearHostedConfig(); setHostedConfig(initialHostedConfig()); }
  async function reset() {
    if (phase === "verifying" || phase === "restocking") return;
    if (!window.confirm("Clear local demo commands, receipts and evidence? This does NOT reset hosted budgets or revoke hosted authority.")) return;
    clearScheduledWork();
    await executor.current.reset();
    setSnapshot(executor.current.snapshot());
    setActiveId(""); setScenarioId("normal"); setRunning(false); setPhase("paused"); setClientError(""); setEngineerVisit(null);
  }
  function startSystem() { setRunning(true); setPhase("monitoring"); }
  const controls = {
    mode, setMode, fault, setFault, validityMs, setValidityMs, snapshot, activeId,
    onSelect: id => sync(id), onResume: resume, onReceipt: retrieve,
    onLegitimacy: () => { void changeLegitimacy().catch(error => setClientError(error.message)); },
    clientError,
  };

  return (
    <main className="app-shell">
      <Toolbar view={view} running={running} onStart={startSystem} onViewChange={changeView} onReset={() => { void reset().catch(error => setClientError(error.message)); }} />
      {view === "run" && (
        <RunWorkspace
          scenario={scenario}
          scenarioId={scenarioId}
          result={result}
          assurance={assurance}
          running={running}
          temperature={temperature}
          compressorFault={compressorFault}
          phase={phase}
          engineerVisit={engineerVisit}
          hosted={{
            config: hostedConfig,
            state: hostedState,
            roles: hostedRoleSummaries(hostedConfig),
          }}
          controls={controls}
          onSelectScenario={selectScenario}
          onEngineerNotice={hasEngineerNotice ? () => changeView("evidence", "engineer-inbox") : undefined}
        />
      )}
      {view === "authority" && <AuthorityView />}
      {view === "evidence" && <EvidenceView assurance={assurance} engineerNotices={engineerNotices} commands={snapshot.commands} onRun={() => changeView("run")} />}
      {view === "setup" && (
        <SetupView
          hostedConfig={hostedConfig}
          hostedState={hostedState}
          hostedRoles={hostedRoleSummaries(hostedConfig)}
          onHostedChange={updateHostedConfig}
          onHostedSave={saveHostedSession}
          onHostedClear={clearHostedSession}
        />
      )}
      <footer>
        <span>AgentEnvelope Cold Chain</span>
        <a href="https://agentenvelope.io" target="_blank" rel="noreferrer">agentenvelope.io</a>
        <span className="footer-separator">•</span>
        <span>SDK authority checks + client execution policy · simulated equipment</span>
      </footer>
    </main>
  );
}

function executionLabel(result) {
  if (result.outcome) return "Completed in simulator";
  return ({
    queued: "Not read — queued",
    received: "Read — not started",
    unknown: "Outcome unknown — halted",
    "receipt-missing": "Receipt missing — retrieve, do not repeat",
    completed: "Already completed — execution refused",
    "not-started": "Not attempted",
  })[result.executionStatus] ?? "Not attempted";
}

function ExecutionControls({ controls: c, busy, running }) {
  const active = c.snapshot.commands[c.activeId];
  const suspended = c.snapshot.legitimacy.status === "suspended";
  return (
    <SidebarPanel icon={ServerCog} title="Execution and recovery lab" className="execution-controls"
      status={suspended ? "Policy suspended" : c.mode === "hosted" ? "Hosted" : "Offline"}>
      <h3>New commands</h3>
      <p>These settings apply to the next incident.</p>
      <label>Execution mode<select aria-label="Execution mode" value={c.mode} disabled={busy} onChange={e => c.setMode(e.target.value)}>
        <option value="offline">Offline · local client policy</option>
        <option value="hosted">Hosted approval required</option>
      </select></label>
      <label>Break point<select aria-label="Break point" value={c.fault} disabled={busy} onChange={e => c.setFault(e.target.value)}>
        <option value="none">No interruption</option>
        <option value="before-read">Before read — keep queued</option>
        <option value="after-read">After read — not started</option>
        <option value="before-effect">After reservation — before effect</option>
        <option value="after-effect">After effect — before receipt saved</option>
        <option value="receipt-lost">After receipt saved — reply lost</option>
      </select></label>
      <label>Command validity<select aria-label="Command validity" value={c.validityMs} disabled={busy} onChange={e => c.setValidityMs(Number(e.target.value))}>
        <option value={300000}>5 minutes</option><option value={5000}>5 seconds — expiry test</option>
      </select></label>
      <h3>Local policy</h3>
      <p><strong>{c.snapshot.legitimacy.status}</strong> · version {c.snapshot.legitimacy.version}</p>
      <button type="button" disabled={busy} onClick={c.onLegitimacy}>{suspended ? "Restore local legitimacy" : "Suspend local legitimacy"}</button>
      <h3>Recover a command</h3>
      <label>Stored commands<select aria-label="Stored commands" disabled={busy || !c.snapshot.order.length} value={c.activeId} onChange={e => c.onSelect(e.target.value)}>
        {!c.snapshot.order.length && <option value="">No commands</option>}
        {c.snapshot.order.map(id => <option key={id} value={id}>{c.snapshot.commands[id].packet.scenario.shortLabel} · {id.slice(0, 8)} · {c.snapshot.commands[id].stage}</option>)}
      </select></label>
      {active && <dl className="facts">
        <Fact label="Command ID" value={c.activeId} mono />
        <Fact label="Recorded state" value={active.stage} />
        <Fact label="Simulated effects" value={String(active.effectCount)} />
        <Fact label="Command mode" value={active.mode} />
        <Fact label="Expires" value={active.packet.record?.expiry ?? "No trusted authority"} />
      </dl>}
      <div className="execution-buttons">
        <button type="button" disabled={busy || !running || !active} onClick={c.onResume}>Run selected command</button>
        <button type="button" disabled={busy || !active} onClick={c.onReceipt}>Retrieve receipt / retry report</button>
        <button type="button" disabled={busy} onClick={() => window.location.reload()}>Reload executor</button>
      </div>
      <small>Run selected uses the original command. Retrieve receipt reads its saved outcome without running it again.</small>
    </SidebarPanel>
  );
}

function Toolbar({ view, running, onStart, onViewChange, onReset }) {
  const items = [
    ["run", Snowflake, "Cold chain run"],
    ["authority", KeyRound, "Authority map"],
    ["evidence", DatabaseZap, "Incident evidence"],
    ["setup", BookOpen, "Setup guide"],
  ];
  return (
    <header className="toolbar">
      <div className="brand">
        <div className="brand-mark"><Snowflake size={25} /></div>
        <div>
          <h1>AgentEnvelope Cold Chain</h1>
          <p>Stop the command. Preserve the evidence.</p>
        </div>
      </div>
      <nav className="view-switch" aria-label="Cold chain views">
        {items.map(([id, Icon, label]) => (
          <button key={id} className={view === id ? "selected" : ""} type="button" onClick={() => onViewChange(id)}>
            <Icon size={16} aria-hidden="true" />{label}
          </button>
        ))}
      </nav>
      <div className="run-controls">
        {!running && view === "run" && <button className="start-button" type="button" onClick={onStart}><Play size={16} aria-hidden="true" /> Start system</button>}
        <span className={`live-state ${running ? "running" : "paused"}`}><i />{running ? "Live" : "Stopped"}</span>
        <button className="reset-button" type="button" onClick={onReset}><RotateCcw size={16} /> Reset</button>
      </div>
    </header>
  );
}

function RunWorkspace({ scenario, scenarioId, result, assurance, running, temperature, compressorFault, phase, engineerVisit, hosted, controls, onSelectScenario, onEngineerNotice }) {
  const busy = running && phase !== "monitoring";
  return (
    <section className="workspace">
      <aside className="side-panel left-panel">
        <ExecutionControls controls={controls} busy={phase === "verifying" || phase === "restocking"} running={running} />
        {controls.clientError && <p className="panel sidebar-alert" role="alert">{controls.clientError}</p>}
        <section className="panel scenario-panel">
          <PanelHeading icon={AlertTriangle} eyebrow="Incident feed" title="Try an operational event" />
          <div className="scenario-list">
            {incidentScenarios.map(item => (
              <button
                key={item.id}
                className={scenarioId === item.id ? "active" : ""}
                type="button"
                disabled={!running || busy}
                onClick={() => onSelectScenario(item.id)}
              >
                <span><strong>{item.shortLabel}</strong><small>{item.title}</small></span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
        <SidebarPanel icon={LockKeyhole} title="Command details">
          <dl className="facts">
            <Fact label="Issuer" value={scenario.source} />
            <Fact label="Operation" value={scenario.command.operation} mono />
            <Fact label="Target" value="Store 184 / Chilled 03" />
            {scenario.command.value !== null && <Fact label="Requested value" value={scenario.command.displayValue ?? `${scenario.command.value}°C`} />}
          </dl>
          <p>{scenario.summary}</p>
          <p>The client checks scope, local legitimacy and remaining uses. Hosted mode also requires online approval before execution.</p>
        </SidebarPanel>
      </aside>

      <div className="center-panel">
        <AuthorityFlow result={result} phase={phase} running={running} />
        <ColdRoom result={result} temperature={temperature} compressorFault={compressorFault} phase={phase} running={running} onEngineerNotice={onEngineerNotice} />
        <EngineerActivity visitStatus={engineerVisit} result={result} phase={phase} running={running} temperature={temperature} compressorFault={compressorFault} />
        <DecisionTimeline assurance={assurance} commands={controls.snapshot.commands} />
      </div>

      <aside className="side-panel right-panel">
        <DecisionPanel result={result} phase={phase} />
        <ChecksPanel result={result} phase={phase} />
        <EvidenceCard result={result} />
        <HostedRecordsPanel hosted={hosted} />
      </aside>
    </section>
  );
}

function SidebarPanel({ icon: Icon, title, status, className = "", children }) {
  return (
    <details className={`panel sidebar-disclosure ${className}`}>
      <summary className="sidebar-summary">
        <Icon size={17} aria-hidden="true" />
        <h2>{title}</h2>
        {status && <span className="sidebar-summary-status">{status}</span>}
        <ChevronDown className="sidebar-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="sidebar-body">{children}</div>
    </details>
  );
}

function EngineerActivity({ visitStatus, result, phase, running, temperature, compressorFault }) {
  if (visitStatus) {
    const [title, description, step] = {
      called: ["Engineer called", "The site engineer has been dispatched. The repair requires its own authority.", 0],
      arrived: ["Engineer arrived on site", "The engineer is inspecting the failed refrigeration control.", 1],
      repairing: ["Engineer restoring refrigeration", "The separately signed 4°C recovery command is being checked and applied.", 2],
      departed: ["Engineer fixed refrigeration and left site", "The safe setpoint is restored, the completion receipt is stored, and the engineer has signed off.", 4],
      blocked: ["Engineer could not complete the repair", "The recovery did not return a confirmed completion. Check the current decision for details.", 2],
    }[visitStatus];
    return <EngineerProgress label="Site engineer visit" title={title} description={description}
      steps={["Called", "Arrived", "Fixed", "Left site"]} step={step} blocked={visitStatus === "blocked"} />;
  }

  if (!result || phase === "verifying" || phase === "recovering") return null;
  const completed = result.executionStatus === "completed" && ["allowed", "recorded"].includes(result.decision);
  const id = result.scenario.id;

  if (id === "normal" && completed) {
    if (compressorFault) return <EngineerProgress label="Engineer alert" title="Engineer alerted · compressor fault still active"
      steps={["Alert sent", "Cooling pending", "4°C reached"]} step={1} />;
    const atSetpoint = temperature <= 4;
    const title = atSetpoint ? "Engineer alerted · temperature back at 4°C"
      : running ? "Engineer alerted · refrigeration cooling normally" : "Engineer alerted · cooling simulation paused";
    return <EngineerProgress label="Engineer alert" title={title}
      description={`The air stayed at or above ${RESTOCKING_ALERT_C}°C during restocking. Staff closed the door, and the working compressor handles cooling.`}
      steps={["Alert sent", "Cooling", "4°C reached"]} step={atSetpoint ? 3 : 1} />;
  }

  if (id === "compressor" && completed) {
    return <EngineerProgress label="Maintenance dispatch" title="Engineer dispatched"
      steps={["Dispatch sent", "Recovery pending"]} step={1} />;
  }

  if (id === "authorised-recovery" && completed) {
    return <EngineerProgress label="Engineer recovery" title="Engineer applied the 4°C setpoint"
      steps={["Recovery authorised", "4°C setpoint applied"]} step={2} />;
  }

  if (id === "authorised-recovery" && result.decision === "denied") {
    return <EngineerProgress label="Engineer command" title="Engineer command blocked"
      steps={["Request checked", "Execution blocked"]} step={1} blocked />;
  }

  if (id === "authorised-recovery" && result.decision === "paused") {
    return <EngineerProgress label="Engineer recovery"
      title={result.executionStatus === "unknown" ? "Engineer recovery outcome uncertain" : "Engineer recovery paused"}
      steps={["Recovery requested", "Outcome pending"]} step={1} />;
  }

  return null;
}

function EngineerProgress({ label, title, description, steps, step, blocked = false }) {
  const status = blocked ? "blocked" : step === steps.length ? "complete" : "active";
  return (
    <section className={`engineer-visit ${status}`} aria-live="polite">
      <div className="engineer-visit-heading">
        <UserRoundCheck size={24} aria-hidden="true" />
        <div><span>{label}</span><h2>{title}</h2>{description && <p>{description}</p>}</div>
      </div>
      <ol style={{ "--engineer-steps": steps.length }}>
        {steps.map((label, index) => (
          <li key={label} className={index < step ? "complete" : index === step ? "current" : "pending"}
            aria-current={index === step ? "step" : undefined}>
            {index < step ? <Check size={15} aria-hidden="true" /> : <span aria-hidden="true">{index + 1}</span>}
            <strong>{label}</strong>
          </li>
        ))}
      </ol>
    </section>
  );
}

function AuthorityFlow({ result, phase, running }) {
  const allowed = result?.decision === "allowed";
  const denied = result?.decision === "denied";
  const verifying = phase === "verifying" || phase === "recovering";
  const checked = result && !result.checksDeferred;
  const steps = [
    [Fingerprint, "SDK verification", verifying ? "checking" : checked ? (result.verification.valid ? "verified" : "failed") : "waiting"],
    [KeyRound, "Authority", verifying ? "checking" : checked ? (result.record ? "found" : "missing") : "waiting"],
    [ShieldCheck, "Client scope", verifying ? "checking" : checked ? (result.scope.valid ? "matched" : "denied") : "waiting"],
    [ClipboardCheck, "Evidence", verifying ? "preparing" : result ? "recorded" : "waiting"],
  ];
  const headline = !running ? "System paused" : verifying ? "Verifying command" : result ? ({ allowed: "Allowed", denied: "Denied", paused: "Paused", recorded: "Historical receipt" })[result.decision] : "Gateway ready";
  return (
    <section className={`authority-flow ${!verifying && allowed ? "allowed" : ""} ${!verifying && denied ? "denied" : ""} ${verifying ? "verifying" : ""}`} aria-label="Command authority flow">
      <div className="flow-intro"><span>Command admission</span><strong>{headline}</strong></div>
      <div className="flow-steps">
        {steps.map(([Icon, label, status], index) => (
          <div className={`flow-step ${status}`} key={label}>
            <div><Icon size={18} /></div><span>{label}</span><small>{status}</small>
            {index < steps.length - 1 && <i />}
          </div>
        ))}
      </div>
    </section>
  );
}

function ColdRoom({ result, temperature, compressorFault, phase, running, onEngineerNotice }) {
  const doorOpen = phase === "restocking";
  const denied = result?.decision === "denied";
  const allowed = result?.decision === "allowed";
  const verifying = phase === "verifying";
  const recovering = phase === "recovering";
  const commandStatus = verifying ? "authority.verification_in_progress"
    : recovering ? "recovery.authority_requested"
    : result?.evidence.reasonCode ?? "Gateway ready";
  const severity = temperature > 8 ? "danger" : temperature > 5 ? "warning" : "safe";
  const [equipmentLabel, equipmentState, EquipmentIcon] = !running ? ["System paused", "idle", Activity]
    : compressorFault ? ["Cooling stopped · compressor fault", "fault", AlertTriangle]
    : doorOpen ? ["Door open · restocking", "warning", DoorOpen]
    : [temperature > 4 ? "Cooling toward 4°C" : "Refrigeration running normally", "operational", Snowflake];
  const gatewayState = !running ? "idle" : verifying || recovering ? "amber" : "green";
  const cabinetTemperatures = [temperature + 0.1, temperature - 0.2, temperature];
  return (
    <section id="refrigeration" className={`cold-room ${severity} ${running ? "running" : "paused"}${compressorFault ? " compressor-fault" : ""}`} aria-label="Cold-chain refrigeration system">
      <div className="room-header">
        <span>Store 184 · Chilled zone 03</span>
        <div className={`system-state ${equipmentState}`} role="status">
          <EquipmentIcon size={17} aria-hidden="true" />{equipmentLabel}
        </div>
      </div>
      <div className="plant-grid">
        <div className="temperature-stack">
          <Thermometer size={31} />
          <strong>{formatTemperature(temperature)}°C</strong>
          <span>Zone air · setpoint 4°C</span>
          <div className="temperature-track"><i style={{ height: `${Math.min(100, Math.max(8, (temperature + 25) * 1.35))}%` }} /></div>
        </div>
        <div className="cabinet-bank">
          {["Shelf A", "Shelf B", "Shelf C"].map((label, index) => (
            <div className={doorOpen && index === 2 ? "cabinet door-open" : "cabinet"} key={label}>
              <div className="cabinet-glass"><Snowflake size={22} /><span>{formatTemperature(cabinetTemperatures[index])}°</span></div>
              <strong>{label}</strong><small>{index === 2 ? "Control sensor" : "Zone sensor"}</small>
            </div>
          ))}
        </div>
        <div className="controller-rack">
          <div className="rack-title"><ServerCog size={20} /><span>AgentEnvelope gateway</span></div>
          <div className={`gateway-light ${gatewayState}`} aria-hidden="true" />
          <dl>
            <Fact label="Command status" value={verifying || recovering ? "Checking authority" : result?.outcome ? "Stored completion" : result?.executionStatus === "unknown" ? "Outcome uncertain" : denied ? "Request blocked" : "Awaiting command"} />
            <Fact label="Compressor" value={compressorFault ? "Fault · cooling stopped" : "Operational"} />
            <Fact label="Defrost" value="Scheduled only" />
          </dl>
        </div>
      </div>
      {doorOpen ? <div className="command-strip warm-air" role="status">
        <DoorOpen size={19} aria-hidden="true" />
        <div><strong>Warm shop air entering the chilled zone</strong>
          <span>Warning at {RESTOCKING_ALERT_C}°C after two consecutive air readings.</span></div>
      </div> : <div className={`command-strip ${denied ? "denied" : allowed ? "allowed" : ""}`}>
        {denied ? <CircleOff size={19} /> : allowed ? <Check size={19} /> : <RadioTower size={19} />}
        <div>
          <strong>{commandStatus}</strong>
          <span>{verifying ? "SDK verification plus client checks of exact resources and safety-relevant values." : result ? result.evidence.reason : "Choose an event to submit a command to the simulator."}</span>
          {!verifying && denied && result.scenario.kind === "attack" && <span>Refrigeration controls unchanged.</span>}
        </div>
      </div>}
      {!verifying && !recovering && onEngineerNotice && (
        <div className="command-strip engineer-log-notice">
          <UserRoundCheck size={20} aria-hidden="true" />
          <div role="status">
            <strong>Site engineer notified</strong>
            <span>{result.scenario.id === "attack" ? "Assurance logged the failed 50°C attack." : "Assurance logged the rejected request."}</span>
          </div>
          <button className="engineer-notice-link" type="button" onClick={onEngineerNotice}>View engineer log notice</button>
        </div>
      )}
    </section>
  );
}

const timelineStatus = {
  "attempt.admitted": "allowed",
  "attempt.rejected": "denied",
  "attempt.paused": "paused",
  "delivery.interrupted": "paused",
  "receipt.delivery_failed": "paused",
  "receipt.unavailable": "paused",
  "receipt.recovered": "recorded",
};

function DecisionTimeline({ assurance, commands }) {
  const decisions = assurance.records.filter(({ event }) => Object.hasOwn(timelineStatus, event.kind));
  return (
    <section className="timeline-panel">
      <div className="timeline-heading"><div><span>Assurance journal</span><h2>Decision timeline</h2></div><strong>{decisions.length} entries</strong></div>
      {assurance.error && <p role="status">Assurance evidence gap: {assurance.error}</p>}
      {decisions.length === 0 ? (
        <div className="empty-timeline"><Link2 size={19} /><span>Reported decisions will appear here as verified Assurance events.</span></div>
      ) : (
        <ol>
          {decisions.slice(-5).reverse().map(({ event }) => (
            <li key={event.eventId} className={timelineStatus[event.kind]}>
              <span className="timeline-dot" />
              <div><strong>{commands[event.correlationId]?.packet.scenario.title ?? event.kind}</strong><small>{shortHash(event.correlationId)} · {event.reasonCode}</small></div>
              <span>{timelineStatus[event.kind]}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function DecisionPanel({ result, phase }) {
  if (phase === "verifying" || phase === "recovering") return (
    <section className="panel decision-panel verifying">
      <PanelHeading icon={Gauge} eyebrow="Decision" title={phase === "recovering" ? "Authorising recovery" : "Verification in progress"} />
      <p>The SDK checks the signed record and time window. The client checks refrigeration scope, current local policy and remaining uses; hosted mode also requires online approval.</p>
    </section>
  );
  if (!result) return (
    <section className="panel decision-panel idle">
      <PanelHeading icon={Gauge} eyebrow="Decision" title="Awaiting command" />
      <p>{phase === "restocking" ? "The monitor is sampling the zone air." : "Choose an incident to see the decision and whether the command ran."}</p>
    </section>
  );
  const allowed = result.decision === "allowed";
  return (
    <section className={`panel decision-panel ${result.decision}`}>
      <PanelHeading icon={allowed || result.decision === "recorded" ? CheckCircle2 : result.decision === "paused" ? CircleOff : XCircle} eyebrow={result.decision === "recorded" ? "Historical evidence" : "Admission decision"} title={result.decision === "recorded" ? "Receipt recovered" : result.decision === "paused" ? "Paused — no automatic retry" : allowed ? "Allowed" : "Denied"} />
      <div className="decision-id"><span>Decision ID</span><strong>{result.evidence.decisionId}</strong></div>
      <p>{result.evidence.reason}</p>
      {result.scenario.admissionNote && <div className="admission-limit"><TriangleAlert size={17} /><span>{result.scenario.admissionNote}</span></div>}
      <div className="execution-state">
        <span>Execution</span>
        <strong>{executionLabel(result)}</strong>
      </div>
    </section>
  );
}

function ChecksPanel({ result, phase }) {
  const checks = phase === "verifying" || phase === "recovering" ? null : result?.evidence.checks;
  const rows = [
    ["SDK signature, envelope and time", checks?.identity],
    ["Public authority record", checks?.authority],
    ["Exact operation, rules and resources", checks?.operationScope],
    ["Client operational legitimacy", checks?.legitimacy],
    ["Client remaining-use check", checks?.uses],
  ];
  const checked = rows.some(([, state]) => typeof state === "boolean");
  const status = checked ? `${rows.filter(([, state]) => state === true).length}/${rows.length} passed` : checks ? "Not run" : "Waiting";
  return (
    <SidebarPanel icon={ShieldCheck} title="Authority checks" status={status} className="checks-panel">
      {result?.decision === "recorded" && <p>Receipt retrieval does not check or renew execution authority. Prior decisions remain in the evidence timeline.</p>}
      <div className="check-list">
        {rows.map(([label, state]) => (
          <div key={label} className={state === undefined ? "waiting" : state ? "pass" : "fail"}>
            {state === undefined ? <span className="waiting-dot" /> : state ? <Check size={16} /> : <X size={16} />}
            <span>{label}</span><strong>{state === undefined ? "waiting" : state ? "pass" : "fail"}</strong>
          </div>
        ))}
      </div>
    </SidebarPanel>
  );
}

function EvidenceCard({ result }) {
  const status = result?.outcome ? "Receipt saved" : result ? "Decision saved" : "Waiting";
  return (
    <SidebarPanel icon={FileCheck2} title="Decision evidence" status={status}>
      {!result ? <p>No decision evidence yet.</p> : (
        <dl className="evidence-facts">
          <Fact label="Command hash" value={shortHash(result.evidence.commandHash)} mono />
          <Fact label="Record" value={result.record?.recordId ?? "No matching record"} mono />
          <Fact label="Evidence hash" value={shortHash(result.evidence.evidenceHash)} mono />
          <Fact label="Demo decision signer" value={shortHash(result.evidence.evidenceSigner)} mono />
          <Fact label="Outcome" value={result.outcome ? shortHash(result.outcome.outcomeHash) : executionLabel(result)} mono={Boolean(result.outcome)} />
        </dl>
      )}
    </SidebarPanel>
  );
}

function HostedRecordsPanel({ hosted }) {
  const state = hosted?.state ?? { label: "configuration required", message: "Hosted publishing is not configured." };
  const latest = state.records?.[0];
  const className = state.label.replaceAll(" ", "-");
  return (
    <SidebarPanel icon={Link2} title="Portal records" className={`hosted-records-panel ${className}`}
      status={<span className={`hosted-state-pill ${className}`}>{state.publishing ? "publishing" : state.label}</span>}>
      <p>{state.message}</p>
      {latest && (
        <dl className="evidence-facts hosted-latest">
          <Fact label="Authority" value={latest.roleLabel} />
          <Fact label="Record" value={shortHash(latest.record.recordId)} mono />
          <Fact label="Verification" value={latest.report.valid ? "allowed" : "denied"} />
          <Fact label="Completion" value={latest.outcomeReceipt.witness ? "witness receipt returned" : latest.outcomeReceipt.accepted ? "report accepted; no witness proof returned" : "not recorded"} />
        </dl>
      )}
      {(state.recordUrl || state.ledgerUrl) && (
        <div className="hosted-record-links">
          {state.recordUrl && <a href={state.recordUrl} target="_blank" rel="noreferrer">Open record</a>}
          {state.ledgerUrl && <a href={state.ledgerUrl} target="_blank" rel="noreferrer">Open ledger</a>}
        </div>
      )}
      <small>Configure portal delegates and credentials in Setup guide. Locally denied attempts appear in Incident evidence.</small>
    </SidebarPanel>
  );
}

function PageWorkspace({ title, icon, sections }) {
  const [sectionId, setSectionId] = useState(() => window.location.hash.slice(1));
  const section = sections.find(({ id }) => id === sectionId) ?? sections[0];
  const content = useRef(null);
  useEffect(() => {
    const syncSection = () => setSectionId(window.location.hash.slice(1));
    window.addEventListener("hashchange", syncSection);
    return () => window.removeEventListener("hashchange", syncSection);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
    if (sectionId === section.id) content.current?.focus({ preventScroll: true });
  }, [section.id, sectionId]);

  return (
    <div className="workspace page-workspace">
      <aside className="side-panel left-panel page-sidebar">
        <nav className="panel" aria-label={`${title} sections`}>
          <PanelHeading icon={icon} title={title} />
          <div className="scenario-list">
            {sections.map(({ id, label }) => (
              <a key={id} href={`#${id}`} aria-current={id === section.id ? "location" : undefined}>
                <strong>{label}</strong><ArrowRight size={15} aria-hidden="true" />
              </a>
            ))}
          </div>
        </nav>
      </aside>
      <section ref={content} className="page-view" id={section.id} aria-label={title} tabIndex={-1}>{section.content}</section>
    </div>
  );
}

function AuthorityView() {
  return (
    <PageWorkspace title="Authority map" icon={KeyRound} sections={[
      { id: "refrigeration-domain", label: "Refrigeration domain", content: <RefrigerationDomain /> },
      { id: "scoped-authorities", label: "Scoped authorities", content: <ScopedAuthorities /> },
      { id: "authority-path", label: "Authority path", content: <AuthorityPath /> },
    ]} />
  );
}

function RefrigerationDomain() {
  return (
    <section className="panel">
      <PanelHeading icon={KeyRound} eyebrow="Domain" title="Store 184 refrigeration" />
      <dl className="facts">
        <Fact label="Namespace" value={domain.domainInfo.namespace} mono />
        <Fact label="Domain ID" value={domain.domainInfo.domainId} mono />
        <Fact label="Domain hash" value={shortHash(domain.domainHash)} mono />
      </dl>
    </section>
  );
}

function ScopedAuthorities() {
  return (
    <section className="panel scope-panel">
      <PanelHeading icon={LockKeyhole} title="Scoped authorities" />
      <p>These are template agents. The demo generates a fresh, bounded capability for each command that uses a template.</p>
      <div className="evidence-table-wrap">
        <table className="evidence-table scope-table" aria-label="Scoped authority templates">
          <thead><tr><th>Role</th><th>Operation</th><th>Resources</th><th>Preview agent</th></tr></thead>
          <tbody>
            {Object.values(authorities).map(({ definition, record }) => (
              <tr key={record.recordId}>
                <th scope="row">{definition.label}</th>
                <td><code>{definition.operation}</code></td>
                <td>{definition.resources.join(" · ")}</td>
                <td className="mono" title={record.agentAddress}>{shortHash(record.agentAddress)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AuthorityPath() {
  const nodes = [
    [KeyRound, "Local Vault", "Holds the identity root."],
    [Fingerprint, "Refrigeration domain", "Derived for Store 184.", "#refrigeration-domain"],
    [LockKeyhole, "Scoped authority", "Binds one operation and its resources to the signing key.", "#scoped-authorities"],
    [ShieldCheck, "AgentEnvelope gateway", "Checks the signature, scope, legitimacy and remaining uses."],
    [Snowflake, "Refrigeration controller", "Runs admitted commands."],
  ];
  return (
    <section className="panel">
      <PanelHeading icon={Activity} title="Authority path" />
      <ol className="authority-diagram" aria-label="Authority and command flow">
        {nodes.map(([Icon, name, detail, href], index) => (
          <li key={name}>
            <Icon size={20} aria-hidden="true" />
            {href ? <a href={href}>{name}</a> : <strong>{name}</strong>}
            <span>{detail}</span>
            {index < nodes.length - 1 && <ArrowRight className="diagram-arrow" size={16} aria-hidden="true" />}
          </li>
        ))}
      </ol>
      <dl className="section-details">
        <div><dt>Denied at the gateway</dt><dd>Assurance logs the rejection. Refrigeration controls stay as they were.</dd></div>
        <div><dt>Completed at the controller</dt><dd>Execution produces a separate completion receipt.</dd></div>
      </dl>
    </section>
  );
}

function EvidenceView({ assurance, engineerNotices, commands, onRun }) {
  return (
    <PageWorkspace title="Incident evidence" icon={DatabaseZap} sections={[
      { id: "assurance-records", label: "Assurance records", content: <AssuranceRecords assurance={assurance} commands={commands} onRun={onRun} /> },
      ...(engineerNotices.length ? [{
        id: "engineer-inbox", label: "Site engineer inbox", content: <EngineerInbox notices={engineerNotices} commands={commands} />,
      }] : []),
      { id: "evidence-boundaries", label: "Evidence boundaries", content: <EvidenceBoundaries /> },
    ]} />
  );
}

function EngineerInbox({ notices, commands }) {
  return (
    <section className="panel engineer-inbox" aria-label="Site engineer inbox">
      <PanelHeading icon={UserRoundCheck} eyebrow="Read-only Assurance notices" title="Site engineer inbox" />
      <ul aria-label="Engineer log notices">
        {notices.slice().reverse().map(({ event }) => <li key={event.eventId}>
          <strong>{commands[event.correlationId]?.packet.scenario.shortLabel ?? "Rejected command"}</strong>
          <code>{event.reasonCode}</code>
          <span className="mono" title={event.correlationId}>{shortHash(event.correlationId)}</span>
        </li>)}
      </ul>
    </section>
  );
}

function AssuranceRecords({ assurance, commands, onRun }) {
  return (
    <section className="panel evidence-card">
      <PanelHeading icon={FileCheck2} eyebrow="Local event journal" title="Assurance records" />
      {assurance.error && <p role="status">Assurance evidence gap: {assurance.error}</p>}
      {assurance.checkpoint ? (
        <>
          <dl className="evidence-facts">
            <Fact label="Verified events" value={assurance.records.length} />
            <Fact label="Reporter" value={shortHash(assurance.reporterAddress)} mono />
            <Fact label="Checkpoint" value={shortHash(assurance.checkpoint.tip)} mono />
          </dl>
          <div className="evidence-table-wrap">
            <table className="evidence-table" aria-label="Assurance events">
              <thead><tr><th>#</th><th>Event</th><th>Scenario</th><th>Reason</th><th>Command</th></tr></thead>
              <tbody>{assurance.records.map(({ event }, index) => <tr key={event.eventId}>
                <td>{index + 1}</td><td><code>{event.kind}</code></td>
                <td>{commands[event.correlationId]?.packet.scenario.title ?? "—"}</td>
                <td>{event.reasonCode ?? "—"}</td>
                <td className="mono" title={event.correlationId ?? undefined}>{shortHash(event.correlationId)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      ) : <div className="empty-timeline"><p>Run an operational event to populate the local journal.</p><button type="button" onClick={onRun}>Open cold-chain run</button></div>}
    </section>
  );
}

function EvidenceBoundaries() {
  return (
    <section className="panel">
      <PanelHeading icon={TriangleAlert} title="Evidence boundaries" />
      <dl className="section-details">
        <div><dt>Command boundary</dt><dd>A signed rejection records what this gateway reported about a submitted attempt. Coverage begins at the instrumented boundary.</dd></div>
        <div><dt>Observation boundary</dt><dd>The local journal records events that reach it. Detecting a missing reading requires a separate expectation and deadline.</dd></div>
        <div><dt>Hosted witness path</dt><dd>Hosted mode requires minting, registration and verification before simulation. Completion reports are sent separately, and reporting failures retry the report. Witnessing and MIR depend on backend configuration.</dd></div>
      </dl>
    </section>
  );
}

function SetupView(props) {
  return (
    <PageWorkspace title="Setup guide" icon={BookOpen} sections={[
      { id: "command-boundary", label: "Command boundary", content: <CommandBoundary /> },
      { id: "setup-steps", label: "Setup steps", content: <SetupSteps /> },
      { id: "hosted-setup", label: "Hosted configuration", content: <HostedSetup {...props} /> },
    ]} />
  );
}

function CommandBoundary() {
  const ingressPaths = [
    ["Internet", "Remote management"],
    ["Contractor", "Protected service access"],
    ["Provider", "Multi-store platform"],
  ];
  return (
    <section className="threat-model">
      <div className="threat-copy">
        <span>Ingress-independent authority</span>
        <h2>Different routes. One command boundary.</h2>
        <p>The incident's initial access route has not been established publicly. Whatever upstream path carries a request, it must meet the same identity and authority check before actuation.</p>
      </div>
      <div className="ingress-map" aria-label="Possible command paths converging on the AgentEnvelope gateway">
        <div className="ingress-paths">
          {ingressPaths.map(([name, detail]) => <div key={name}><strong>{name}</strong><small>{detail}</small></div>)}
        </div>
        <ArrowRight size={24} />
        <div className="gateway-boundary"><LockKeyhole size={22} /><strong>AgentEnvelope gateway</strong><small>Verify · allow or deny</small></div>
        <ArrowRight size={24} />
        <div className="controller-node"><ServerCog size={22} /><strong>Controller</strong><small>Operational actuation</small></div>
      </div>
      <p className="boundary-warning"><TriangleAlert size={18} /><span>Route every operational command through the gateway so it can verify authority and record its decision before actuation.</span></p>
    </section>
  );
}

function SetupSteps() {
  const stages = [
    ["Harden the controller", "Remove public management exposure, update supported firmware, replace end-of-life equipment, and require protected remote access."],
    ["Create the Domain", "Project the store refrigeration Domain from a locally held Vault root. Hosted services never receive the root or derived private seeds."],
    ["Issue narrow authority", "Give each controller only the operation and resources it needs."],
    ["Verify before actuation", "Make the trusted gateway the controller’s only operational command path and fail closed when authority is missing or mismatched."],
    ["Record decision and outcome", "Preserve signed decision evidence for every attempt and record execution separately after a permitted command completes."],
  ];
  return (
    <section className="panel">
      <PanelHeading icon={ClipboardCheck} title="Setup steps" />
      <ol className="setup-steps">
        {stages.map(([title, body]) => <li key={title}><h3>{title}</h3><p>{body}</p></li>)}
      </ol>
    </section>
  );
}

function HostedSetup({ hostedConfig, hostedState, hostedRoles, onHostedChange, onHostedSave, onHostedClear }) {
  return (
    <section className="hosted-setup">
      <div className="hosted-setup-heading">
        <div><span>Optional hosted demonstration</span><h2>Connect portal-created agents</h2><p>Offline mode is the default even with credentials configured. Select Hosted approval explicitly in the run controls to require online admission before execution. Credentials entered here are kept only for this browser session.</p></div>
        <a href="https://agentenvelope.io/agents" target="_blank" rel="noreferrer">Open portal agents</a>
      </div>
      <p className="hosted-setup-guide">First time connecting? Follow the <a href="https://github.com/BlackBoxEngineering/agent-envelope-cold-chain/blob/main/README.md#connect-the-hosted-portal" target="_blank" rel="noreferrer">portal setup guide</a> to create your Vault, cold-chain Domain and three runtime delegates, then configure their handoffs and credentials here.</p>
      <div className="hosted-config-grid">
        <label><span>API key</span><input type="password" value={hostedConfig.apiKey} onChange={(event) => onHostedChange({ apiKey: event.target.value })} placeholder="VITE_AE_API_KEY" /></label>
        <label><span>Owner user id</span><input value={hostedConfig.ownerUserId} onChange={(event) => onHostedChange({ ownerUserId: event.target.value })} placeholder="VITE_AE_OWNER_USER_ID" /></label>
      </div>
      <div className="hosted-role-list">
        {hostedRoles.map((role) => (
          <details key={role.id} className="hosted-role">
            <summary><span><strong>{role.label}</strong><small>{role.delegateId}</small></span><em>{role.validation.valid && role.botKeyReady && role.mintMaterialReady ? "ready" : "setup required"}</em></summary>
            <p>{role.scope}</p>
            {!role.validation.valid && <p className="hosted-role-warning">{role.validation.message}</p>}
            <div className="hosted-config-grid">
              <label><span>Bot key</span><input type="password" value={hostedConfig[`${role.id}BotKey`]} onChange={(event) => onHostedChange({ [`${role.id}BotKey`]: event.target.value })} placeholder={`VITE_AE_${role.id.toUpperCase()}_BOT_KEY`} /></label>
              <label><span>Mint material</span><input type="password" value={hostedConfig[`${role.id}MintMaterial`]} onChange={(event) => onHostedChange({ [`${role.id}MintMaterial`]: event.target.value })} placeholder={`VITE_AE_${role.id.toUpperCase()}_MINT_MATERIAL`} /></label>
            </div>
          </details>
        ))}
      </div>
      <div className="hosted-setup-footer">
        <p><strong>{hostedState.label}</strong><span>{hostedState.message}</span></p>
        <div><button type="button" onClick={onHostedClear}>Clear session</button><button className="primary" type="button" onClick={onHostedSave}>Save session</button></div>
      </div>
    </section>
  );
}

function PanelHeading({ icon: Icon, eyebrow, title }) {
  return <div className="panel-heading"><Icon size={18} aria-hidden="true" /><div>{eyebrow && <span>{eyebrow}</span>}<h2>{title}</h2></div></div>;
}

function Fact({ label, value, mono = false }) {
  return <div><dt>{label}</dt><dd className={mono ? "mono" : ""}>{value}</dd></div>;
}

function StatusPill({ value }) {
  return <span className={`status-pill ${value}`}>{value}</span>;
}

function shortHash(value) {
  if (!value) return "—";
  return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
}

function formatTemperature(value) {
  return Number(value).toFixed(1);
}

export default App;
