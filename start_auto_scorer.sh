#!/bin/bash
# start_auto_scorer.sh
# Run this before starting participants to enable local real-time auto-scoring on ws://localhost:5002.
# Leave this terminal open the whole session. Press Ctrl+C to stop.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo ""
echo "============================================================"
echo "  Activating isolated auto-scorer Python environment..."
echo "============================================================"
source "$SCRIPT_DIR/venv_scorer/bin/activate"

echo ""
echo "============================================================"
echo "  Starting Local Auto-Scorer on ws://localhost:5002"
echo "  Logs saved to: $SCRIPT_DIR/local_data/auto_scores/"
echo "  Press Ctrl+C to stop."
echo "============================================================"
echo ""

python "$SCRIPT_DIR/python_scripts/auto_scorer.py" "$@"
