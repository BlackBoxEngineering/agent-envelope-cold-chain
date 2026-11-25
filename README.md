# AgentEnvelope Cold Chain

A client-execution simulator for AgentEnvelope refrigeration authority. It defaults to offline SDK verification plus explicit local execution policy. Optional hosted mode requires mint, registration and verification approval **before** the simulated effect. This is a test harness, not a production refrigeration controller.

> **Stop the command. Preserve the evidence. End the blame game.**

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

The local issuer uses public deterministic demo keys, but creates a distinct command ID and a fresh, finite `BOTH` envelope for each new event. Each capability declares `maxUses: 1`. The client persists and serializes consumption; the SDK verifier does not spend that allowance. Offline issuance is an unrestricted demo fixture, not enforcement of a shared hosted `maxMints` budget.

For the optional hosted path, use the portal to create the cold-chain Domain and three runtime delegates:

- **Temperature monitor** — may read temperatures and alert an engineer.
- **Maintenance dispatch** — may dispatch an approved refrigeration contractor.
- **Site engineer controller** — the recovery capability permits `restore_safe_temperature` at exactly 4°C for Store 184, Chilled 03. The scheduled defrost controller uses a separate capability for the one-hour schedule.

Each runtime delegate is bounded by its signed operations, resources, action-index range, mint limits, time window and required legitimacy reference. The browser receives only the signed handoff, runtime bot key and one-time mint material; it never receives the Vault root or Domain seed.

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

The demo stops commands that fail local identity or exact-scope admission before requesting a hosted mint. The Assurance SDK records the attempted command at the executor boundary, the rejection, and that the run had no dispatch. Those signed events are visible in **Incident evidence** and survive browser reload. The hosted verifier has its own trail for requests that reach hosted verification.

API keys provide access to the hosted service. They are not authority.

## Live demonstration

Press **Start system**, then select an incident. Expand **Execution and recovery lab** below the current decision to change execution mode, set a break point or recover a stored command. The **Authority checks**, **Decision evidence** and **Portal records** panels open for detail.

All scenarios share one refrigeration unit, its shelf sensors and the same site engineer. The normal alert and compressor fault introduce physical conditions. The three rejected-command scenarios submit requests against the current fridge state. Each denial ends with controls unchanged, and Assurance records the attempted command, rejection and that execution never started. The run screen shows the equipment status alongside the engineer notification. Verified rejections appear as read-only notices in the simulated **Site engineer inbox** under **Incident evidence**. The operating compressor continues its cooling cycle while those notices are available for review.

During restocking, a door left open lets warm shop air into the chilled zone. The demo keeps the 4°C setpoint and raises the measured air temperature over successive samples. Two consecutive readings at or above the demo's 6°C warning threshold trigger a signed engineer alert. Staff close the door and the operating compressor cools the zone back to 4°C. A failed compressor stops cooling until an authorised repair executes. Successful maintenance dispatch starts the **Called**, **Arrived**, **Fixed** and **Left site** sequence with a separate recovery command. **Authorised recovery** submits that scoped command directly. A break point disables the automatic compressor follow-on so the stored command can be inspected and resumed manually.

The SDK checks the signed record and time window. The cold-chain client binds the actual operation, store, zone, value and unit to the signed envelope instead of trusting caller-supplied resource labels. It separately checks a current, versioned local legitimacy policy and remaining uses. **Suspend local legitimacy** changes this local policy only; it does not revoke hosted records or update portal legitimacy. Hosted mode additionally requires the backend's current verification decision.

### Restart and receipt experiments

| Break point | Stored condition | Safe next step |
| --- | --- | --- |
| Before read | Queued, no admission checks or use reservation | Reload, start, run the same selected command if still eligible |
| After read | Received, not started | Recheck current rules and run the same command |
| After reservation / before effect | Reserved, outcome uncertain after interruption | Halt the zone and investigate; no automatic refund or retry |
| After effect / before receipt saved | Effect happened in the simulator, no durable completion receipt | Halt the zone; absence of a receipt is not proof of non-execution |
| After receipt saved / reply lost | Completed, caller missing receipt | Retrieve the saved receipt; never execute again |

Use the five-second validity option to demonstrate expiry during downtime. Changing the controls affects new commands only, not the selected stored command. A completed command remains consumed after reload. Receipt retrieval is historical and works after authority expiry; it grants no new execution permission. Hosted reporting can still fail after expiry or a legitimacy change because the existing backend validates the report against current authority. The local receipt remains available; this demo does not change that API behaviour.

Commands, use reservations, receipts and evidence survive reload in `localStorage`. Web Locks serialize same-origin tabs. Unsupported locks, corrupt executor storage and failed reservation writes block execution. An unresolved attempt blocks new work for this demo zone. **Reset** clears the local simulator and Assurance journal. Hosted quotas and records are managed separately.

The Decision timeline and **Incident evidence** read from the `agent-envelope-assurance-sdk` journal. It signs a digest of the submitted packet, a command correlation identifier, and the reported event and reason code with a browser-local demo reporter. The executor owns permissions, reservation and execution. It retains any earlier demo ledger data in browser storage during upgrade. If Assurance storage fails, the evidence views display the gap while the host applies its normal policy. An independent audit would need externally retained checkpoints and a separately trusted reporter identity.

This is deliberately a browser simulation: storage is editable/clearable, keys are demo or browser-held credentials, devices/origins do not share counters, and no physically atomic effect-plus-receipt guarantee is claimed. Production needs trusted device/service custody, durable consumption state shared by all relevant executors, and an operational reconciliation process for uncertain effects.

## Evidence, not arguments

The simulator's current decision for each command carries locally signed evidence with:

- the command hash;
- the signer address;
- the matching public authority record;
- the Action Envelope hash;
- the client scope, current local legitimacy and remaining-use checks;
- the allow, deny, pause or receipt-retrieval reason; and
- the decision time.

The executor separately reports observations, decisions, execution outcomes and receipt events to the Assurance SDK. The SDK signs those events and links them in its journal. The decision card displays the simulator's current signed decision, and both history views use the verified journal.

Only completed simulations add a separately signed execution outcome. An admitted command can still stop before completion. A refused duplicate may refer to an earlier completed effect; rejection does not erase history. A pre-read interruption is recorded by the harness with admission checks explicitly left unperformed.

```text
Command attempt
      |
      v
Assurance records observed attempt
      |
      v
Authority verification
      |
      v
Host admission decision
      |
      +------ denied ------> Assurance records rejection and no dispatch
      |
      +------ allowed -----> controller execution
                                  |
                                  v
                         signed execution outcome
                                  |
                                  v
                         Assurance records admission and outcome
```

The resulting evidence distinguishes:

- who submitted the command;
- which authority it carried;
- why it was accepted or rejected;
- whether the simulator has a stored completion receipt (unknown is a separate state); and
- whether the Assurance event signatures and journal links verify.

The simulator signs its decisions with public demo keys and the Assurance SDK signs events with a browser-local reporting key. Verification covers the local signatures and journal links. Hosted mode separately enables backend verification and completion witness appends according to account and backend configuration.

Locally denied attempts are recorded in the Assurance journal. The hosted MIR integration receives completed outcomes submitted to `/sovereign/outcomes` when enabled. That integration supplies historical evidence after completion.

This demo records reports that reach the instrumented boundary. Detecting a missed temperature reading would require a signed expectation with a deadline and observation coverage.

## Demo scenarios

- **Normal alert:** a door left open during restocking warms the zone air. At two consecutive readings of 6°C or higher, the monitor alerts the site engineer. Staff close the door and the working compressor cools the zone back to 4°C.
- **Compressor fault:** cooling stops and maintenance dispatches the site engineer with a subsequent separately authorised repair.
- **50°C attack:** the gateway denies a 50°C setpoint request from an unknown signer.
- **Correct, no authority:** the gateway denies a 4°C setpoint request from the monitor whose signed scope only allows reading the temperature.
- **Scope breakout attempt:** the gateway denies an eight-hour request from the defrost controller whose signed authority covers exactly one hour.
- **Authorised recovery:** the site engineer applies the 4°C setpoint and restores cooling in the simulator. Assurance records admission and completion separately.

```text
Knowledge ≠ Authority
```

## Run locally

```bash
npm install
npm run dev
```

```bash
npm run build
npm test
npm run test:smoke
```

Unit tests exercise the real SDK and local executor. Browser tests mock hosted responses and block external traffic; they are not deployed-backend tests. Playwright uses the installed Edge browser on Windows (see `playwright.config.js`).

## Connect the hosted portal

The hosted path uses a portal Vault, one cold-chain Domain and three bounded runtime delegates. The Vault root and Domain seed never enter this repository.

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

The hosted API key and owner user id come from the same AgentEnvelope account that owns the Domain and delegates. As an alternative to `.env.local`, enter these values in the demonstration's **Setup guide**; that form stores them only in browser `sessionStorage`.

### 6. Run and confirm the connection

Restart the Vite server after changing environment variables or handoff files:

```bash
npm run dev
```

Check the setup's role readiness, then explicitly select **Hosted approval required** in the run controls. Run one allowed scenario and confirm that mint, registration and verification succeed before the simulator acts. The **Portal records** panel then shows whether the completion report was accepted or remains pending. Locally denied identity or scope tests intentionally remain in the simulator's incident evidence and do not mint hosted authority. Real hosted runs consume the delegate's mint budget; use a dedicated test account and bounded test delegates.

`VITE_` values are visible to browser code. This is intentional for a demonstration handoff and is not a production secret-custody design. A production refrigeration gateway should store runtime secrets in its trusted service or device boundary and call the same API routes from there. Never commit a populated `.env.local`, bot keys or mint material.
