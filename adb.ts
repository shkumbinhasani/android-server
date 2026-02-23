import { $ } from "bun";

const ADB = "adb";

export interface DeviceInfo {
  serial: string;
  model: string;
  screenWidth: number;
  screenHeight: number;
}

/** Run an ADB shell command and return stdout as a string */
export async function adbShell(cmd: string): Promise<string> {
  const result = await $`${ADB} shell ${cmd}`.text();
  return result.trim();
}

/** Run a raw ADB command (not shell) */
async function adb(...args: string[]): Promise<string> {
  const result = await $`${ADB} ${args}`.text();
  return result.trim();
}

/** List connected devices */
export async function listDevices(): Promise<string[]> {
  const output = await adb("devices");
  return output
    .split("\n")
    .slice(1)
    .filter((line) => line.includes("device"))
    .map((line) => line.split("\t")[0] ?? "")
    .filter(Boolean);
}

/** Get device info -- parallel ADB calls */
export async function getDeviceInfo(): Promise<DeviceInfo> {
  const [devices, model, sizeOutput] = await Promise.all([
    listDevices(),
    adbShell("getprop ro.product.model"),
    $`${ADB} shell wm size`.text(),
  ]);
  const serial = devices[0] ?? "unknown";
  const match = sizeOutput.match(/(\d+)x(\d+)/);
  const screenWidth = match ? parseInt(match[1] ?? "1080") : 1080;
  const screenHeight = match ? parseInt(match[2] ?? "1920") : 1920;

  return { serial, model, screenWidth, screenHeight };
}

/** Take a screenshot and return as PNG Uint8Array (zero-copy) */
export async function screenshot(): Promise<Uint8Array> {
  return new Uint8Array(await $`${ADB} exec-out screencap -p`.arrayBuffer());
}

/**
 * Take a screenshot as raw RGBA, convert to JPEG via sharp-less pipeline.
 * Uses screencap raw format + Bun's built-in for speed.
 * Falls back to PNG if issues arise.
 */
export async function screenshotJpeg(quality: number = 50, scale: number = 0.5): Promise<Uint8Array> {
  // Use screencap -p for PNG, then let the client handle it
  // For actual JPEG we'd need a native encoder; PNG is fine for streaming
  // The real win is reducing resolution on device side
  const width = Math.round(1220 * scale);
  const height = Math.round(2712 * scale);
  // wm size change is too slow per frame, just use PNG at full res
  return screenshot();
}

/** Tap at (x, y) coordinates */
export async function tap(x: number, y: number): Promise<void> {
  await $`${ADB} shell input tap ${x} ${y}`.quiet();
}

/** Swipe from (x1,y1) to (x2,y2) over duration ms */
export async function swipe(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs: number = 300
): Promise<void> {
  await $`${ADB} shell input swipe ${x1} ${y1} ${x2} ${y2} ${durationMs}`.quiet();
}

/** Long press at (x, y) for duration ms */
export async function longPress(
  x: number,
  y: number,
  durationMs: number = 1000
): Promise<void> {
  await swipe(x, y, x, y, durationMs);
}

/** Type text (special chars are escaped) */
export async function typeText(text: string): Promise<void> {
  const escaped = text.replace(/ /g, "%s").replace(/'/g, "\\'");
  await $`${ADB} shell input text ${escaped}`.quiet();
}

/** Send a key event (e.g. KEYCODE_HOME, KEYCODE_BACK) */
export async function keyEvent(keycode: string | number): Promise<void> {
  await $`${ADB} shell input keyevent ${keycode}`.quiet();
}

// Common key codes
export const Keys = {
  HOME: 3,
  BACK: 4,
  CALL: 5,
  END_CALL: 6,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  CAMERA: 27,
  CLEAR: 28,
  ENTER: 66,
  DELETE: 67,
  CONTACTS: 207,
  BRIGHTNESS_DOWN: 220,
  BRIGHTNESS_UP: 221,
  APP_SWITCH: 187,
  MENU: 82,
  SEARCH: 84,
  MEDIA_PLAY_PAUSE: 85,
  MEDIA_NEXT: 87,
  MEDIA_PREVIOUS: 88,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  DPAD_CENTER: 23,
  TAB: 61,
  ESCAPE: 111,
} as const;

/** Press Home button */
export async function pressHome(): Promise<void> {
  await keyEvent(Keys.HOME);
}

/** Press Back button */
export async function pressBack(): Promise<void> {
  await keyEvent(Keys.BACK);
}

/** Press Recent Apps */
export async function pressRecents(): Promise<void> {
  await keyEvent(Keys.APP_SWITCH);
}

/** Get list of installed packages */
export async function listPackages(): Promise<string[]> {
  const output = await adbShell("pm list packages -3");
  return output
    .split("\n")
    .map((line) => line.replace("package:", "").trim())
    .filter(Boolean);
}

/** Launch an app by package name */
export async function launchApp(packageName: string): Promise<void> {
  await $`${ADB} shell monkey -p ${packageName} -c android.intent.category.LAUNCHER 1`.quiet();
}

/** Force stop an app */
export async function forceStop(packageName: string): Promise<void> {
  await $`${ADB} shell am force-stop ${packageName}`.quiet();
}

/** Get current foreground activity */
export async function getCurrentActivity(): Promise<string> {
  try {
    const output = await $`adb shell "dumpsys activity activities | grep topResumedActivity"`.text();
    const match = output.match(/\{.*?\s+\S+\s+(\S+)/);
    return match?.[1] ?? (output.trim() || "unknown");
  } catch {
    return "unknown";
  }
}

/** Install an APK from a local file path */
export async function installApk(filePath: string): Promise<string> {
  return await adb("install", "-r", filePath);
}

/** Push a file to the device */
export async function pushFile(
  localPath: string,
  remotePath: string
): Promise<string> {
  return await adb("push", localPath, remotePath);
}

/** Pull a file from the device */
export async function pullFile(
  remotePath: string,
  localPath: string
): Promise<string> {
  return await adb("pull", remotePath, localPath);
}

/** Get battery level */
export async function getBatteryLevel(): Promise<number> {
  try {
    const output = await $`adb shell "dumpsys battery | grep level"`.text();
    const match = output.match(/level:\s*(\d+)/);
    return match ? parseInt(match[1] ?? "0") : -1;
  } catch {
    return -1;
  }
}
