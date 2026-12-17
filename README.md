# CHOMatrix

[Open CHOMatrix](https://satchit4.github.io/CHOMatrix/) · [Published cases](docs/data/manifest.json)

CHOMatrix displays simulations of CHO cultures in three bioreactors. GitHub Pages serves the interface and the [processed results](docs/data/results.json.gz). No sign-in, installation, local model files or running research computer are needed. The results are public and downloadable.

The original NIIMBL interface was developed by Alexa Q. Xiang and Ashley Torralba at The Ohio State University.

## Choose a reactor

| Reactor | Loop residence | Spatial model |
| --- | --- | --- |
| UniVessel | 70, 80, 90 or 120 s | Calculated steady fields on the 50-compartment CFD partition. The 80 s solution is checked against the original export. |
| Ambr 250 | 70, 80, 90 or 120 s | Saved 536-compartment solutions from the nominal 5 L study. The Ambr geometry is a flow proxy. The modeled volume does not describe a physical 250 mL fill. |
| Xcellerex 2000 | No external loop | Calculated steady fields on the 50-compartment, 38 s sparging snapshot at its native transfer coefficients. |

The spatial calculations use a common 120 h culture state. Changing reactors preserves the active analysis and the last loop residence. The default view is UniVessel at 80 s. No other culture days, mesh choices, density sweeps or kLa adjustments appear in the case selector. The full culture trajectory remains available in Cell kinetics.

## Six views

- **Overview** shows vertical and horizontal sections of the wet CFD grid. Use the depth sliders to move through occupied planes. Select a region or focus a map and use the arrow keys and Enter to inspect it. Each case uses its own color range. The histogram uses the same scale and weights each compartment by liquid volume. DO is percent air saturation. The cutoff counts values strictly below it.
- **Cell kinetics** calculates the bulk culture over 14 days. The guide marks the time used for the spatial calculation. Points are digitized reference study data used in fitting. The normalized overlay divides chemical concentrations by their fitted scales. Glutamine is an unmeasured prediction. The experiment reported glutamate. The feed profile is inferred.
- **Cell exposure** overlays three simulated paths or isolates one. Each path samples stationary compartment concentrations. Residence times include repeat visits. Mean DO is time-weighted. The low-DO threshold is shared with Overview. The visits CSV includes concentrations and the available position or axial fraction for each interval.
- **Compare** plots cumulative liquid-volume distributions on one scale and lists all nine cases. Different meshes have different compartment IDs. The comparison uses distributions, without assuming that matching IDs are the same location.
- **Glycosylation** accepts a measured CSV for the selected case. Times must increase and percentages must total 100 ± 0.5 per row. The file stays in the current browser session. No glycoform trajectory is inferred from the kinetic model.
- **Export** provides the tank, visits, kinetics, inferred feed and study observations as CSV files. The JSON summary contains fitted parameters, model assumptions, units and source paths relative to the research project. **Print / PDF** prints the active view.

```csv
time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct
```

## What the calculations mean

[kinetics.js](docs/kinetics.js) implements the ten-state balance in `src/standalone/solve_novo_v2.py` with the shared fitted parameter set. The model uses a fixed 40% oxygen setpoint in the bulk culture, three cell phenotypes, glucose, lactate, glutamine, antibody, ammonia and a loop-exposure memory state. The reference study supplies the exposure dose via its oxygen observations. The browser calculates this trajectory for the active condition. An RK4 integration at 1/16 h reproduces the 565 supplied reference time points to within 0.00001 in each reported concentration unit.

The two loop vessels share a bulk trajectory for a given residence time. Flow fields determine local gradients. The Xcellerex bulk calculation uses the zero-pass reference and has no loop dose. The culture fit supplies the cell and metabolite means for the spatial calculation. Spatial oxygen does not feed back into the 14-day fit. The observations are calibration inputs and cannot independently validate transfer to another vessel.

[study.js](docs/study.js) assembles the nine cases for publication. [loop.js](docs/loop.js) checks the fitted constants and operating conditions, then solves the stationary compartment balances using the shared local rates.

- UniVessel retains the CFD exchange frequencies of the 80 s reference and recomputes circulation, loop transport, culture states and oxygen on the pump route for each residence. Each of the 50 loop stages uses the selected circulation. The 80 s regression checks all tank and loop concentrations. The three other times are model projections.
- The Ambr exports lack the complete exchange matrices needed to rebuild the tank. The app uses the four saved fields and checks that kinetic constants, feed, saturation, oxygen uptake and culture anchors agree with the common model.
- Xcellerex uses a fixed exchange network, the original gas transfer field and the same specific oxygen uptake. Feed scales with tank volume to preserve fractional dilution. Local oxygen follows the steady transfer and uptake balance without imposing the 40% bulk setpoint on the map. The 38 s timestamp identifies one CFD field. It does not represent the length of the cell traces.

[exposure.js](docs/exposure.js) follows UniVessel cells 1, 2 and 4 from the same release sites for each loop flow. The 80 s test compares all 1,862 visits against the original paths. The first three Ambr tracks stop at the earlier of 120 s and their first loop exit. The three Xcellerex paths cover 120 s and sample the recalculated fields. These small samples illustrate individual cell histories. They cannot establish population exposure frequencies.

## Maintaining the published data

The public site uses `docs/` on `feature/bioreactor-results`. Raw CFD exports, absolute paths and full solver manifests stay outside the repository. Run the following commands from the checkout with the source project's `Final` folder available. The reader regression checks the full source archive separately from the nine displayed cases.

```sh
node tests/real-data.mjs /path/to/Final
node tests/exposure.mjs /path/to/Final
node tests/loop.mjs /path/to/Final
node build.mjs --shared /path/to/Final
node --test tests/readers.mjs tests/kinetics.mjs tests/loop.mjs tests/exposure.mjs tests/shared.mjs
```

Review `docs/data/manifest.json` and the processed dataset before publishing an update. The browser checks the SHA-256 digest of the uncompressed JSON before opening it. New simulations become visible after a reviewed build is pushed to the publishing branch. The optional [browser checks](tests/browser.mjs) accept a Playwright page opened at the preview or live URL.

To make a portable HTML copy with the same nine cases, run `node build.mjs /path/to/Final`. The optional Streamlit entry point is `streamlit run app.py`. The shared web app runs independently of Streamlit.

## Interface references

The layout uses persistent reactor controls and one shared analysis bar. The compartment sections take priority over summary statistics. Labels, units and the histogram key sit next to their data. See [Memorisely on visual hierarchy](https://www.memorisely.com/blog/how-to-stop-ai-slop-in-your-ui), [Datawrapper on chart text](https://www.datawrapper.de/blog/text-in-data-visualizations) and [GOV.UK on tabs](https://design-system.service.gov.uk/components/tabs/).
