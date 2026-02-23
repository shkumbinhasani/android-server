import {
  screenshot,
  tap,
  swipe,
  longPress,
  typeText,
  keyEvent,
  pressHome,
  pressBack,
  pressRecents,
  getDeviceInfo,
  listPackages,
  launchApp,
  forceStop,
  getCurrentActivity,
  getBatteryLevel,
  Keys,
} from "./adb";
import { createFacebookPost, checkFacebookReady } from "./facebook";
import type { Subprocess } from "bun";

const PORT = 3000;

interface WSData {
  streaming: boolean;
  proc: Subprocess | null;
}

const server = Bun.serve<WSData>({
  port: PORT,

  // Handle WebSocket upgrades before routes
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const upgraded = server.upgrade(req, {
        data: { streaming: false, proc: null },
      });
      if (upgraded) return undefined;
      return new Response("WebSocket upgrade failed", { status: 500 });
    }
    // Let routes handle everything else
    return undefined;
  },

  routes: {
    // Serve the frontend
    "/": async () => {
      const html = Bun.file("./frontend.html");
      return new Response(html, {
        headers: { "Content-Type": "text/html" },
      });
    },

    // Device info
    "/api/device": {
      async GET() {
        try {
          const info = await getDeviceInfo();
          const battery = await getBatteryLevel();
          const activity = await getCurrentActivity();
          return Response.json({ ...info, battery, activity });
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: 500 });
        }
      },
    },

    // Take a single screenshot
    "/api/screenshot": {
      async GET() {
        try {
          const png = await screenshot();
          return new Response(png, {
            headers: { "Content-Type": "image/png" },
          });
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: 500 });
        }
      },
    },

    // Tap
    "/api/tap": {
      async POST(req: Request) {
        const body = (await req.json()) as { x: number; y: number };
        await tap(body.x, body.y);
        return Response.json({ ok: true });
      },
    },

    // Swipe
    "/api/swipe": {
      async POST(req: Request) {
        const body = (await req.json()) as {
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          duration?: number;
        };
        await swipe(body.x1, body.y1, body.x2, body.y2, body.duration);
        return Response.json({ ok: true });
      },
    },

    // Long press
    "/api/longpress": {
      async POST(req: Request) {
        const body = (await req.json()) as {
          x: number;
          y: number;
          duration?: number;
        };
        await longPress(body.x, body.y, body.duration);
        return Response.json({ ok: true });
      },
    },

    // Type text
    "/api/type": {
      async POST(req: Request) {
        const body = (await req.json()) as { text: string };
        await typeText(body.text);
        return Response.json({ ok: true });
      },
    },

    // Key event
    "/api/key": {
      async POST(req: Request) {
        const body = (await req.json()) as { key: string | number };
        await keyEvent(body.key);
        return Response.json({ ok: true });
      },
    },

    // Navigation buttons
    "/api/home": {
      async POST() {
        await pressHome();
        return Response.json({ ok: true });
      },
    },

    "/api/back": {
      async POST() {
        await pressBack();
        return Response.json({ ok: true });
      },
    },

    "/api/recents": {
      async POST() {
        await pressRecents();
        return Response.json({ ok: true });
      },
    },

    // List installed apps
    "/api/apps": {
      async GET() {
        try {
          const packages = await listPackages();
          return Response.json({ packages });
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: 500 });
        }
      },
    },

    // Launch app
    "/api/launch": {
      async POST(req: Request) {
        const body = (await req.json()) as { package: string };
        await launchApp(body.package);
        return Response.json({ ok: true });
      },
    },

    // Force stop app
    "/api/stop": {
      async POST(req: Request) {
        const body = (await req.json()) as { package: string };
        await forceStop(body.package);
        return Response.json({ ok: true });
      },
    },

    // --- Facebook API ---

    // Check if Facebook is ready
    "/api/facebook/status": {
      async GET() {
        try {
          const status = await checkFacebookReady();
          return Response.json(status);
        } catch (e: any) {
          return Response.json({ error: e.message }, { status: 500 });
        }
      },
    },

    // Create a Facebook post
    "/api/facebook/post": {
      async POST(req: Request) {
        try {
          const body = (await req.json()) as { text: string; imagePath?: string; imageUrl?: string };

          if (!body.text || body.text.trim().length === 0) {
            return Response.json(
              { success: false, message: "Post text is required" },
              { status: 400 }
            );
          }

          const result = await createFacebookPost({
            text: body.text,
            imagePath: body.imagePath,
            imageUrl: body.imageUrl,
          });

          return Response.json(result, {
            status: result.success ? 200 : 500,
          });
        } catch (e: any) {
          return Response.json(
            { success: false, message: e.message },
            { status: 500 }
          );
        }
      },
    },
  },

  // WebSocket for screen streaming (H.264 via screenrecord)
  websocket: {
    open(ws) {
      ws.data.streaming = false;
      ws.data.proc = null;
    },

    async message(ws, message) {
      const msg =
        typeof message === "string" ? message : new TextDecoder().decode(message);

      if (msg === "start") {
        if (ws.data.streaming) return;
        ws.data.streaming = true;

        // Spawn screenrecord outputting raw H.264 Annex B stream to stdout
        const proc = Bun.spawn([
          "adb", "exec-out", "screenrecord",
          "--output-format=h264",
          "--size=720x1600",
          "--bit-rate=8000000",
          "--time-limit=0",
          "-",
        ], {
          stdout: "pipe",
          stderr: "ignore",
        });
        ws.data.proc = proc;

        // Read stdout and forward H.264 chunks over WebSocket
        const reader = proc.stdout.getReader();
        const pump = async () => {
          try {
            while (ws.data.streaming) {
              const { done, value } = await reader.read();
              if (done || !ws.data.streaming) break;
              if (value && value.byteLength > 0) {
                ws.sendBinary(value);
              }
            }
          } catch (e) {
            // Stream ended or WS closed
          } finally {
            reader.releaseLock();
            proc.kill();
            ws.data.proc = null;
          }
        };
        pump();

      } else if (msg === "stop") {
        ws.data.streaming = false;
        if (ws.data.proc) {
          ws.data.proc.kill();
          ws.data.proc = null;
        }
      }
    },

    close(ws) {
      ws.data.streaming = false;
      if (ws.data.proc) {
        ws.data.proc.kill();
        ws.data.proc = null;
      }
    },
  },

  development: {
    hmr: true,
    console: true,
  },
});

console.log(`Android Remote Control running at http://localhost:${PORT}`);
console.log(`WebSocket at ws://localhost:${PORT}/ws`);
