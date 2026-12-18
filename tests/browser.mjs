// Optional browser regression check. Supply a fresh Playwright Page so the same
// checks can run against either an HTTP preview or the deployed GitHub Pages site.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export async function checkDashboard(page) {
  const byId = (id) => page.locator("#" + id);
  const tabs = ["Overview", "Cell kinetics", "Cell exposure", "Compare", "Glycosylation", "Export"];
  const removedNote =
    /Local oxygen model|mesh represents the nominal|selected pump rate sets circulation|CFD field supplies the tank geometry|ideal controller|first-order mixing estimates/i;
  const show = (name) => page.getByRole("tab", { name, exact: true }).click();
  const press = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const choose = (id, value) => byId(id).selectOption(value);
  const choices = (id) => page.locator("#" + id + " option").evaluateAll((list) => list.map((e) => e.value));
  const download = async (selector) => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.locator(selector).click()]);
    return readFile(await file.path(), "utf8");
  };
  const assertLayout = async (label) => {
    const excess = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(excess <= 1, label + " overflows by " + excess + " pixels");
    const content = await byId("view").innerText();
    assert.doesNotMatch(content, /\bNaN\b|\bundefined\b|\bInfinity\b/);
    assert.doesNotMatch(content, removedNote);
  };
  await byId("workspace").waitFor({ state: "visible", timeout: 60000 });
  assert.equal(await byId("status").innerText(), "9 shared cases");
  assert.equal(await byId("open").isVisible(), false);
  await byId("tab-0").focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await byId("tab-5").getAttribute("aria-selected"), "true");
  await page.keyboard.press("Home");
  const common = {};
  const record = async (id) => {
    const opts = await choices(id);
    assert(opts.length > 1);
    if (common[id]) assert.deepEqual(opts, common[id]);
    common[id] = opts;
  };
  let tested = 0;
  for (const name of ["UniVessel", "Ambr 250", "Xcellerex 2000"]) {
    await press(name);
    const tank = name === "Xcellerex 2000";
    assert.deepEqual(
      await page.locator("[data-time]").allTextContents(),
      tank ? [] : ["70 s", "80 s", "90 s", "120 s"],
    );
    if (tank) assert.match(await byId("selectors").innerText(), /No external loop/);
    const times = tank ? [null] : [70, 80, 90, 120];
    let prev = Infinity;
    for (const t of times) {
      if (t) await press(t + " s");
      await show("Overview");
      assert.equal(await page.locator("[data-reactor][aria-pressed=true]").textContent(), name);
      assert.deepEqual(await page.getByRole("tab").allTextContents(), tabs);
      assert.doesNotMatch(
        await byId("selectors").innerText(),
        /Culture day|Day 5|5 min|snapshot|kLa|density|partition/i,
      );
      assert.equal(await page.locator("#sections canvas").count(), 2);
      assert.match(await byId("view").innerText(), /50 tank compartments/);
      assert.match(await byId("pager").innerText(), /of 50\b/);
      if (name === "Ambr 250") {
        const planes = page.locator("#sections input[type=range]");
        assert.deepEqual(await planes.evaluateAll((nodes) => nodes.map((n) => n.max)), ["23", "29"]);
        await planes.first().press("ArrowRight");
        const plan = page.locator("#sections canvas").last();
        await plan.press("Home");
        await plan.press("Enter");
        const chosen = Number((await byId("picked").innerText()).match(/STR (\d+)/)?.[1]);
        assert(chosen >= 1 && chosen <= 50);
      }
      assert.equal(await page.locator("#view > .basis").count(), 0);
      assert(await byId("values").isVisible());
      await record("variable");
      const slider = byId("sample");
      assert.equal(await slider.inputValue(), "112");
      await slider.press("Home");
      assert.equal(await byId("clock").innerText(), "0 h · 0 d");
      assert.match(await page.locator(".stats").innerText(), /0\.09 /);
      await press("Next 3 hours");
      assert.equal(await slider.inputValue(), "1");
      await press("Previous 3 hours");
      await slider.press("End");
      assert.equal(await byId("clock").innerText(), "336 h · 14 d");
      await assertLayout(name);
      if (t) {
        const outlet = Number(
          (await page.locator(".stats").innerText()).match(/Loop outlet DO\s*([\d.e+-]+)/)?.[1],
        );
        assert(outlet > 0 && outlet < prev, "Expected falling outlet DO at longer residence");
        prev = outlet;
      }
      await show("Cell kinetics");
      await record("kineticKey");
      assert(await page.locator("#kineticPlot svg[role=group]").isVisible());
      await show("Cell exposure");
      await record("visitKey");
      assert(await page.locator("#tracks svg[role=group]").isVisible());
      assert.equal((await choices("cell")).length, 4);
      await show("Compare");
      await record("compareKey");
      await record("trendKey");
      await choose("trendKey", "do");
      assert.match(await byId("trends").innerText(), /Cell exposure DO/);
      if (name === "UniVessel" && t === 80)
        assert.match(await page.locator("tr.selected").innerText(), /36\.86\s+1\.47/);
      assert(await page.locator("#trends svg[role=group]").isVisible());
      await byId("sample").press("ArrowLeft");
      assert.match(await byId("trendReadout").innerText(), /333 h/);
      await byId("sample").press("End");
      assert.equal((await choices("compareCase")).length, 8);
      await show("Glycosylation");
      assert(await byId("template").isVisible());
      await show("Export");
      assert.equal(await page.locator("[data-save]").count(), 5);
      await assertLayout("Export");
      tested++;
    }
    const meta = JSON.parse(await download("#metadata"));
    assert.doesNotMatch(JSON.stringify(meta), removedNote);
    assert.equal(meta.reactor, name);
    assert.equal(meta.compartments, 50);
    if (name === "Ambr 250") {
      assert.equal(meta.source_cell_count, 536);
      const original = (await download("#sourceCsv")).trim().split("\n");
      assert.equal(original.length, 537);
      assert.match(original[0], /^source_compartment_id,compartment_id,/);
      assert.equal(new Set(original.slice(1).map((line) => line.split(",")[1])).size, 50);
    }
    assert.equal(meta.bulk_model.operation.oxygen_mode, "local-compartment-residence");
    assert.equal(meta.culture_hour, 336);
    const traces = await download('[data-save="kinetics"]');
    assert.equal(traces.trim().split("\n").length, 114);
    assert(!traces.includes("undefined"));
    assert.match(traces, /residence_weighted_DO_pct/);
    assert.match(traces, /specific_growth_per_h/);
    await show("Compare");
    assert.doesNotMatch(await download("#summary"), removedNote);
    assert.equal((await download("#trendCSV")).trim().split("\n").length, 227);
    await show("Overview");
    const rows = await download("#csv");
    assert.equal(rows.trim().split("\n").length, meta.compartments + 1);
    await byId("limit").fill("42");
    await show("Cell exposure");
    assert.match(await byId("view").innerText(), /42\.0%/);
    await choose("cell", "1");
    await choose("visitKey", "glucose");
    const visits = await download("#visitsCsv");
    assert.match(visits, /glucose_g_L/);
    assert.match(visits, /specific_growth_per_h/);
    assert.match(visits, /culture_hour/);
    if (name === "Ambr 250") assert.match(visits, /source_compartment_id/);
    assert(await page.locator("#cultureExposure svg[role=group]").isVisible());
    assert(
      visits
        .trim()
        .split("\n")
        .slice(1)
        .every((l) => l.startsWith("1,")),
    );
    await choose("cell", "all");
    await show("Cell kinetics");
    await byId("sample").press("Home");
    assert.match(await byId("view").innerText(), /Culture at 0 h/);
    await byId("sample").press("End");
    await choose("kineticKey", "glucose");
    await choose("units", "scaled");
    await choose("kineticKey", "vcd");
    await show("Overview");
    await choose("variable", "growth_h");
    await choose("variable", "titer");
    await choose("variable", "do");
    await byId("limit").fill("10");
    await show("Cell exposure");
  }
  assert.equal(tested, 9);
  await press("Ambr 250");
  assert.equal(await byId("tab-2").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("[data-time][aria-pressed=true]").textContent(), "120 s");
  await press("80 s");
  await press("UniVessel");
  assert.equal(await page.locator("[data-time][aria-pressed=true]").textContent(), "80 s");
  for (const width of [360, 768, 1024]) {
    await page.setViewportSize({ width, height: 850 });
    for (const name of tabs) {
      await show(name);
      await assertLayout(name + " at " + width);
    }
  }
  console.log(
    "Verified nine cases, all six tabs, common variables, data exports, keyboard controls and responsive widths.",
  );
}
