# AgentEnvelope Cold Chain

A browser simulator for refrigeration commands at Store 184, Chilled 03. The AgentEnvelope SDK verifies the signed authority, the client decides whether to execute, and the Assurance SDK records what the executor observed. The equipment display follows the fridge's operating state independently of the command decision.

## Run locally

```bash
npm ci
npm run dev
```

Open the local URL Vite prints, choose **Start system**, then select an event in the **Incident feed**. The default offline mode uses demo keys and local verification. The [hosted portal setup](#connect-the-hosted-portal) is optional.

## Explore the demo

- **Cold chain run** shows command admission, live refrigeration status, engineer activity, and the decision timeline. Expand **Execution and recovery lab** above the **Incident feed** in the left sidebar to choose offline or hosted mode, interrupt a command, or retrieve a receipt. **Command details**, **Authority checks**, **Decision evidence**, and **Portal records** show more detail on demand.
- **Authority map** has separate panels for the refrigeration domain, the five authority templates, and the authority path. The diagram follows authority from the local Vault through the gateway to the refrigeration controller.
- **Incident evidence** opens on **Assurance records**. After a verified rejection, **Site engineer inbox** is also available in the sidebar. **View engineer log notice** on the run screen opens that inbox directly. **Evidence boundaries** describes what the local journal and optional hosted path cover.
- **Setup guide** has separate panels for the command boundary, the setup steps, and optional **Hosted configuration**.

### Incident scenarios

All scenarios share one refrigeration unit, its shelf sensors, and the same site engineer. Start with **Normal alert**, **50°C attack**, and **Compressor fault** to see how the equipment behaves as the command and engineer responses change.

| Event | Command | What you see |
| --- | --- | --- |
| **Normal alert** | The monitor signs `alert_engineer` after two consecutive air readings at or above 6°C. | A door left open during restocking lets warm air in. From a stable 4°C, the demo alerts at 6.5°C. Staff close the door, and the working compressor cools the zone back to 4°C. |
| **Compressor fault** | Maintenance dispatches the site engineer. The engineer issues a separately authorised 4°C recovery command. | The compressor stops cooling. The guided visit shows **Called**, **Arrived**, **Fixed**, and **Left site**. Cooling resumes after the authorised recovery executes. |
| **50°C attack** | An unknown signer requests a 50°C setpoint. | The request is blocked. Assurance logs the failed attempt and the run screen shows a notice for the site engineer's inbox. The equipment badge continues to show the fridge's actual state. |
| **Correct, no authority** | A read-only monitor requests the correct 4°C setpoint. | Its authority only covers `read_temperature`. The request is blocked and logged. |
| **Scope breakout attempt** | A known defrost controller requests eight hours under a one-hour scope. | The signature verifies and the client denies the out-of-scope duration. The request is logged. |
| **Authorised recovery** | The site engineer submits `restore_safe_temperature` for exactly 4°C at Store 184, Chilled 03. | The simulator applies the setpoint and restores cooling. Admission and completion are recorded separately. |

All three rejected-command scenarios leave the fridge controls unchanged and produce read-only notices in the simulated engineer inbox when Assurance can verify the entries. A working compressor continues cooling, and a pre-existing compressor fault stays visible. The guided repair visit is triggered by a successful compressor-fault dispatch with **No interruption** selected.

## The problem

During the night of 11–12 October 2026, attackers remotely changed refrigeration settings across French supermarkets. Forced defrost cycles reportedly pushed some systems towards 50°C, spoiled stock and damaged equipment. On 13 October, the French government said approximately 700 supermarkets had been affected.

Reporting connected some affected stores to older Danfoss control software. CERT-FR's alert is broader: it identifies compromises involving remotely managed Danfoss AK-SM and AK-SC controllers, Copeland xweb and Dixell xweb systems, and warns against exposing management interfaces directly to the Internet. Le Monde reported that attackers extended some defrost cycles from one hour to eight hours to delay alarms.

Sources: [CERT-FR](https://www.cert.ssi.gouv.fr/alerte/CERTFR-2026-ALE-012/), [Le Monde](https://www.lemonde.fr/en/economy/article/2026/10/13/a-disastrous-day-for-french-supermarkets-after-massive-cyberattack-targets-refrigeration-systems_6758535_19.html), [BleepingComputer](https://www.bleepingcomputer.com/news/security/cyberattack-shuts-down-refrigerators-at-french-supermarkets/), [Associated Press](https://apnews.com/article/france-cyberattack-supermarkets-refrigeration-systems-78a813a8efd466b360655339f96083dc).

The refrigeration system already knows how to cool food. The security question is:

> **Who is allowed to issue an operational command?**

## Attack path and authority boundary

The initial intrusion method has not been established publicly. Internet-exposed management, a contractor connection or a shared service-provider path are plausible architectures, not confirmed explanations for this incident.

```text
Internet management ──────┐
Contractor access ────────┼──> AgentEnvelope gateway ──> Controller ──> Fridges
Service-provider platform ┘          allow / deny
```

The ingress route does not change the authority question at the gateway: does the signer hold valid, current and correctly scoped authority for this command?

That claim has a strict boundary. The AgentEnvelope gateway must be the controller's only operational command path. An exploit that can actuate the equipment beneath or around that gateway cannot be admitted, denied or evidenced by AgentEnvelope.

Supported firmware, removal of direct Internet exposure and protected remote access are therefore part of the argument, not a footnote. AgentEnvelope governs the commands that cross its verification boundary; it does not repair an end-of-life controller or secure a bypass around that boundary.

## No central authority issuer

The Vault is the sovereign identity spine. Authority is derived cryptographically:

```text
Vault -> Domain -> Agent authority -> Action Envelope -> Signed command
```

There is no central issuer of derived authority. The portal provides the operational surface, while authority remains rooted in the locally controlled Vault and the AgentEnvelope SDK.

The hosted service can verify, govern, record and witness authority. It cannot independently create sovereign authority or reconstruct the private derivation path.

## Simulated and hosted command flow

The local issuer uses public deterministic demo keys and assigns a distinct command ID to each new event. When an event uses an authority template, the issuer creates a fresh `BOTH` envelope with a time window and `maxUses: 1`. The client persists the use reservation and serialises competing attempts. The shared mint budget applies to hosted minting.

The SDK checks the signed record and time window. The client binds the requested operation, store, zone, value and unit to the signed envelope. It also checks the current versioned local legitimacy policy and remaining uses. **Suspend local legitimacy** changes that local policy. Hosted legitimacy remains managed through the portal.

For the optional hosted path, use the portal to create the cold-chain Domain and three runtime delegates:

- **Temperature monitor** — may read temperatures and alert an engineer.
- **Maintenance dispatch** — may dispatch an approved refrigeration contractor.
- **Site engineer controller** — the recovery capability permits `restore_safe_temperature` at exactly 4°C for Store 184, Chilled 03. The scheduled defrost controller uses a separate capability for the one-hour schedule.

Each runtime delegate is bounded by its signed operations, resources, action-index range, mint limits, time window and required legitimacy reference. The browser uses the signed handoff, runtime bot key and mint material. The Vault root and Domain seed stay in the Vault environment.

Select **Hosted approval required** explicitly; entering credentials alone does not enable it. For each locally eligible command, the demonstration:

1. Builds and signs one `MintRequest` against the matching portal delegate, preserving the original command's expiry and intersecting its dates with the delegate window.
2. Derives the public action record and signed command locally. Persists their exact request/nonce and record before making any network call. Private derivability is not proof of hosted admission.
3. Requires a matching approval from `/sovereign/mint`, then accepted registration from `/sovereign/agents/register-delegated`.
4. Requires a valid report from `/sovereign/verify`; rechecks local authority, expiry, scope, legitimacy and remaining uses after the asynchronous calls.
5. Persists an execution reservation before applying the simulated effect. A reserved but unresolved attempt is never automatically replayed or refunded.
6. Saves a separate signed simulator completion receipt. Only then signs and submits `agentenvelope.executionOutcome` through `/sovereign/outcomes`.
7. Displays the returned reporting status without calling `accepted: true` a witness proof. Witness/MIR behaviour remains conditional on backend configuration and returned evidence.

Mint, registration or verification rejection blocks execution. A reporting failure **after** execution leaves a completed command with a pending report. Retrying the report does not execute, mint, or refresh the command's time window.

If a mint response is lost, the identical persisted request can be retried. A duplicate-nonce response is not treated as approval; the demo stays blocked. The current API does not provide recovery of the original mint-approval receipt. Issuing a fresh nonce would consume another mint, so this harness never does that automatically.

The demo stops commands that fail local identity or exact-scope admission before requesting a hosted mint. The hosted verifier maintains its own trail for requests that reach it. The API key grants access to the service. The signed delegate and action record establish command authority.

## Restart and receipt experiments

| Break point | Stored condition | Safe next step |
| --- | --- | --- |
| Before read | Queued, no admission checks or use reservation | Reload, start, run the same selected command if still eligible |
| After read | Received, not started | Recheck current rules and run the same command |
| After reservation / before effect | Reserved, outcome uncertain after interruption | Investigate the reservation. The executor blocks new commands for this zone. |
| After effect / before receipt saved | Effect happened in the simulator, no durable completion receipt | Investigate the outcome before issuing more commands. The executor blocks new commands for this zone. |
| After receipt saved / reply lost | Completed, caller missing receipt | Retrieve the saved receipt; never execute again |

Use the five-second validity option to demonstrate expiry during downtime. **Run selected command** uses the original stored command and its validity window. **Retrieve receipt / retry report** recovers a saved receipt even after authority expires. A completed command remains consumed after reload. Hosted reporting can still fail after expiry or a legitimacy change because the backend checks current authority. The local receipt remains available.

Commands, use reservations, receipts and evidence survive reload in `localStorage`. Web Locks serialize same-origin tabs. Unsupported locks, corrupt executor storage and failed reservation writes block execution. An unresolved attempt blocks new work for this demo zone. **Reset** clears the local simulator and Assurance journal. Hosted quotas and records are managed separately.

This is deliberately a browser simulation: storage is editable/clearable, keys are demo or browser-held credentials, devices/origins do not share counters, and no physically atomic effect-plus-receipt guarantee is claimed. Production needs trusted device/service custody, durable consumption state shared by all relevant executors, and an operational reconciliation process for uncertain effects.

## Decision and execution evidence

The simulator's current decision for each command carries locally signed evidence with:

- the command hash;
- the signer address;
- the matching public authority record;
- the Action Envelope hash;
- the client scope, current local legitimacy and remaining-use checks;
- the allow, deny, pause or receipt-retrieval reason; and
- the decision time.

The executor reports observations, decisions, execution outcomes and receipt events to `agent-envelope-assurance-sdk`. The SDK signs journal records with a browser-local demo reporter and links them in order. Each event carries a command correlation ID and a digest of the submitted packet. **Decision evidence** shows the current signed decision. The **Decision timeline** and **Assurance records** use the verified journal, and the engineer inbox uses its verified rejection events. A journal storage or verification failure appears as an evidence gap while the host applies its normal admission policy.

Only completed simulations add a separately signed execution outcome. An admitted command can still stop before completion. A refused duplicate may refer to an earlier completed effect; rejection does not erase history. A pre-read interruption is recorded by the harness with admission checks explicitly left unperformed.

```text
Command attempt
  │
  ├─ Assurance records attempt.observed when the executor reads it
  ▼
SDK verification and host admission checks
  │
  ├─ Denied   → attempt.rejected + execution.not_started
  ├─ Paused   → retain the stored command and interruption state
  └─ Admitted → reserve one use → attempt the simulated effect
                                     ├─ Receipt saved → execution.completed
                                     └─ Outcome uncertain → execution.unknown
```

The resulting evidence distinguishes:

- who submitted the command;
- which authority it carried;
- why it was accepted or rejected;
- whether the simulator has a stored completion receipt (unknown is a separate state); and
- whether the Assurance event signatures and journal links verify.

Local verification covers the demo signatures and journal links. An independent audit would require externally retained checkpoints and a separately trusted reporter identity. Hosted mode adds backend verification and can append completion reports to the witness path when configured.

Locally denied attempts are recorded in the Assurance journal. The hosted MIR integration receives completed outcomes submitted to `/sovereign/outcomes` when enabled. That integration supplies historical evidence after completion.

This demo records reports that reach the instrumented boundary. Detecting a missed temperature reading would require a signed expectation with a deadline and observation coverage.

## Verify locally

```bash
npm run build
npm test
npm run test:smoke
```

Unit tests exercise the SDK and local executor. Browser tests cover the demo interface and mock hosted responses. Playwright uses the installed Microsoft Edge browser on Windows. On other platforms, run `npm run test:smoke:install` to install Chromium before the browser tests.

## Connect the hosted portal

The hosted path uses a portal Vault, one cold-chain Domain and three bounded runtime delegates. The Vault root and Domain seed never enter this repository.

If setup reports `delegateId is invalid` after upgrading to SDK 1.4.8, reuse your existing Domain and reissue the affected delegate under **Authority → Manage agent authority → Add delegate**. Replace its handoff JSON and local mint material as described below. Offline mode uses the simulator’s own authorities.

### 1. Create or open your Vault

1. Sign in to [AgentEnvelope](https://agentenvelope.io/) and open **Dashboard**.
2. Under **Your Vault**, create an encrypted Vault if the account does not already have one.
3. Keep the Vault passphrase safe. You need it in the portal to sign the Domain and each `MintDelegate`; the hosted service does not receive the Vault root.
4. Confirm that the Vault is shown as **Encrypted** before continuing.

An existing Vault can be reused. Do not create a new Vault merely to rerun the demo.

### 2. Create the cold-chain Domain

Open **Workspace -> Domains**, choose **Create Domain**, and enter:

| Field | Value |
| --- | --- |
| Namespace | `cold-chain` |
| Domain ID | `refrigeration-control` |
| Kind | `infrastructure` |

This produces the authority branch used by every runtime in the demonstration. Open the Domain once it has been created and confirm that the heading reads `cold-chain / refrigeration-control / infrastructure`.

### 3. Create the runtime delegates

Open **Workspace -> Agent Authority**, select the `cold-chain / refrigeration-control / infrastructure` Domain, and choose **Add delegate**. Create all three delegates with the following common settings:

| Setting | Value |
| --- | --- |
| Bot policy | `any-signed-bot` |
| Max mints | `500` |
| Max uses per action | `1` |
| Action index min | `0` |
| Action index max | `1000` |
| Delegate expiry | A future date covering the intended demonstration period |
| Create legitimacy state for this delegate | Enabled |

Use these exact names and boundaries:

| Delegate name | Allowed operations | Allowed resources |
| --- | --- | --- |
| `Temperature monitor` | `alert_engineer`, `read_temperature` | `store:184`, `zone:chilled-03` |
| `Maintenance dispatch` | `dispatch_contractor` | `contractor:approved-refrigeration`, `store:184`, `zone:chilled-03` |
| `Site engineer controller` | `restore_safe_temperature`, `run_scheduled_defrost` | `setpoint:4c`, `duration:1h`, `store:184`, `zone:chilled-03` |

Enter the Vault passphrase and choose **Sign MintDelegate** for each one. Enabling the legitimacy option creates the neutral hosted legitimacy state used during mint and verification; the cold-chain application still defines the refrigeration-specific safety meaning of the operations and resources.

### 4. Save each worker handoff

After signing a delegate, copy its **handoff JSON** into the matching file and copy the displayed **mint material** immediately:

| Delegate | Handoff file | Mint-material variable |
| --- | --- | --- |
| Temperature monitor | `mint-delegate.monitor.json` | `VITE_AE_MONITOR_MINT_MATERIAL` |
| Maintenance dispatch | `mint-delegate.dispatch.json` | `VITE_AE_DISPATCH_MINT_MATERIAL` |
| Site engineer controller | `mint-delegate.engineer.json` | `VITE_AE_ENGINEER_MINT_MATERIAL` |

The portal displays mint material only as part of the signing handoff; it cannot recover it later without unlocking the Vault again. Draft 00 derives this material from the Vault identity root and Domain hash, so delegates in the same Domain can display the same value. Keep separate environment-variable slots because these are separate runtime deployments. The delegate and mint request are incorporated later when the SDK derives each action seed, so their action capabilities remain distinct.

### 5. Configure the three workers

Generate a different 32-byte bot key for each runtime. The portal does not create or retain worker private keys:

```bash
node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log('0x' + randomBytes(32).toString('hex'))"
```

Run that command three times, then copy `.env.example` to `.env.local` and populate:

```dotenv
VITE_AE_API_BASE=https://jemdjwteae.execute-api.us-east-1.amazonaws.com/v1
VITE_AE_API_KEY=<hosted API key>
VITE_AE_OWNER_USER_ID=<portal account owner user id>

VITE_AE_MONITOR_BOT_KEY=<temperature-monitor bot key>
VITE_AE_MONITOR_MINT_MATERIAL=<temperature-monitor mint material>

VITE_AE_DISPATCH_BOT_KEY=<maintenance-dispatch bot key>
VITE_AE_DISPATCH_MINT_MATERIAL=<maintenance-dispatch mint material>

VITE_AE_ENGINEER_BOT_KEY=<site-engineer bot key>
VITE_AE_ENGINEER_MINT_MATERIAL=<site-engineer mint material>
```

The hosted API key and owner user id come from the same AgentEnvelope account that owns the Domain and delegates. To enter the account values and worker credentials in the browser, open **Setup guide → Hosted configuration**, expand the relevant worker, and choose **Save session**. The form stores these values in browser `sessionStorage`. Set `VITE_AE_API_BASE` in `.env.local` when using a custom API base.

### 6. Run and confirm the connection

Restart the Vite server after changing environment variables or handoff files:

```bash
npm run dev
```

Check each worker's readiness in **Hosted configuration**. Open **Cold chain run → Execution and recovery lab**, set **Execution mode** to **Hosted approval required**, and run **Normal alert**. Minting, registration, and verification must succeed before the simulator sends the alert. **Portal records** shows whether the completion report was accepted or remains pending. Local identity and scope rejections appear in **Incident evidence**. Real hosted runs consume the delegate's mint budget, so use a dedicated test account and bounded test delegates.

`VITE_` values are visible to browser code. This is intentional for a demonstration handoff and is not a production secret-custody design. A production refrigeration gateway should store runtime secrets in its trusted service or device boundary and call the same API routes from there. Never commit a populated `.env.local`, bot keys or mint material.
