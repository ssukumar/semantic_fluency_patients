# Semantic Fluency (Foraging) Experiment — Patients

A browser-based verbal semantic foraging experiment hosted on Firebase. The application includes authorized researcher sign-in, consent presentation, task instructions, a PATA speech-rate test, practice trials, two 15-minute category foraging blocks with counterbalanced travel delays, real-time audio and transcript capture, and multi-layered local and cloud data saving.

- **Live Experiment**: https://semantic-fluency-patients.web.app
- **GitHub Repository**: https://github.com/ssukumar/semantic_fluency_patients
- **Browser Requirement**: **Google Chrome only** (required for the File System Access API direct-to-disk backup, `MediaRecorder`, and the Web Speech API).

---

## Running the Experiment for Patients

1. **[LAUNCH]** Open https://semantic-fluency-patients.web.app in **Google Chrome (only)** on the testing computer. Sign in using one of the authorized Firebase Email/Password researcher logins (contact Shruthi if you do not have credentials).
2. **[CONSENT]** Have the participant read the on-screen consent form and explicitly ask whether they are okay with doing the experiment. Keep a **physical copy** on hand as a backup for patients.
3. **[INSTRUCTIONS — NAVIGATION]** Walk through the instruction pages (`The Task`, `Scoring Rules`, `Game Goal & Structure`, `Example Screenshots`). The participant can click **Next** to advance, or the experimenter can use an external mouse to guide them if they have difficulty.
4. **[INSTRUCTIONS — KEY POINTS TO EMPHASIZE]** Walk the participant through the instructions and make sure to emphasize the following:
   - You can leave a category anytime you want.
   - If you feel stuck in a particular category, feel free to move on (press `Enter`).
   - Maintain attention to the game throughout, including during "waiting periods" (travel delays). Refrain from speaking outside of doing the task; however, do not hesitate to ask any questions.
5. **[QUESTIONNAIRE & COUNTERBALANCING]** Fill out the **Basic Information** form and select a condition file counterbalancing travel conditions. **Alternate between `order1` and `order2` for every successive participant**:
   - `order1` ([`public/tgt_files/category_order_from_pilot1.json`](public/tgt_files/category_order_from_pilot1.json)): Block 1 = 10 s travel delay, Block 2 = 30 s travel delay.
   - `order2` ([`public/tgt_files/category_order_from_pilot2.json`](public/tgt_files/category_order_from_pilot2.json)): Block 1 = 30 s travel delay, Block 2 = 10 s travel delay.
6. **[DATA SAVING]** After clicking **Begin Experiment**, Chrome will prompt you to grant access for local data saving (via the File System Access API).
   - Navigate to the participant's folder inside `Documents/Experiment/local_patient_data` (e.g., `sca001`) and provide read/write access.
   - **Important**: Ensure that the **Patient Name/ID** field and the **selected folder name** are identical.
   - Click **Allow** when Chrome prompts for microphone permission at the start of recording.
7. **[TASK PHASES]** Once started, the experiment proceeds through three phases:
   - **PATA Rate Test**: 2 trials × 10 seconds ("repeat `PATA` as quickly as possible"). Audio is recorded and saved as `pata-trial-1` and `pata-trial-2`. Press `Space` to start and advance between trials.
   - **Practice Phase**: Up to 4 practice categories (`TREES`, `COUNTRIES`, `TYPES OF PIE`, `CITIES`) sharing a 5-minute time budget with a 3 s travel delay between categories. Practice scores and time do not count toward the main task.
   - **Main Task**: 2 blocks × 15 minutes each with a break in between (drawn from 48 categories). Press `Space` to begin each block, and press `Enter` whenever the participant wants to switch to a new category.
8. **[SCORING]**
   - **Manual Scoring (Default)**: When a category begins, press the `1` number key for every valid recall to add `+1` to the participant's score. **Only penalize (do not award a point) for**:
     - Repeated words within a category.
     - Variations of the same item (e.g., `"leaf"` and `"foliage"`, `"iphone1"` and `"iPhone2"` for tech, or singular/plural like `"apple"` / `"apples"`).
     - Words merely **associated with** the superordinate category rather than **belonging to** it (e.g., for `TREES`, `"Sequoia"` or `"apple tree"` are valid; `"leaves"` or `"trunk"` are not).
   - **Optional Local Real-Time Auto-Scoring**: An optional local WebSocket auto-scorer ([`start_auto_scorer.sh`](start_auto_scorer.sh), `ws://localhost:5002`, Apple Silicon / MLX) is also supported. When active, a compact bottom-left HUD shows `AUTO` / `MANUAL` status and mic activity (with no word-level display). Press `Ctrl+Shift+M` (or click the HUD badge) at any time to toggle `MANUAL` override; if the auto-scorer is offline or disconnects, the app seamlessly falls back to manual `1`-key scoring.

---

## Keyboard Controls Quick Reference

| Key | Action |
|---|---|
| `Space` | Advance through PATA trials, start practice trials, and start Block 1 / Block 2 |
| `Enter` | Switch to the next category during practice or main blocks |
| `1` | Award `+1` point for a valid verbal recall (manual scoring) |
| `Ctrl+Shift+M` | Toggle `AUTO` / `MANUAL` scoring override (when the auto-scorer HUD is active) |

---

## Running the Local Version

The hosted experiment link should work on its own. However, if it does not, you can run the experiment locally on the Ivry Lab testing computer (where the GitHub repository and Firebase CLI are already installed). Data is still sent to Firebase immediately and also stored locally.

1. Open a terminal and navigate to the repository, then launch Firebase Hosting locally:
   ```bash
   cd Documents/Experiment/semantic_fluency_patients
   firebase serve
   ```
2. Wait for confirmation in the terminal that `http://localhost:5000` is ready, then open `http://localhost:5000` in **Google Chrome only**. Sign in with an authorized researcher login if prompted; you will land on the consent form.
3. Follow steps 2–8 from **Running the Experiment for Patients** above.

### Optional Local Companion Services

If you want redundant local HTTP disk logging or local real-time auto-scoring alongside `firebase serve` (or the hosted site), launch these in separate terminals before starting a participant session:

- **Local HTTP Data Sink** (`http://localhost:5001` → writes into `local_data/`):
  ```bash
  ./start_sink.sh
  ```
- **Local Real-Time Auto-Scorer** (`ws://localhost:5002` → logs per-category scores to `local_data/auto_scores/`):
  ```bash
  ./start_auto_scorer.sh
  ```

---

## Data Storage & Backup Architecture

Experiment data is saved across multiple redundant layers:

- **Firebase (Primary Cloud Storage)**:
  - Firestore collections `Subjects` and `Trials`.
  - Cloud Storage `audio-recordings/<subject_id>/*.webm` and `transcripts/<subject_id>/*.csv`.
  - Access is restricted to Firebase Email/Password authenticated researcher accounts via [`firestore.rules`](firestore.rules) and [`storage.rules`](storage.rules).
- **Direct Local Disk Backup ([`public/disk_writer.js`](public/disk_writer.js))**:
  - Uses Chrome's File System Access API to write `subjects.ndjson`, `trials.ndjson`, `audio/<subject_id>/`, and `transcripts/<subject_id>/` directly to the selected participant folder in parallel with Firebase.
- **Local HTTP Sink ([`python_scripts/local_sink.py`](python_scripts/local_sink.py) via [`start_sink.sh`](start_sink.sh))**:
  - Optional local Flask server on `http://localhost:5001` that appends `subjects.ndjson` / `trials.ndjson` and saves uploaded audio/transcript files under `local_data/`.
- **Browser IndexedDB & Firebase Export Scripts**:
  - Automatic in-browser IndexedDB backup ([`public/browser_backup.js`](public/browser_backup.js)) and a Python export/archiving script ([`python_scripts/backup_firebase_data.py`](python_scripts/backup_firebase_data.py)).
  - See [`DATA_BACKUP_README.md`](DATA_BACKUP_README.md) for browser console recovery commands, export instructions, and scheduled backup setup.

---

## Repository Structure

| Path | Purpose |
|---|---|
| [`public/index.html`](public/index.html) | Experiment UI (researcher sign-in, consent PDF, instructions, demographics form, task container) |
| [`public/index_fluency.js`](public/index_fluency.js) | Core experiment logic, PATA test, practice & main block timers, keyboard scoring, audio/speech capture, and uploads |
| [`public/static/`](public/static/) | CSS stylesheets and front-end libraries (Bootstrap, jQuery, D3, Underscore, Backbone) |
| [`public/disk_writer.js`](public/disk_writer.js) | Chrome File System Access API writer for direct local disk saving |
| [`public/local_sink_client.js`](public/local_sink_client.js) | Browser client for the optional local HTTP sink (`http://localhost:5001`) |
| [`public/browser_backup.js`](public/browser_backup.js), [`public/firebase_backup_integration.js`](public/firebase_backup_integration.js) | In-browser IndexedDB backup and Firebase integration helpers |
| [`public/auto_scorer_client.js`](public/auto_scorer_client.js), [`public/pcm_worklet.js`](public/pcm_worklet.js) | WebSocket client, experimenter HUD, and 16 kHz PCM `AudioWorklet` for optional auto-scoring |
| [`public/tgt_files/`](public/tgt_files/) | Category lists and counterbalanced condition files (`category_order_from_pilot1.json`, `category_order_from_pilot2.json`, etc.) |
| [`python_scripts/local_sink.py`](python_scripts/local_sink.py) | Local Flask data sink server (`http://localhost:5001`) |
| [`python_scripts/auto_scorer.py`](python_scripts/auto_scorer.py) | Local WebSocket real-time auto-scorer (`ws://localhost:5002`) |
| [`python_scripts/backup_firebase_data.py`](python_scripts/backup_firebase_data.py), [`python_scripts/backup_config.json`](python_scripts/backup_config.json) | Server-side Firestore and Cloud Storage backup script and configuration |
| [`start_sink.sh`](start_sink.sh), [`start_auto_scorer.sh`](start_auto_scorer.sh) | Helper launch scripts for the local sink and auto-scorer |
| [`firebase.json`](firebase.json), [`.firebaserc`](.firebaserc), [`firestore.rules`](firestore.rules), [`storage.rules`](storage.rules), [`database.rules.json`](database.rules.json) | Firebase project, hosting, emulator, and security rules configuration |
| [`DATA_BACKUP_README.md`](DATA_BACKUP_README.md) | Detailed documentation for browser-side and server-side backup & recovery |

---

## Development & Deployment Notes

- **Prerequisites**:
  - Google Chrome (required for running the experiment).
  - Node.js and Firebase CLI (`firebase-tools`) for local hosting (`firebase serve`) and deployment.
  - Optional Python environments: `venv/` for the local sink and Firebase backup scripts, and `venv_scorer/` for the Apple Silicon MLX real-time auto-scorer.
- **Local preview**:
  ```bash
  firebase serve
  ```
  Serves [`public/`](public/) at `http://localhost:5000`.
- **Deploying updates**:
  ```bash
  firebase deploy --only hosting
  ```
  (Or `firebase deploy` to deploy hosting alongside Firestore/Storage rules.)
