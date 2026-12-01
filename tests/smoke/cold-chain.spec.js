import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { buildMintDelegate, canonicalJSON, contentHash, seedAddress } from "agent-envelope-sdk";

// Supply signed test handoffs only to the browser exercising the mocked portal.
async function installTestHandoffs(page) {
  const domainSeed = randomBytes(32);
  const domainInfo = { type: "agentenvelope.domainInfo", version: 1, namespace: "cold-chain", domainId: "refrigeration-control", kind: "infrastructure" };
  const canonicalDomainInfo = canonicalJSON(domainInfo);
  const domainHash = contentHash(canonicalDomainInfo);
  const domainSummary = { domainInfo, canonicalDomainInfo, domainHash, domainAddress: seedAddress(domainSeed) };
  const zone = ["store:184", "zone:chilled-03"];
  const roles = {
    monitor: { allowedOperations: ["alert_engineer", "read_temperature"], allowedResources: zone },
    dispatch: { allowedOperations: ["dispatch_contractor"], allowedResources: ["contractor:approved-refrigeration", ...zone] },
    engineer: { allowedOperations: ["restore_safe_temperature", "run_scheduled_defrost"], allowedResources: ["setpoint:4c", "duration:1h", ...zone] },
  };
  const now = Date.now();
  for (const [role, scope] of Object.entries(roles)) {
    const delegate = buildMintDelegate(Uint8Array.from(domainSeed), {
      ...scope, domainHash, botPolicy: "any-signed-bot", legitimacyRef: { required: true, legitimacyId: `test-${role}` },
      actionIndexPolicy: { min: 0, max: 1000 }, maxMints: 500, maxUsesPerAction: 1,
      timeWindow: { notBefore: now - 1000, notAfter: now + 3_600_000 }, issuedAt: new Date(now).toISOString(),
      nonce: "0x" + randomBytes(32).toString("hex"),
    });
    await page.route(`**/mint-delegate.${role}.json*`, route => route.fulfill({
      contentType: "text/javascript", body: "export default " + JSON.stringify({ ...delegate, domainSummary }),
    }));
  }
}

// Never contact live hosted services, even if local .env credentials exist.
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const seed = "0x" + "11".repeat(32);
    sessionStorage.setItem("agentenvelope:cold-chain-hosted:v1", JSON.stringify({
      apiKey: "test-api-key", ownerUserId: "test-owner",
      monitorBotKey: seed, monitorMintMaterial: seed,
      dispatchBotKey: seed, dispatchMintMaterial: seed,
      engineerBotKey: seed, engineerMintMaterial: seed,
    }));
  });
  await context.route("**/*", route => {
    const host = new URL(route.request().url()).hostname;
    if (host === "fonts.googleapis.com") return route.fulfill({ contentType: "text/css", body: "" });
    return ["127.0.0.1", "localhost"].includes(host) ? route.continue() : route.abort();
  });
});

function sidebarSummary(page, title) {
  return page.locator(".sidebar-summary").filter({ has: page.getByText(title, { exact: true }) });
}

const openExecutionLab = page => sidebarSummary(page, "Execution and recovery lab").click();

test("rejects the 50C attack and preserves decision evidence", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "AgentEnvelope Cold Chain" })).toBeVisible();
  await page.getByRole("button", { name: "Start system" }).click();
  const room = page.getByRole("region", { name: "Cold-chain refrigeration system" });
  await expect(room.locator(".system-state.operational")).toHaveText("Refrigeration running normally");
  await page.getByRole("button", { name: /50°C attack/i }).click();

  await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
  await expect(room.locator(".system-state.operational")).toHaveText("Refrigeration running normally");
  await expect(room.locator(".controller-rack")).toContainText("Request blocked");
  await expect(room.locator(".temperature-stack > strong")).toHaveText("4.0°C");
  await expect(room.getByText("Site engineer notified")).toBeVisible();
  await expect(room.getByText("Assurance logged the failed 50°C attack.")).toBeVisible();
  await expect(page.locator(".engineer-visit")).toHaveCount(0);
  await expect(page.locator(".execution-state")).toContainText("Not attempted");
  await expect(page.getByText("authority.not_found", { exact: true })).toBeVisible();
  await expect(page.locator(".decision-id strong")).toHaveText(/AE-[A-F0-9]{8}/);

  await page.getByRole("button", { name: "View engineer log notice" }).click();
  await page.reload();
  const inbox = page.getByRole("region", { name: "Site engineer inbox" });
  await expect(inbox.getByRole("listitem")).toHaveCount(1);
  await expect(inbox.getByRole("listitem")).toContainText("50°C attack");
  await expect(inbox.getByRole("listitem")).toContainText("authority.not_found");
  await expect(page.getByRole("table", { name: "Assurance events" })).toHaveCount(0);
  await page.getByRole("link", { name: "Assurance records", exact: true }).click();
  await expect(inbox).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Assurance records" })).toBeVisible();
  const journal = page.getByRole("table", { name: "Assurance events" });
  await expect(journal.locator("tbody tr td:nth-child(2)")).toHaveText([
    "attempt.observed", "attempt.rejected", "execution.not_started",
  ]);
  await expect(journal.getByRole("cell", { name: "authority.not_found" })).toBeVisible();
});

test("a rejection notice leaves a healthy fridge cooling", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.getByRole("heading", { name: /Engineer alerted/ })).toBeVisible();
  await page.clock.runFor(800);
  await page.getByRole("button", { name: /Scope breakout attempt/i }).click();
  await expect(page.getByRole("button", { name: "View engineer log notice" })).toBeVisible();
  await expect(page.locator(".system-state.operational")).toHaveText("Cooling toward 4°C");
  await expect(page.locator(".engineer-visit")).toHaveCount(0);
  const readTemperature = async () => Number((await page.locator(".temperature-stack > strong").textContent()).replace("°C", ""));
  const before = await readTemperature();
  await page.clock.runFor(1800);
  await expect.poll(readTemperature).toBeLessThan(before);
});

test("a rejected command leaves an existing compressor fault visible", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("before-read");
  await page.getByRole("button", { name: /Compressor fault/i }).click();
  await expect(page.locator(".system-state.fault")).toHaveText("Cooling stopped · compressor fault");
  await page.getByLabel("Break point").selectOption("none");
  await page.getByRole("button", { name: /50°C attack/i }).click();
  await expect(page.getByText("Site engineer notified")).toBeVisible();
  await expect(page.locator(".system-state.fault")).toHaveText("Cooling stopped · compressor fault");
  await expect(page.locator(".temperature-stack > strong")).toHaveText("9.2°C");
});

test("separates correct knowledge from control authority", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");

  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Correct, no authority/i }).click();
  await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
  await expect(page.getByText("authority.operation_denied", { exact: true })).toBeVisible();
  await page.clock.runFor(5000);
  await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
  await expect(page.locator(".timeline-heading > strong")).toHaveText("1 entries");
  await expect(page.locator(".execution-state")).toContainText("Not attempted");
  await expect(page.getByText("Refrigeration controls unchanged.")).toBeVisible();
  await expect(page.locator(".temperature-stack > strong")).toHaveText(/^4\.0°C$/);
  await expect(page.locator(".engineer-visit")).toHaveCount(0);
});

test("compressor fault dispatches help and then runs separately authorised recovery", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Compressor fault/i }).click();
  await expect(page.locator(".timeline-heading > strong")).toHaveText("1 entries");
  await expect(page.locator(".temperature-stack > strong")).toHaveText("9.2°C");
  await expect(page.locator(".controller-rack")).toContainText("Fault · cooling stopped");
  await expect(page.getByRole("heading", { name: "Authorising recovery" })).toBeVisible({ timeout: 4000 });
  await expect(page.locator(".timeline-heading > strong")).toHaveText("2 entries", { timeout: 5000 });
  await expect(page.locator(".temperature-stack > strong")).toHaveText("4.0°C");
  await expect(page.locator(".controller-rack")).toContainText("Operational");
  await expect(page.getByRole("heading", { name: "Engineer fixed refrigeration and left site" })).toBeVisible();
  await expect(page.locator(".engineer-visit")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("a door left open during restocking triggers a warning before 7°C and the zone recovers", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Normal alert/i }).click();
  const room = page.getByRole("region", { name: "Cold-chain refrigeration system" });
  const temperature = room.locator(".temperature-stack > strong");
  const engineer = page.locator(".engineer-visit");
  await expect(room.getByText("Door open · restocking")).toBeVisible();
  await expect(room.locator(".cabinet.door-open")).toBeVisible();
  await expect(room.getByText("Warning at 6°C after two consecutive air readings.")).toBeVisible();
  await expect(temperature).toHaveText("5.0°C");
  await expect(engineer).toHaveCount(0);
  await expect(engineer.getByRole("heading")).toHaveText("Engineer alerted · refrigeration cooling normally");
  await expect(engineer).toContainText("Staff closed the door");
  await expect(room.locator(".cabinet.door-open")).toHaveCount(0);
  await expect(engineer.locator("li strong")).toHaveText(["Alert sent", "Cooling", "4°C reached"]);
  await expect(temperature).toHaveText("6.5°C");
  await page.clock.runFor(1800);
  await expect.poll(async () => Number((await temperature.textContent()).replace("°C", "")), { timeout: 4000 }).toBeLessThan(6.5);
  await page.clock.runFor(12000);
  await expect(temperature).toHaveText("4.0°C");
  await expect(engineer.getByRole("heading")).toHaveText("Engineer alerted · temperature back at 4°C");
  await expect(engineer.locator("li.complete")).toHaveCount(3);
  await expect(engineer).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("denies a known signer that attempts to exceed its exact authority", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Scope breakout attempt/i }).click();

  await expect(page.getByRole("heading", { name: "Denied" })).toBeVisible();
  await expect(sidebarSummary(page, "Authority checks")).toContainText("4/5 passed");
  await sidebarSummary(page, "Authority checks").click();
  await expect(page.locator(".check-list .pass")).toHaveCount(4);
  await expect(page.getByText("authority.parameter_denied", { exact: true })).toBeVisible();
  await expect(page.locator(".controller-rack")).toContainText("Scheduled only");
  await expect(page.getByText(/eight hours falls outside the signed one-hour scope/i)).toBeVisible();
  await expect(page.locator(".decision-panel").getByText(/duration:8h.*outside the immutable Action Envelope/i)).toBeVisible();
  await expect(page.locator(".execution-state")).toContainText("Not attempted");
  await expect(page.locator(".engineer-visit")).toHaveCount(0);
});

test("remains usable on a phone-sized viewport with toggleable sidebar panels", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const room = page.getByRole("region", { name: "Cold-chain refrigeration system" });
  await expect(room.getByText("Store 184 · Chilled zone 03", { exact: true })).toBeVisible();
  await expect(room.locator(".temperature-stack > strong")).toHaveText("4.0°C");
  await expect(page.getByRole("button", { name: "Start system" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Normal alert/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Awaiting command" })).toBeVisible();
  const rightPanel = page.locator(".right-panel");
  await expect(page.locator(".left-panel > details.execution-controls:first-child + .scenario-panel")).toBeVisible();
  const lab = sidebarSummary(page, "Execution and recovery lab");
  await expect(page.getByLabel("Break point")).toBeHidden();
  await lab.press("Enter");
  await expect(page.getByLabel("Break point")).toBeVisible();
  await lab.press("Enter");
  await expect(page.getByLabel("Break point")).toBeHidden();
  const panelWidths = await rightPanel.locator(":scope > .panel").evaluateAll(panels => panels.map(panel => panel.clientWidth));
  expect(new Set(panelWidths).size).toBe(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: "test-results/cold-chain-mobile.png", fullPage: true });
});

test("keeps direct engineer recovery last and shows the completed recovery", async ({ page }) => {
  await page.goto("/");
  const recovery = page.locator(".scenario-list button").last();
  await expect(recovery).toContainText("Authorised recovery");
  await page.getByRole("button", { name: "Start system" }).click();
  await recovery.click();
  await expect(page.getByRole("heading", { name: "Engineer applied the 4°C setpoint" })).toBeVisible();
  await expect(page.locator(".engineer-visit li.complete strong")).toHaveText(["Recovery authorised", "4°C setpoint applied"]);
});

test("exposes the optional portal handoff without blocking the local demo", async ({ page }) => {
  await installTestHandoffs(page);
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Setup guide" }).click();
  await expect(page.getByRole("heading", { name: "Different routes. One command boundary." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect portal-created agents" })).toHaveCount(0);
  await page.getByRole("link", { name: "Setup steps", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Harden the controller" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Different routes. One command boundary." })).toHaveCount(0);
  await page.getByRole("link", { name: "Hosted configuration", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Connect portal-created agents" })).toBeVisible();
  await expect(page.getByText("Temperature monitor", { exact: true })).toBeVisible();
  await expect(page.getByText("Maintenance dispatch", { exact: true })).toBeVisible();
  await expect(page.getByText("Site engineer controller", { exact: true })).toBeVisible();
  await expect(page.locator(".hosted-role summary em")).toHaveText(["ready", "ready", "ready"]);
  await expect(page.getByRole("button", { name: "Save session" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("the authority sidebar opens one panel and its flow links to the scopes", async ({ page }) => {
  await page.goto("/?view=authority");
  const content = page.getByRole("region", { name: "Authority map" });
  const sidebar = page.getByRole("navigation", { name: "Authority map sections" });
  await expect(content.getByRole("heading", { name: "Store 184 refrigeration" })).toBeVisible();
  await expect(content.getByRole("table")).toHaveCount(0);
  await sidebar.getByRole("link", { name: "Authority path" }).click();
  const flow = content.getByRole("list", { name: "Authority and command flow" });
  await expect(flow.getByRole("listitem")).toHaveCount(5);
  await expect(content.getByRole("heading", { name: "Store 184 refrigeration" })).toHaveCount(0);
  await flow.getByRole("link", { name: "Scoped authority", exact: true }).click();
  await expect(sidebar.getByRole("link", { name: "Scoped authorities" })).toHaveAttribute("aria-current", "location");
  await expect(content.getByRole("table", { name: "Scoped authority templates" }).locator("tbody tr")).toHaveCount(5);
  await expect(flow).toHaveCount(0);
  await page.goBack();
  await expect(flow).toBeVisible();
});

async function configureHosted(page, respond) {
  await installTestHandoffs(page);
  const seed = "0x" + "11".repeat(32);
  await page.addInitScript(({ seed }) => {
    window.sessionStorage.setItem("agentenvelope:cold-chain-hosted:v1", JSON.stringify({
      apiKey: "test-api-key", ownerUserId: "test-owner",
      monitorBotKey: seed, monitorMintMaterial: seed,
      dispatchBotKey: seed, dispatchMintMaterial: seed,
      engineerBotKey: seed, engineerMintMaterial: seed,
    }));
  }, { seed });
  await page.route("**/sovereign/**", respond);
  await page.goto("/");
  await openExecutionLab(page);
  await page.getByLabel("Execution mode").selectOption("hosted");
  await page.getByRole("button", { name: "Start system" }).click();
}

async function effectCount(page) {
  return page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("agentenvelope:cold-chain-executor:v2"));
    return state?.commands[state.order[0]]?.effectCount ?? 0;
  });
}

async function successfulResponse(route) {
  const body = route.request().postDataJSON();
  const path = new URL(route.request().url()).pathname;
  const result = path.endsWith("/mint") ? { valid: true, delegateId: body.delegate.delegateId, requestId: body.request.requestId }
    : path.endsWith("/register-delegated") ? { accepted: true, delegated: true, recordId: body.record.recordId }
    : path.endsWith("/verify") ? { valid: true, recordId: body.recordId, actionEnvelopeHash: body.expectedActionEnvelopeHash }
    : { accepted: true };
  await route.fulfill({ json: { statusCode: path.endsWith("/register-delegated") ? 201 : 200, body: JSON.stringify(result) } });
}

test("hosted approval precedes the effect; accepted reporting is not called witnessed", async ({ page }) => {
  const calls = [];
  await configureHosted(page, async route => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path.split("/").at(-1));
    expect(await effectCount(page)).toBe(path.endsWith("/outcomes") ? 1 : 0);
    await successfulResponse(route);
  });
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".hosted-state-pill")).toHaveText("recorded");
  expect(calls).toEqual(["mint", "register-delegated", "verify", "outcomes"]);
  await sidebarSummary(page, "Portal records").click();
  await expect(page.locator(".hosted-records-panel").getByText("report accepted; no witness proof returned")).toBeVisible();
  expect(await effectCount(page)).toBe(1);
});

for (const rejectedStage of ["mint", "register-delegated", "verify"]) {
  test("hosted " + rejectedStage + " rejection prevents execution", async ({ page }) => {
    let outcomes = 0;
    await configureHosted(page, async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/outcomes")) outcomes++;
      if (path.endsWith("/" + rejectedStage)) {
        await route.fulfill({ status: 403, json: { error: "Test policy denial" } });
      } else await successfulResponse(route);
    });
    await page.getByRole("button", { name: /Authorised recovery/i }).click();
    await expect(page.getByRole("heading", { name: "Denied", exact: true })).toBeVisible();
    await expect(page.locator(".decision-panel")).toContainText("Test policy denial");
    expect(await effectCount(page)).toBe(0);
    await expect(page.locator(".temperature-stack > strong")).toHaveText("4.0°C");
    expect(outcomes).toBe(0);
  });
}

for (const stage of ["register-delegated", "verify"]) {
  test(`hosted ${stage} confirmation for a different record prevents execution`, async ({ page }) => {
    await configureHosted(page, route => {
      if (new URL(route.request().url()).pathname.endsWith("/" + stage)) {
        return route.fulfill({ json: { accepted: true, valid: true, recordId: "other-record", actionEnvelopeHash: route.request().postDataJSON().expectedActionEnvelopeHash } });
      }
      return successfulResponse(route);
    });
    await page.getByRole("button", { name: /Normal alert/i }).click();
    await expect(page.locator(".decision-panel")).toContainText("did not confirm this record");
    expect(await effectCount(page)).toBe(0);
  });
}

test("offline duplicate delivery is refused and receipt survives reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.getByText("Completed in simulator", { exact: true })).toBeVisible();
  await openExecutionLab(page);
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.locator(".decision-panel")).toContainText("already completed");
  expect(await effectCount(page)).toBe(1);
  await page.reload();
  await openExecutionLab(page);
  await page.getByRole("button", { name: "Retrieve receipt / retry report" }).click();
  await expect(page.getByRole("heading", { name: "Receipt recovered", exact: true })).toBeVisible();
  expect(await effectCount(page)).toBe(1);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: "test-results/cold-chain-desktop.png", fullPage: true });
});

test("HTTP success with a negative hosted verification verdict still blocks execution", async ({ page }) => {
  let outcomes = 0;
  await configureHosted(page, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/outcomes")) outcomes++;
    if (path.endsWith("/verify")) return route.fulfill({ json: { valid: false, reason: "Hosted legitimacy suspended" } });
    return successfulResponse(route);
  });
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".decision-panel")).toContainText("Hosted legitimacy suspended");
  await expect(page.locator(".engineer-visit")).toHaveCount(0);
  expect(await effectCount(page)).toBe(0);
  expect(outcomes).toBe(0);
});

test("unread command survives reload and resumes without a fresh authority", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("before-read");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".execution-state")).toContainText("Not read");
  const id = await page.getByLabel("Stored commands").inputValue();
  await page.reload();
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.locator(".execution-state")).toContainText("Completed in simulator");
  expect(await page.getByLabel("Stored commands").inputValue()).toBe(id);
  expect(await effectCount(page)).toBe(1);
});

test("lost reply retrieves the original receipt without replay", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("receipt-lost");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".execution-state")).toContainText("Receipt missing");
  await page.getByRole("button", { name: "Retrieve receipt / retry report" }).click();
  await expect(page.getByRole("heading", { name: "Receipt recovered", exact: true })).toBeVisible();
  expect(await effectCount(page)).toBe(1);
});

test("uncertain execution survives restart and blocks new work", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("after-effect");
  await page.getByRole("button", { name: /Authorised recovery/i }).click();
  await expect(page.locator(".execution-state")).toContainText("Outcome unknown");
  await page.reload();
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.locator(".execution-state")).toContainText("Outcome unknown");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.getByRole("alert")).toContainText("uncertain");
  expect(await effectCount(page)).toBe(1);
});

test("local legitimacy suspension halts a valid queued command", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("after-read");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await page.getByRole("button", { name: "Suspend local legitimacy" }).click();
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.locator(".command-strip.denied")).toContainText("client.legitimacy_denied");
  await expect(page.locator(".engineer-log-notice")).toContainText("Site engineer notified");
  expect(await effectCount(page)).toBe(0);
});

test("report failure retries only the report, with stable identifiers", async ({ page }) => {
  const calls = [];
  const outcomeBodies = [];
  await configureHosted(page, async route => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path.split("/").at(-1));
    if (path.endsWith("/outcomes")) {
      outcomeBodies.push(route.request().postDataJSON());
      if (outcomeBodies.length === 1) {
        await route.fulfill({ status: 503, json: { error: "Report unavailable" } });
        return;
      }
    }
    await successfulResponse(route);
  });
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".hosted-state-pill")).toHaveText("report pending");
  expect(await effectCount(page)).toBe(1);
  await page.getByRole("button", { name: "Retrieve receipt / retry report" }).click();
  await expect(page.locator(".hosted-state-pill")).toHaveText("recorded");
  expect(calls).toEqual(["mint", "register-delegated", "verify", "outcomes", "outcomes"]);
  expect(outcomeBodies[0]).toEqual(outcomeBodies[1]);
  expect(await effectCount(page)).toBe(1);
});

test("lost mint reply then duplicate rejection never generates a replacement nonce", async ({ page }) => {
  const requests = [];
  await configureHosted(page, async route => {
    expect(new URL(route.request().url()).pathname).toMatch(/\/mint$/);
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort("connectionreset");
    return route.fulfill({ status: 409, json: { error: "Mint nonce already used", code: "MINT_NONCE_ALREADY_USED" } });
  });
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.getByRole("heading", { name: "Denied", exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.locator(".decision-panel")).toContainText("Mint nonce already used");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(await effectCount(page)).toBe(0);
});

test("two browser tabs cannot execute the same queued command twice", async ({ page, context }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("before-read");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".execution-state")).toContainText("Not read");
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(other);
  await Promise.all([page, other].map(tab => tab.getByRole("button", { name: "Run selected command", exact: true }).click()));
  await expect.poll(() => effectCount(page)).toBe(1);
  await expect(page.locator(".decision-panel")).toContainText("already completed");
  expect(await effectCount(other)).toBe(1);
});

test("expired queued authority halts instead of refreshing its window", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "Start system" }).click();
  await openExecutionLab(page);
  await page.getByLabel("Break point").selectOption("before-read");
  await page.getByLabel("Command validity").selectOption("5000");
  await page.getByRole("button", { name: /Normal alert/i }).click();
  await expect(page.locator(".execution-state")).toContainText("Not read");
  const id = await page.getByLabel("Stored commands").inputValue();
  await page.clock.fastForward(10000);
  await page.getByRole("button", { name: "Run selected command", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Denied", exact: true })).toBeVisible();
  expect(await page.getByLabel("Stored commands").inputValue()).toBe(id);
  expect(await effectCount(page)).toBe(0);
  await expect(page.getByLabel("Stored commands").locator("option")).toHaveCount(1);
});
