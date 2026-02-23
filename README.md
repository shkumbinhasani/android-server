# android-server

An experiment in building a zero-dependency web-based remote control for Android devices over ADB.

## What is this?

A lightweight server that lets you view and interact with a physical Android device through your browser. It streams the device screen in real time using H.264 video over WebSocket and provides a full set of remote control capabilities.

### Features

- **Live screen streaming** -- H.264 video decoded in the browser via WebCodecs API
- **Touch interaction** -- tap, swipe, and long-press mapped from mouse events to device coordinates
- **Text input & key events** -- type text and send hardware/navigation keys (Home, Back, Recents)
- **App management** -- list installed apps, launch, and force-stop them
- **Device info** -- model, serial number, resolution, battery level, current activity
- **Facebook post automation** -- an experimental ADB-based UI automation flow for composing Facebook posts

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | [Bun](https://bun.sh) |
| Language | TypeScript |
| Server | `Bun.serve()` (HTTP + WebSocket) |
| Shell | `Bun.$` (tagged template shell for ADB commands) |
| Android interface | ADB (Android Debug Bridge) |
| Screen streaming | H.264 Annex B stream via `screenrecord --output-format=h264` |
| Browser decoding | WebCodecs `VideoDecoder` |
| Frontend | Vanilla HTML/CSS/JS (single file, no framework) |
| Runtime dependencies | **None** -- zero npm runtime packages |

## Prerequisites

- [Bun](https://bun.sh) v1.3.1+
- ADB installed and in your PATH
- An Android device connected via USB with USB debugging enabled

## Getting Started

```bash
# install dev dependencies
bun install

# start the server
bun run index.ts
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## API

| Route | Method | Description |
|---|---|---|
| `/` | GET | Web UI |
| `/ws` | WebSocket | H.264 screen stream (send `"start"` / `"stop"`) |
| `/api/device` | GET | Device info |
| `/api/screenshot` | GET | Single PNG screenshot |
| `/api/tap` | POST | Tap at (x, y) |
| `/api/swipe` | POST | Swipe from (x1,y1) to (x2,y2) |
| `/api/longpress` | POST | Long press at (x, y) |
| `/api/type` | POST | Type text |
| `/api/key` | POST | Send key event |
| `/api/home` | POST | Home button |
| `/api/back` | POST | Back button |
| `/api/recents` | POST | Recent apps |
| `/api/apps` | GET | List installed apps |
| `/api/launch` | POST | Launch app by package |
| `/api/stop` | POST | Force stop app |
| `/api/facebook/status` | GET | Check Facebook install status |
| `/api/facebook/post` | POST | Automate a Facebook post |

## Notes

This is an experiment -- not production software. The UI automation (especially the Facebook posting flow) is inherently fragile and tied to specific app versions and screen resolutions. The screen streaming path assumes a device with a specific resolution and may need adjustments for different hardware.
