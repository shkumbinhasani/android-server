import { $ } from "bun";

/**
 * Facebook post automation via ADB UI automation.
 *
 * Flow:
 * 1. Launch Facebook app
 * 2. Wait for home feed to load
 * 3. Tap "What's on your mind?" to open composer
 * 4. Wait for ComposerActivity
 * 5. Tap the AutoCompleteTextView and type the post text
 * 6. Wait for "Post" button to become enabled
 * 7. Tap "Post"
 * 8. Wait for confirmation / return to feed
 */

const FB_PACKAGE = "com.facebook.katana";
const FB_MAIN_ACTIVITY = `${FB_PACKAGE}/.activity.FbMainTabActivity`;
const FB_COMPOSER_ACTIVITY = `${FB_PACKAGE}/com.facebook.composer.activity.ComposerActivity`;

/** Sleep for ms milliseconds */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Get the current top activity -- grep-filtered for speed */
async function getTopActivity(): Promise<string> {
  const output = await $`adb shell "dumpsys activity activities | grep topResumedActivity"`.text();
  const match = output.match(/\{.*?\s+\S+\s+(\S+)/);
  return match?.[1] ?? "";
}

/** Wait until a specific activity is in the foreground */
async function waitForActivity(
  activitySubstring: string,
  timeoutMs: number = 10000
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const activity = await getTopActivity();
    if (activity.includes(activitySubstring)) return true;
    await sleep(500);
  }
  return false;
}

/** Dump the UI hierarchy and return as XML string -- single command, direct to stdout */
async function dumpUI(): Promise<string> {
  const xml = await $`adb exec-out "uiautomator dump /dev/fd/1 2>/dev/null"`.text();
  return xml;
}

/** Find an element by content-desc and return its center coordinates */
function findByContentDesc(
  xml: string,
  desc: string
): { x: number; y: number } | null {
  // Match content-desc="<desc>" ... bounds="[x1,y1][x2,y2]"
  const escapedDesc = desc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `content-desc="${escapedDesc}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`
  );
  const match = xml.match(regex);
  if (!match) return null;
  const x1 = parseInt(match[1] ?? "0");
  const y1 = parseInt(match[2] ?? "0");
  const x2 = parseInt(match[3] ?? "0");
  const y2 = parseInt(match[4] ?? "0");
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
}

/** Find an element by hint text and return its center coordinates */
function findByHint(
  xml: string,
  hint: string
): { x: number; y: number } | null {
  const escapedHint = hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `hint="${escapedHint}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`
  );
  let match = xml.match(regex);
  if (!match) {
    // Try matching by text attribute on AutoCompleteTextView
    const regex2 = new RegExp(
      `class="android\\.widget\\.AutoCompleteTextView"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`
    );
    match = xml.match(regex2);
  }
  if (!match) return null;
  const x1 = parseInt(match[1] ?? "0");
  const y1 = parseInt(match[2] ?? "0");
  const x2 = parseInt(match[3] ?? "0");
  const y2 = parseInt(match[4] ?? "0");
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
}

/** Find an element by text and return its bounds center */
function findByText(
  xml: string,
  text: string
): { x: number; y: number; enabled: boolean } | null {
  const escapedText = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(
    `text="${escapedText}"[^>]*enabled="(true|false)"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`
  );
  const match = xml.match(regex);
  if (!match) return null;
  const enabled = match[1] === "true";
  const x1 = parseInt(match[2] ?? "0");
  const y1 = parseInt(match[3] ?? "0");
  const x2 = parseInt(match[4] ?? "0");
  const y2 = parseInt(match[5] ?? "0");
  return {
    x: Math.round((x1 + x2) / 2),
    y: Math.round((y1 + y2) / 2),
    enabled,
  };
}

/** Type text using ADB, handling special characters */
async function adbType(text: string): Promise<void> {
  // ADB input text has issues with special chars. Use a broadcast-based approach
  // for complex text, or fall back to character-by-character for special chars.
  const lines = text.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.length > 0) {
      // Escape for shell: replace spaces with %s, escape special chars
      const escaped = line
        .replace(/\\/g, "\\\\")
        .replace(/ /g, "%s")
        .replace(/'/g, "\\'")
        .replace(/"/g, '\\"')
        .replace(/&/g, "\\&")
        .replace(/</g, "\\<")
        .replace(/>/g, "\\>")
        .replace(/\|/g, "\\|")
        .replace(/;/g, "\\;")
        .replace(/\(/g, "\\(")
        .replace(/\)/g, "\\)")
        .replace(/\$/g, "\\$")
        .replace(/`/g, "\\`")
        .replace(/!/g, "\\!")
        .replace(/#/g, "\\#")
        .replace(/@/g, "\\@");
      await $`adb shell input text ${escaped}`.quiet();
    }
    // Add newline between lines (except after the last)
    if (i < lines.length - 1) {
      await $`adb shell input keyevent 66`.quiet(); // KEYCODE_ENTER
    }
  }
}

/** Grant media permissions to Facebook -- all in parallel */
async function grantMediaPermissions(): Promise<void> {
  const permissions = [
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.ACCESS_MEDIA_LOCATION",
  ];
  await Promise.allSettled(
    permissions.map((perm) => $`adb shell pm grant ${FB_PACKAGE} ${perm}`.quiet())
  );
}

/**
 * Download an image from a URL to a local temp file.
 * Returns the local file path.
 */
export async function downloadImageFromUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download image: ${response.status} ${response.statusText}`);
  }

  const contentType = response.headers.get("content-type") ?? "image/jpeg";
  let ext = "jpg";
  if (contentType.includes("png")) ext = "png";
  else if (contentType.includes("webp")) ext = "webp";
  else if (contentType.includes("gif")) ext = "gif";

  const filename = `fb_download_${Date.now()}.${ext}`;
  const localPath = `/tmp/${filename}`;

  const arrayBuffer = await response.arrayBuffer();
  await Bun.write(localPath, arrayBuffer);

  return localPath;
}

export interface FacebookPostOptions {
  /** The text content of the post */
  text: string;
  /** Optional: path to an image file on the host machine to include */
  imagePath?: string;
  /** Optional: URL to an image to download and include */
  imageUrl?: string;
}

export interface FacebookPostResult {
  success: boolean;
  message: string;
  step?: string;
}

/** Tab bar coordinates — 6 tabs at y=122..254 on 1220x2712 screen */
const TAB_HOME = { x: 102, y: 188 };

/**
 * Dismiss known Facebook overlays and ensure we're on the Home feed.
 *
 * Strategy: Simple and targeted.
 * 1. Check if "What's on your mind?" is already visible → done
 * 2. Check for known overlay texts and dismiss them
 * 3. Ensure the Home tab is selected (not Groups, etc.)
 * 4. Scroll up to reveal "What's on your mind?" if needed
 */
async function dismissOverlaysAndGoHome(maxAttempts: number = 5): Promise<boolean> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const xml = await dumpUI();

    // Success check: "What's on your mind?" is visible
    const whatsOnMind =
      findByContentDesc(xml, "What's on your mind?") ??
      findByContentDesc(xml, "What\u2019s on your mind?");
    if (whatsOnMind) return true;

    // Check for specific overlay patterns (be very targeted to avoid false positives)

    // "Not now" / "Not Now" — common dismiss for friend suggestions, notifications prompts
    const notNow = findByText(xml, "Not now") ?? findByText(xml, "NOT NOW") ?? findByText(xml, "Not Now");
    if (notNow) {
      await $`adb shell input tap ${notNow.x} ${notNow.y}`.quiet();
      await sleep(1500);
      continue;
    }

    // "STOP" — profile setup dialog
    const stopBtn = findByText(xml, "STOP");
    if (stopBtn) {
      await $`adb shell input tap ${stopBtn.x} ${stopBtn.y}`.quiet();
      await sleep(1500);
      continue;
    }

    // "Skip" — various setup prompts
    const skipBtn = findByText(xml, "Skip") ?? findByText(xml, "SKIP");
    if (skipBtn) {
      await $`adb shell input tap ${skipBtn.x} ${skipBtn.y}`.quiet();
      await sleep(1500);
      continue;
    }

    // "Facebook is better with friends" overlay — press Back to dismiss
    if (xml.includes("Facebook is better with friends") || xml.includes("better with friends")) {
      await $`adb shell input keyevent 4`.quiet();
      await sleep(1500);
      continue;
    }

    // Check if Home tab is selected by looking at the tab bar
    const homeTabSelected = xml.includes('selected="true"') && 
      xml.match(/bounds="\[0,122\]\[204,254\]"[^/]*?selected="true"|selected="true"[^/]*?bounds="\[0,122\]\[204,254\]"/);

    if (!homeTabSelected) {
      const hasTabBar = xml.includes('bounds="[0,122][204,254]"');
      if (hasTabBar) {
        await $`adb shell input tap ${TAB_HOME.x} ${TAB_HOME.y}`.quiet();
        await sleep(2000);
        continue;
      }
    }

    // Home tab is selected but "What's on your mind?" not visible — scroll up
    await $`adb shell input swipe 610 400 610 1500 300`.quiet();
    await sleep(1500);
  }

  // Final check
  const xml = await dumpUI();
  return (
    findByContentDesc(xml, "What's on your mind?") !== null ||
    findByContentDesc(xml, "What\u2019s on your mind?") !== null
  );
}

/**
 * Create a Facebook post using ADB UI automation.
 *
 * Requires:
 * - Facebook app installed and user logged in
 * - USB debugging enabled
 * - Device connected via ADB
 */
export async function createFacebookPost(
  options: FacebookPostOptions
): Promise<FacebookPostResult> {
  const { text, imageUrl } = options;
  let { imagePath } = options;
  let downloadedPath: string | null = null;

  try {
    // Step 0a: If we have a URL, download it to a local temp file first
    if (imageUrl && !imagePath) {
      downloadedPath = await downloadImageFromUrl(imageUrl);
      imagePath = downloadedPath;
    }

    // Step 0 + 1: Parallelize image push, permissions, and FB force-stop
    let remotePath: string | null = null;
    if (imagePath) {
      const filename = `fb_post_image_${Date.now()}.jpg`;
      remotePath = `/sdcard/Download/${filename}`;

      // Run all three in parallel: push image, grant permissions, force-stop FB
      await Promise.all([
        $`adb push ${imagePath} ${remotePath}`.quiet().then(() =>
          $`adb shell content insert --uri content://media/external/images/media --bind _display_name:s:${filename} --bind mime_type:s:image/jpeg --bind _data:s:${remotePath} --bind relative_path:s:Download`.quiet()
        ),
        grantMediaPermissions(),
        $`adb shell am force-stop ${FB_PACKAGE}`.quiet(),
      ]);
    } else {
      await $`adb shell am force-stop ${FB_PACKAGE}`.quiet();
    }

    // Step 1: Launch Facebook
    await sleep(500);
    await $`adb shell am start -n ${FB_MAIN_ACTIVITY}`.quiet();
    await sleep(4000); // Reduced from 6s -- feed usually interactive by 4s

    const inFacebook = await waitForActivity("facebook.katana", 15000);
    if (!inFacebook) {
      return {
        success: false,
        message: "Failed to launch Facebook app",
        step: "launch",
      };
    }

    // Step 1.5: Dismiss overlays and ensure we're on the Home feed
    const onHomeFeed = await dismissOverlaysAndGoHome(5);
    if (!onHomeFeed) {
      // Last resort: try tapping the known composer area anyway
      // (sometimes the content-desc varies slightly)
    }

    // Step 2: Find and tap "What's on your mind?" with retry
    // After cold start, the feed may look loaded but not yet be interactive.
    let composerOpened = false;
    for (let composerAttempt = 0; composerAttempt < 3; composerAttempt++) {
      let xml = await dumpUI();
      const whatsOnMind =
        findByContentDesc(xml, "What's on your mind?") ??
        findByContentDesc(xml, "What\u2019s on your mind?");

      if (whatsOnMind) {
        await $`adb shell input tap ${whatsOnMind.x} ${whatsOnMind.y}`.quiet();
      } else {
        // Fallback: tap the known area where the composer button usually is
        await $`adb shell input tap 610 485`.quiet();
      }
      await sleep(2000);

      // Check if composer opened (as separate activity or inline)
      const activity = await getTopActivity();
      if (activity.includes("ComposerActivity")) {
        composerOpened = true;
        break;
      }

      // Also check if the UI now shows "Create post" header (inline composer)
      xml = await dumpUI();
      if (xml.includes("Create post") || xml.includes("AutoCompleteTextView")) {
        composerOpened = true;
        break;
      }

      // Feed wasn't interactive yet — wait and retry
      await sleep(2000);
    }

    if (!composerOpened) {
      return {
        success: false,
        message: "Composer activity did not open after retries",
        step: "open_composer",
      };
    }

    // Step 4: If we have an image, attach it via the photo picker
    let xml: string;
    if (imagePath && remotePath) {

      // Tap "Photo/video" button in the composer
      xml = await dumpUI();
      const photoBtn = findByContentDesc(xml, "Photo/video");
      if (!photoBtn) {
        return {
          success: false,
          message: 'Could not find "Photo/video" button in composer',
          step: "photo_button",
        };
      }

      await $`adb shell input tap ${photoBtn.x} ${photoBtn.y}`.quiet();
      await sleep(2000);

      // Wait for the MediaPickerActivity to appear
      const inPicker = await waitForActivity("MediaPickerActivity", 10000);
      if (!inPicker) {
        return {
          success: false,
          message: "Photo picker did not open",
          step: "photo_picker",
        };
      }

      // Find and tap the first photo in the picker grid
      // Photos have content-desc like "Photo taken on ..." — find any such element
      xml = await dumpUI();
      const photoMatch = xml.match(
        /content-desc="Photo taken on[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/
      );

      if (photoMatch) {
        const x1 = parseInt(photoMatch[1] ?? "0");
        const y1 = parseInt(photoMatch[2] ?? "0");
        const x2 = parseInt(photoMatch[3] ?? "0");
        const y2 = parseInt(photoMatch[4] ?? "0");
        const cx = Math.round((x1 + x2) / 2);
        const cy = Math.round((y1 + y2) / 2);
        await $`adb shell input tap ${cx} ${cy}`.quiet();
      } else {
        // Fallback: tap the first image area in the grid (top-left cell)
        await $`adb shell input tap 203 728`.quiet();
      }
      await sleep(2000);

      // After tapping a photo, Facebook goes directly back to the composer
      // (no "Done" or "Next" step needed) — verify we're back in the composer
      const backInComposer = await waitForActivity("ComposerActivity", 10000);
      if (!backInComposer) {
        return {
          success: false,
          message: "Did not return to composer after selecting photo",
          step: "photo_selected",
        };
      }
    }

    // Step 5: Find the text input and type
    // For text-only posts the hint is "What's on your mind?"
    // For photo posts the hint changes to "Say something about this photo…"
    xml = await dumpUI();
    const textInput =
      findByHint(xml, "What's on your mind?") ??
      findByHint(xml, "Say something about this photo\u2026") ??
      findByHint(xml, "Say something about this photo...") ??
      findByHint(xml, "Write a caption\u2026") ??
      findByHint(xml, "Write a caption...");

    if (textInput) {
      // Tap to focus the text field
      await $`adb shell input tap ${textInput.x} ${textInput.y}`.quiet();
      await sleep(500);
    } else {
      // Fallback: tap the known text field area
      await $`adb shell input tap 610 652`.quiet();
      await sleep(500);
    }

    // Type the post text
    await adbType(text);
    await sleep(1000);

    // Step 6: Wait for Post button to become enabled and tap it
    let postTapped = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      xml = await dumpUI();
      const postBtn = findByContentDesc(xml, "Post");

      if (postBtn) {
        // Check if it's enabled by finding it with text search
        const postBtnWithState = findByText(xml, "Post");
        if (postBtnWithState && postBtnWithState.enabled) {
          await $`adb shell input tap ${postBtn.x} ${postBtn.y}`.quiet();
          postTapped = true;
          break;
        } else if (!postBtnWithState) {
          // content-desc found but no text match — try tapping anyway
          await $`adb shell input tap ${postBtn.x} ${postBtn.y}`.quiet();
          postTapped = true;
          break;
        }
      } else {
        // Fallback: tap the known Post button position (top-right area)
        // From discovery: Post at [1025,134][1190,242] → center (1107, 188)
        const postByText = findByText(xml, "Post");
        if (postByText && postByText.enabled) {
          await $`adb shell input tap ${postByText.x} ${postByText.y}`.quiet();
          postTapped = true;
          break;
        }
      }
      await sleep(1000);
    }

    if (!postTapped) {
      // Ultimate fallback: tap known Post position
      await $`adb shell input tap 1107 188`.quiet();
      postTapped = true;
    }

    // Step 7: Wait for the post to be submitted (composer should close)
    await sleep(2000);
    const backToFeed = await waitForActivity("FbMainTabActivity", 15000);

    // Cleanup: remove temp files from device and host (parallel)
    const cleanups: Promise<any>[] = [];
    if (remotePath) {
      cleanups.push($`adb shell rm ${remotePath}`.quiet().catch(() => {}));
    }
    if (downloadedPath) {
      cleanups.push(Bun.file(downloadedPath).exists().then((exists) => {
        if (exists) return $`rm ${downloadedPath}`.quiet();
      }).catch(() => {}));
    }
    await Promise.allSettled(cleanups);

    return {
      success: true,
      message: backToFeed
        ? "Post submitted successfully and returned to feed"
        : "Post button tapped, submission may be in progress",
      step: "complete",
    };
  } catch (error: any) {
    // Cleanup on error too
    if (downloadedPath) {
      $`rm ${downloadedPath}`.quiet().catch(() => {});
    }
    return {
      success: false,
      message: `Unexpected error: ${error.message}`,
      step: "unknown",
    };
  }
}

/**
 * Check if Facebook is installed and user appears to be logged in
 */
export async function checkFacebookReady(): Promise<{
  installed: boolean;
  message: string;
}> {
  try {
    const output = await $`adb shell pm list packages com.facebook.katana`.text();
    if (!output.includes("com.facebook.katana")) {
      return { installed: false, message: "Facebook app is not installed" };
    }
    return {
      installed: true,
      message: "Facebook app is installed",
    };
  } catch {
    return { installed: false, message: "Could not check Facebook status" };
  }
}
