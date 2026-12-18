# CHOMatrix

[Open CHOMatrix](https://satchit4.github.io/CHOMatrix/) · [Published cases](docs/data/manifest.json)

CHOMatrix displays simulations of CHO cultures in three bioreactors. GitHub Pages serves the interface and the [processed results](docs/data/results.json.gz). No sign-in, installation, local model files or running research computer are needed. The results are public and downloadable.

The original NIIMBL interface was developed by Alexa Q. Xiang and Ashley Torralba at The Ohio State University.

## Choose a reactor and time

| Reactor | Loop residence | Spatial model |
| --- | --- | --- |
| UniVessel | 70, 80, 90 or 120 s | 50 tank compartments and 50 loop stages. Changing the loop time changes the pump rate. |
| Ambr 250 | 70, 80, 90 or 120 s | 50 mapped compartments from 536 grid cells, plus 50 loop stages. The nominal 5 L study uses Ambr as a flow proxy. The modeled volume differs from a physical 250 mL fill. |
| Xcellerex 2000 | No external loop | 50 compartments from the 38 s sparging field, with the original exchange and transfer coefficients. |

The app opens at 336 h for UniVessel with an 80 s loop. Move the time slider anywhere from inoculation to day 14 in three-hour increments. Changing reactors preserves the time, active analysis and last applicable loop residence. Each of the nine cases has its own simulated culture trajectory.

## Six views

- **Overview** shows sections of the wet CFD grid at the selected time. Move through occupied planes with the section sliders. Select a region or focus a map and use the arrow keys and Enter to inspect it. The histogram weights mapped compartments by liquid volume. The low-DO readout uses the original grid and counts values strictly below the cutoff. Dissolved oxygen (DO) is percent air saturation.
- **Cell kinetics** plots the population trajectory and marks the selected time. Points are digitized observations used in fitting. The normalized overlay divides chemical concentrations by their fitted scales. Glutamine is an unmeasured prediction. The experiment reported glutamate. The feed profile is inferred.
- **Cell exposure** shows the 14-day oxygen history of the population and short examples of individual cell visits at the selected culture time. The visit table reports elapsed time, concentrations and available positions. The low-DO cutoff is shared with Overview. Changing it affects the display only.
- **Compare** overlays two 14-day trajectories, compares their liquid-volume distributions at the same time and lists all nine cases. Compartment IDs refer to positions within each mesh.
- **Glycosylation** accepts a measured CSV for the selected case. Times must increase and percentages must total 100 ± 0.5 per row. The file stays in the browser session. The kinetics model does not predict glycoforms.
- **Export** provides tank and visit CSV files at the selected time, the full kinetics series, inferred feed and study observations. The JSON summary includes fitted parameters, assumptions, units and project-relative source paths. **Print / PDF** prints the active view.

```csv
time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct
```

## How to read the Ambr map

All three tanks show 50 compartments. [ambr-map.js](docs/ambr-map.js) groups Ambr’s 536 grid cells with the same volume-weighted Ward method used for UniVessel. Only regions sharing a face can merge. Position, speed and gas transfer have equal weight, with gas fraction and kLa sharing the transfer term. The same 50 regions apply across all four loop settings and all culture times.

The plan and elevation views use a 24 × 24 × 30 mask of the retained tank. A position is occupied if it contains an OpenFOAM cell centre with liquid fraction at least 0.25 and speed at least 0.00001 m/s inside a retained model cell. The finer mask defines the outline only. The 536 model volumes determine all weights.

- The map, table and comparison curves use regional means and summed volumes. Averaging can narrow the displayed range. The ODE, low-DO cutoff and particle exposures still use the original grid.
- **Export → Original grid CSV** links each `source_compartment_id` to a map `compartment_id`. The visits CSV links the same IDs and retains the original concentrations, times and coordinates. PFR stage IDs stay separate.
- In the mapped tank CSV, `below_cutoff` refers to the regional mean. Sum `volume_below_cutoff_L` for the exact low-DO volume calculated from the underlying cells.

## How local oxygen enters the 14-day calculation

[kinetics.js](docs/kinetics.js) uses the Novo v2 equations from `src/standalone/solve_novo_v2.py` and one fitted parameter set for all reactors. The nine differential states are the three cell populations, glucose, lactate, glutamine, antibody, ammonia and exposure memory. The oxygen input is determined by a spatial balance. Each culture starts from the same fitted initial conditions at zero hours.

1. At each intermediate stage of the fourth-order Runge–Kutta integrator (step 1/16 h), [transport.js](docs/transport.js) recalculates quasi-steady DO in every tank compartment and loop stage from the current population density, liquid volume, exchange, transfer and oxygen uptake. Uptake is limited near oxygen depletion.
2. [culture.js](docs/culture.js) weights local oxygen response by expected cell residence. In the balanced flow network the arrival rate times mean dwell time is proportional to liquid volume. The model assumes a well-mixed cell population on the culture timescale. It evaluates the nonlinear oxygen term for each location **before** averaging. The displayed mean exposure alone cannot determine the growth rate.
3. Oxygen stress accumulates across all occupied regions. In loop cases the current loop profile also sets the dose per pass for the fitted inhibition term. Xcellerex has zero loop passes. The updated cell state determines oxygen demand at the next integration stage.
4. The build saves 113 profiles and spatial fields per case, from 0 through 336 h. The map reconstructs local cell and metabolite deviations around the evolving population state using first-order corrections for local growth and tank feeding. Those deviations are spatial estimates. They do not add separate compartment-specific cell populations to the ODE.

**Interpretation.** CFD flow patterns and transfer coefficients remain fixed. UniVessel and Ambr use ideal control of the tank mean at 40% air saturation. The calculated oxygen supply can exceed air equilibrium. Actual delivery requires independent verification. The external loop can experience much lower concentrations. Xcellerex uses native gas transfer without an imposed tank mean, with feed and withdrawal scaled to preserve the reference fractional dilution at constant volume.

[exposure.js](docs/exposure.js) reuses three short paths per case to illustrate local conditions at the selected culture time. The UniVessel 80 s check compares 1,862 visits against the source coordinates and times. Ambr tracks stop at the first loop exit or 120 s. Xcellerex paths cover 120 s. These examples cannot establish 14-day, single-cell histories. Population exposure uses the full network.

## Numerical checks and source data

[study.js](docs/study.js) uses the original day-5 exports for geometry and regression checks only. The historical bulk fit is checked against 565 supplied points. [ambr.js](docs/ambr.js) reconstructs symmetric exchanges from adjacent velocities and wet areas. Source tests check oxygen balances against 20 Ambr snapshots. The published cases contain static geometry and flow information in `rows` and `pfr`, population histories in `culture.profile` and corresponding spatial data in `culture.frames`. `ChoCulture.at(caseData, index)` reconstructs a complete case at any saved time. Pass that case and the dataset’s `ambrMap` to `ChoAmbrMap.display` to reproduce the interface. The separate `ref` section holds calibration observations and regression data.

The numerical checks include all 1,017 published time points, residence-weighted growth, oxygen balances and consistency of spatial averages with the ODE states. They establish implementation consistency. Independent measurements would be needed to validate these reactor-specific predictions.

## Maintaining the published data

The public site uses `docs/` on `main`. Raw CFD exports, absolute paths and full solver manifests stay outside the repository. Run the following commands from the checkout with the source project's `Final` folder available. To reproduce the Ambr outline, include the ASCII OpenFOAM fields `C`, `U` and `alpha.water` from `data/AMBR250/Case1/5/` inside `Final`. Only processed geometry and region membership are added to the public dataset. The reader regression checks the full source archive separately from the nine displayed cases.

```sh
node tests/real-data.mjs /path/to/Final
node tests/exposure.mjs /path/to/Final
node tests/loop.mjs /path/to/Final
node tests/ambr.mjs /path/to/Final
node tests/transport.mjs /path/to/Final
node build.mjs --shared /path/to/Final
node --test tests/{readers,kinetics,loop,exposure,ambr,ambr-map,transport,culture,shared}.mjs
```

Review `docs/data/manifest.json` and the processed dataset before publishing an update. The browser checks the SHA-256 digest of the uncompressed JSON before opening it. New simulations become visible after a reviewed build is pushed to the publishing branch. The optional [browser checks](tests/browser.mjs) accept a Playwright page opened at the preview or live URL.

To make a portable HTML copy with the same nine cases, run `node build.mjs /path/to/Final`. The optional Streamlit entry point is `streamlit run app.py`. The shared web app runs independently of Streamlit.

## Interface references

The layout uses persistent reactor controls and one shared analysis bar. The compartment sections take priority over summary statistics. Labels, units and the histogram key sit next to their data. See [Memorisely on visual hierarchy](https://www.memorisely.com/blog/how-to-stop-ai-slop-in-your-ui), [Datawrapper on chart text](https://www.datawrapper.de/blog/text-in-data-visualizations) and [GOV.UK on tabs](https://design-system.service.gov.uk/components/tabs/).
