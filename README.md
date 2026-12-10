# APEX-22 Raptor — Three.js Multiplayer Flight & Dogfight Game

A browser-based 3D fighter jet dogfight & stunt game flying a watertight F-22 Raptor-inspired model built with [Sculta](https://github.com/wrong-nebula/sculta) (`raptor.sculta` → `raptor.glb`), powered by Three.js and a zero-dependency Node.js HTTP + WebSocket server.

![APEX-22 Raptor](raptor_iso.png)

## Features
- **LAN & Online Multiplayer:** Singles (FFA) and Teams (Alpha vs Bravo) with custom match timer, live leaderboard (`Tab`), kill feed, and 5-second slow-motion Killcam replay.
- **Flight & Combat:** 0–100% incremental throttle (`R`/`F` or `1`–`0`), Afterburner (`Shift`), dual airbase takeoff & landing with retractable gear (`G`), heading-up tactical radar (`N`), skill-based 7.5° FOX-3 missile lock-on, and twin cannons.
- **Stunt Obstacles & Replay Studio:** Arch bridges, mountain blast tunnel, slalom pylon gates, aerial tricks, in-flight stunt recording (`V` / `B` last 20s), 6 replay camera angles, variable playback speed (`0.05×–3.0×`), and `.webm` / `.json` export.
- **Gamepad Support:** Full USB/Bluetooth Xbox & PlayStation controller support with dual-rumble haptics.

## Run Locally
```bash
node server.mjs
```
Then open `http://localhost:8088` (or the printed LAN URL for friends on the same Wi-Fi).

## Deploy on Render
- **Runtime:** Node
- **Start Command:** `node server.mjs`
- **Health Check Path:** `/health`
