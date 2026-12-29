#!/bin/bash
# Double-click to start the review UI and open it in the browser.
# Keep this Terminal window open while you work; closing it stops the app.
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org and run this again."
  read -r -p "Press Enter to close..."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "First run: installing dependencies..."
  npm install || { read -r -p "npm install failed. Press Enter to close..."; exit 1; }
fi

node src/web.mjs --open
echo
read -r -p "The importer stopped. Press Enter to close..."
