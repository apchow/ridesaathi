# Real phone motion recordings

`python -m ridesaathi.crash.real_check` downloads these files into `data/real/raw/` (git-ignored, about
290 MB, takes about 10 s). It converts them to our CSV format in `data/real/raw/converted/`, which you
can also feed to `python -m ridesaathi.crash.classify_csv`. **Nothing here is committed or
redistributed.** Every file comes from `raw.githubusercontent.com` at a pinned commit (listed in
`ridesaathi/crash/real_check.py`).

**One derived file is committed and used in training:** `no_crash_windows_indonesia.csv` holds 376 rows of
model features (nine numbers per hit, plus the early-check versions, session and road label) computed from
the `budidarma_moto` rides. It holds no raw samples, GPS or timestamps beyond the hit time in seconds. The
crash model v3 learns from these rows as real non-crash examples; Poland and the car drives stay
test-only. `python -m ridesaathi.crash.real_check --write-negatives` rebuilds it.

| id | What | Vehicle | Size | Licence | Cite |
|---|---|---|---|---|---|
| `budidarma_moto` | [s-budidarma/dataset-smarphone-sensor-segmentation-for-road-surface-monitoring](https://github.com/s-budidarma/dataset-smarphone-sensor-segmentation-for-road-surface-monitoring): 4 phones carried at once on one motorcycle in Malang, Indonesia, about 50 Hz, GPS, road labels (pothole, speed bump, rough, flat) | motorcycle | 215 MB | **No licence file.** The README asks users to cite the paper. We do not redistribute the recordings; derived features are used in training (see above). | Setiawan, Kovacs, Serdült, Kryssanov (2022), Procedia Computer Science 204:346-353, doi:10.1016/j.procs.2022.08.042 |
| `witulska` | [witulska/vibration-changepoint-dataset](https://github.com/witulska/vibration-changepoint-dataset): Physics Toolbox recordings of a motorbike (3) and a car (2) on asphalt and cobblestone, Poland | motorbike, car | 9 MB | CC BY 4.0 | Witulska & Wyłomańska, Mathematica Applicanda 50(1) 2022, doi:10.14708/ma.v50i1.7155 + dataset v1.0.0 |
| `warstad11` | [warstad11/pothole](https://github.com/warstad11/pothole) `dataset/`: 6 drives, iPhone on the windshield, Austin, Texas | car | 24 MB | CC BY-NC 4.0 (+ TERMS.md) | Stading (2026), Pothole Detection Lab, Zenodo 10.5281/zenodo.22071639 |
| `comma2k19` | [commaai/comma2k19](https://github.com/commaai/comma2k19) Example_1: one 1-minute segment, EON phone hardware, highway | car | 0.5 MB | MIT | Schafer et al. (2018), arXiv:1812.05752 |
| `jair_jr` | [jair-jr/driverBehaviorDataset](https://github.com/jair-jr/driverBehaviorDataset): 4 trips with a windshield-mounted phone, aggressive manoeuvres, Brazil | car | 29 MB | **No licence file.** It is the data of an open-access PLOS ONE paper. Used for the check only. | Ferreira Júnior et al. (2017), PLOS ONE 12(4):e0174959 |

Run `--licensed-only` to skip the two sources that have no licence file. Before any publication beyond the
hackathon, ask the `budidarma_moto` authors for an explicit licence, since v3 trains on features from
their rides. Without one, drop the CSV and retrain (`train(real_negatives=False)` gives v2).

Unit mapping, gravity handling and placement details: `docs/real_data_check.md`.
