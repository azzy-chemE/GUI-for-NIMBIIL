# The CHOMatrix

NIIMBL bioreactor analysis for CHO compartment models. The original Streamlit interface was developed by Alexa Q. Xiang and Ashley Torralba at The Ohio State University.

## [Open the shared app](https://satchit4.github.io/CHOMatrix/)

The app loads all 41 saved cases from GitHub Pages. No installation, local folder, login or running research computer is required. Choose a bioreactor and a saved condition. The initial view shows the UniVessel day-5 CFD-field partition.

| Reactor | Cases |
| --- | ---: |
| UniVessel | 5 |
| Ambr 250 | 25 |
| Xcellerex 2000 | 11 |

The [published data](docs/data/results.json.gz) contain the normalized case records, grid memberships, study references and exchange network used by the GUI. **These results are public and downloadable.** Original CFD exports, private project directories and full solver manifests are excluded. The [manifest](docs/data/manifest.json) records the counts and SHA-256 of the uncompressed JSON. The browser checks the download before displaying the results.

## Select a case

| System | Saved results under `Final/outputs/` | Interpretation |
| --- | --- | --- |
| UniVessel | `univessel/day_*/n_*/<condition>/` | Spatial and CFD-field partitions of a stirred tank with an external plug-flow loop. A separate integrated day-5 endpoint uses its matching geometry. |
| Ambr 250 | `constant_our_snapshots/day_*/<condition>/` | Historical OpenFOAM geometry proxy for the nominal 5 L study. The bypass reference has no PFR. |
| Xcellerex 2000 | `xcellerex2000/day_*/` and `day_*_count_sweep*/n_*/` | Tank-only culture snapshots on the five-minute CFD field, including refinement studies. |
| Xcellerex 2000 | `xcellerex2000/sparging_38s/gas_fraction_n50/` | A separate fixed flow field. Includes cell-free transfer, cell-loading comparisons and target kLa studies. |

**Overview** displays actual compartment sections in metres. The depth controls select occupied planes. Missing membership data falls back to labeled centroid projections. Each color scale spans the selected run. The tank mean is weighted by modeled liquid volume. Low-DO volume uses a strict less-than cutoff. Dissolved oxygen is expressed as percent air saturation and can exceed 100%. The reported speed is the magnitude of the compartment-mean velocity vector.

**PFR profile** follows loop residence time. Sensor markers are model predictions. **Cell exposure** distinguishes completed and censored passes from the 120 s visit histories. The UniVessel visit table includes only PFR entrants. **Compare** verifies matching visit times and compartment IDs before overlaying Xcellerex cell histories. Different meshes are compared by summary statistics, axial profiles or cumulative liquid-volume distributions.

**Cell kinetics** uses `inputs/day5_reference/trajectories.csv` and its fitted configuration. These trajectories supply bulk constraints to the snapshots. They are shared across geometries. The separate ODE result is an integrated endpoint. Figure 4 data come from `data/raw/anana_figure4_six_states.csv`. VCD has absolute units. Choose **Normalized overlay** for chemicals with fitted scales. Glutamine is unmeasured and is kept separate from glutamate. Feed concentrations are inferred. The Figure 2 analytical oxygen fit and leave-one-residence-out scores come from `outputs/constant_our_calibration/`. Fit agreement does not establish independent validation of the CFD model.

**Glycosylation** accepts measured CSVs for a selected case. Use increasing hours and percentages totaling 100 ± 0.5 per row. No glycan trajectory is generated from the culture model. The import is held in the browser session.

```csv
time_hr,G0F_pct,G1F_pct,G2F_pct,Man5_pct,Other_pct
```

**Export** provides the case’s inputs, result filenames, solver command, full-precision CSV tables, JSON summary and printable report. Choose **Print / PDF** on a plot tab to save that view through the browser print dialog.

## New calculations

In the optional offline version, **Prepare model run** generates a command for the existing project under `Final`. It identifies the expected output directory and lets you open an existing match. Check the destination before running a command because the solver may overwrite that condition. The original solver code, dependencies and CFD inputs are required only for regenerating results.

| Model entry point in `Final/` | Source field |
| --- | --- |
| `run_day5.py` with `src/compartment_model/o2_compartment_model.py` | `data/Univessel` or `data/AMBR250/Case1` |
| `run_univessel_day5_ode.py` and `plot_univessel_field_aware_counts.mjs --cell-exposure-csv` | Day-5 UniVessel CFD-field partition |
| `run_xcellerex.py` | `../data/XL2000/VoFAfterSparging5Minutes` |
| `run_xdr2000_oxygen.mjs`, `run_xdr2000_cell_free.mjs`, `run_xdr2000_target_kla.mjs` | `../data/XL2000/38SecondsSparging_XDR2000` |

**Oxygen sensitivity** solves a steady oxygen balance in the browser for the 38 s Xcellerex network. It holds the saved liquid volumes and directed exchange rates fixed, scales each local kLa by the ratio of target to baseline mean, and applies the saved availability-limited oxygen uptake. The calculation changes neither CFD nor fitted culture kinetics. The user controls cover 0–20 million cells/mL and mean kLa from 2 h⁻¹ to the saved baseline. The bounds are interface limits. Their experimental validity has not been established.

The calculation checks the exchange balance, saturation and uptake constants and reproduces the available steady compartment fields before the controls appear. A disagreement above 0.00001 percentage points disables sensitivity. The cell-free map is a transient snapshot and is excluded from that steady comparison. Scenario CSVs are labeled separately from stored cases.

## Maintainer workflow

The hosted site uses the files in `docs/` directly. To update the public dataset, run the checks against the private model project, then build and review the two files in `docs/data/` before pushing. No GitHub job needs access to the original project or its raw inputs.

```sh
node --test tests/readers.mjs tests/shared.mjs
node tests/real-data.mjs /path/to/Final
node build.mjs --shared /path/to/Final
node --test tests/shared.mjs
```

The integration check covers geometry, status flags, matching physical units, the ODE endpoint, bypass logic, paired visits, the large mesh and the oxygen balance. Failure tests alter in-memory copies only. The shared build rejects import warnings and checks for common sensitive path and credential patterns. Always review new data for permission to publish.

### Optional offline use

Open `docs/index.html` from disk and select a private `Final` folder, or use `node build.mjs /path/to/Final` to create the ignored portable file `CHOMatrix.local.html`. A folder selected on disk stays in that session. Only an explicit shared build followed by a Git push can change the published data.

### Optional Streamlit entry point

```sh
python3 -m pip install -r requirements.txt
streamlit run app.py
```

Streamlit loads the repository dataset by default. Use `CHOMATRIX_LOCAL_DATA=1 streamlit run app.py` for a private portable build. The hosted version runs independently of Streamlit.
