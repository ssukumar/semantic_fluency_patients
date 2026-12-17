# Handoff: Semantic Fluency Scoring Extraction & Cohort Word-Count Validation

**Last Updated**: 2026-12-11 00:50  
**Status**: Done

## Goal
1. Maintain `../semantic-fluency-scoring` as the standalone package imported by `semantic_fluency_patients`'s live WebSocket server (`python_scripts/auto_scorer.py`).
2. Compare automated vs. human-transcribed correct word counts and lemmatized word overlap across **Older Controls (`ctrl*`)** and **SCA Patients (`sca*`)** in `/Users/shruthi/Documents/Postdoc/semantic_foraging_patients` using per-trial human CSVs inside `textgrids/<subj>/` (Part 1: `ctrl01` vs. `sca001`; Part 2: all 13 controls vs. 19 patients), before expanding to speech onset/offset timestamp validation.

## Completed
- **Standalone package extraction & live server wiring**:
  - `python_scripts/auto_scorer.py` imports `semantic_fluency_scoring.scoring_engine` via editable install in `venv_scorer` (verified `auto_scorer OK`).
  - Installed `pandas`, `matplotlib`, `ipykernel`, `nbclient`, `nbformat` into `venv_scorer` and added `matplotlib>=3.8` to `../semantic-fluency-scoring/pyproject.toml`.
- **Cohort Validation Module & Unit Tests**:
  - `../semantic-fluency-scoring/src/semantic_fluency_scoring/validation_basic.py` — extracts human ground truth from `<cohort_dir>/textgrids/<subj>/<subj>-<CATEGORY>.csv` (excluding `*_error.csv`, filtering strictly by `ctrl*` vs. `sca*`, preserving genuine 0-word trials with `rel_diff_pct=NaN`), caches per-trial MLX runs atomically in `outputs/basic_count_cache/`, and computes trial/subject/cohort statistics.
  - `../semantic-fluency-scoring/tests/test_validation_basic.py` — 5 unit tests covering normalization, TextGrid reading, `textgrids/*.csv` hygiene, cache refresh, and cohort stats.
  - **Verified `13/13` unit tests pass**: `./venv_scorer/bin/python -m unittest discover -s ../semantic-fluency-scoring/tests -v` -> `13` passed (`OK`).
  - **Verified zero-PHI `git -C ../semantic-fluency-scoring status --short`**: zero audio, cache, CSV, or `outputs/` files tracked or untracked.
- **Full 518-Trial Batch & Executed Notebook**:
  - Cached **518 / 518** audio-paired trials (`older_control`: 13 subjects, 229 trials, 4,596 human words; `patient`: 19 subjects, 289 trials, 4,529 human words) in `../semantic-fluency-scoring/outputs/basic_count_cache/`.
  - Executed `../semantic-fluency-scoring/notebooks/cohort_count_validation.ipynb` in-place via `nbclient` (`12` cells, zero errors) and exported `outputs/basic_count_validation/{trial_metrics.csv,subject_metrics.csv,cohort_summary.json,fig1_pilot_ctrl01_vs_sca001.png,fig2_cohort_comparison.png}`.
- **Observed Results (Automated vs. `textgrids/<subj>/*.csv`)**:
  - **Part 1 (`ctrl01` vs. `sca001`)**:
    - `ctrl01` (41 categories, 406 human vs. 301 auto words): `r=0.895`, `MAE=2.61`, `mean_signed_diff=-2.56` (`-26.3%` mean rel diff), `precision=0.897`, `recall=0.660`, `F1=0.745`.
    - `sca001` (30 categories, 191 human vs. 134 auto words): `r=0.834`, `MAE=2.03`, `mean_signed_diff=-1.90` (`-28.4%` mean rel diff), `precision=0.891`, `recall=0.659`, `F1=0.737`.
  - **Part 2 (13 Older Controls / 229 trials vs. 19 SCA Patients / 289 trials)**:
    - **Older Controls**: `total_human=4,596`, `total_auto=3,105`, `trial_r=0.933`, `trial_ICC(2,1)=0.802`, `subject_signed_bias=-8.60` (`-30.28%` rel bias, Wilcoxon `p=0.00024`), `precision=0.874`, `recall=0.605`, `F1=0.699`.
    - **SCA Patients**: `total_human=4,529`, `total_auto=2,613`, `trial_r=0.906`, `trial_ICC(2,1)=0.642`, `subject_signed_bias=-7.76` (`-38.98%` rel bias, Wilcoxon `p=0.00013`), `precision=0.860`, `recall=0.533`, `F1=0.638`.
    - **Between-Cohort Dysarthria Bias Tests (Subject-Level)**:
      - Relative count bias (`%`): **$-8.70$ percentage points worse** in patients (`-38.98%` vs `-30.28%`, Mann-Whitney `p=0.0141`, Cliff's $\delta = 0.522$, Welch's `p=0.0128`).
      - Lemmatized Word Recall: **$-0.071$ lower** in patients (`0.533` vs `0.605`, Mann-Whitney `p=0.0287`, Cliff's $\delta = 0.466$).
      - Lemmatized Word F1: **$-0.061$ lower** in patients (`0.638` vs `0.699`, Mann-Whitney `p=0.0383`, Cliff's $\delta = 0.441$).
      - Word Precision showed no cohort difference (`0.860` vs `0.874`, `p=0.759`), showing dysarthria drives **under-transcription (missed words)** rather than false-positive hallucinations.

## Next Steps
1. Review the executed notebook (`../semantic-fluency-scoring/notebooks/cohort_count_validation.ipynb`) and generated plots (`outputs/basic_count_validation/fig1_pilot_ctrl01_vs_sca001.png`, `fig2_cohort_comparison.png`).
2. Proceed to the full speech onset/offset timestamp validation pipeline (`word_timestamps=True` in `live_vad_wordts` vs. `offline_full_whisper` vs. `oracle_judge`, IRT fidelity, 4-way FN attribution separating `vad_miss` vs. `asr_drop` vs. `asr_substitution` vs. `judge_false_reject`, and 4-tier Praat TextGrid diagnostics) to pinpoint where those missed patient words are being lost and measure speech onset/offset timing errors.

## Key Decisions & Context
- **Option A**: `semantic_fluency_patients` and live `scoring_engine.py` defaults remain frozen for live experiment data collection.
- **Zero-PHI Policy**: `outputs/` in `../semantic-fluency-scoring` is gitignored; all outputs contain only de-identified codes, category names, counts, and metrics.

## Relevant Files
- `/Users/shruthi/Documents/Postdoc/experiment_folders/semantic-fluency-scoring/src/semantic_fluency_scoring/validation_basic.py`
- `/Users/shruthi/Documents/Postdoc/experiment_folders/semantic-fluency-scoring/tests/test_validation_basic.py`
- `/Users/shruthi/Documents/Postdoc/experiment_folders/semantic-fluency-scoring/notebooks/cohort_count_validation.ipynb`
- `/Users/shruthi/Documents/Postdoc/experiment_folders/semantic-fluency-scoring/outputs/basic_count_validation/cohort_summary.json`
- `/Users/shruthi/Documents/Postdoc/experiment_folders/semantic-fluency-scoring/outputs/basic_count_validation/subject_metrics.csv`

## Blockers / Open Questions
- None.
