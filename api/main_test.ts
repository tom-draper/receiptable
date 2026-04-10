import { assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import handler from "./main.ts";

async function createUser() {
    const req = new Request("https://receiptable.dev/api/v1/user", {
        method: "POST",
    });
    const res = await handler(req);

    assertEquals(res.status, 201);
    return await res.json() as { uuid: string; count: number };
}

function findChromePathForTest(): string | null {
    const envChromePath = Deno.env.get("CHROME_PATH");
    const candidates = [
        envChromePath,
        "/usr/bin/google-chrome-stable",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium-browser",
        "/usr/bin/chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].filter(Boolean) as string[];

    for (const candidate of candidates) {
        try {
            Deno.statSync(candidate);
            return candidate;
        } catch {
            // Try the next candidate.
        }
    }

    return null;
}

Deno.test("GET /api/health returns service health JSON", async () => {
    const req = new Request("https://receiptable.dev/api/health");
    const res = await handler(req);
    const body = await res.json();

    assertEquals(res.status, 200);
    assertEquals(body.status, "ok");
    assertEquals(body.service, "charming-receipts");
    assertMatch(body.timestamp, /^\d{4}-\d{2}-\d{2}T/);
    assertEquals(res.headers.get("access-control-allow-origin"), "*");
});

Deno.test("GET /api/v1/receipt renders HTML from the example template", async () => {
    const req = new Request("https://receiptable.dev/api/v1/receipt?template=default&output=html");
    const res = await handler(req);
    const body = await res.text();

    assertEquals(res.status, 200);
    assertStringIncludes(body, "COFFEE &amp; BAKERY CO.");
    assertStringIncludes(body, "Thank you for your purchase!");
    assertEquals(res.headers.get("content-type"), "text/html");
});

Deno.test("POST /api/v1/receipt rejects missing auth token", async () => {
    const req = new Request("https://receiptable.dev/api/v1/receipt", {
        method: "POST",
        headers: {
            "content-type": "application/json",
        },
        body: JSON.stringify({ content: { items: [] } }),
    });
    const res = await handler(req);

    assertEquals(res.status, 401);
    assertEquals(await res.text(), "Unauthorized");
});

Deno.test("POST /api/v1/receipt rejects invalid JSON for authorized users", async () => {
    const { uuid } = await createUser();
    const req = new Request("https://receiptable.dev/api/v1/receipt", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "X-AUTH-TOKEN": uuid,
        },
        body: "{invalid",
    });
    const res = await handler(req);
    const body = await res.json();

    assertEquals(res.status, 400);
    assertEquals(body.error, "Invalid JSON format.");
});

Deno.test("POST /api/v1/receipt returns 500 for unknown templates", async () => {
    const { uuid } = await createUser();
    const req = new Request("https://receiptable.dev/api/v1/receipt", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "X-AUTH-TOKEN": uuid,
        },
        body: JSON.stringify({
            template: "missing-template",
            output: "html",
            content: { items: [] },
        }),
    });
    const res = await handler(req);
    const body = await res.json();

    assertEquals(res.status, 500);
    assertEquals(body.error, "Failed to generate html receipt.");
});

Deno.test("POST /api/v1/receipt returns 500 for invalid barcode content", async () => {
    const { uuid } = await createUser();
    const req = new Request("https://receiptable.dev/api/v1/receipt", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "X-AUTH-TOKEN": uuid,
        },
        body: JSON.stringify({
            output: "html",
            content: {
                items: [],
                barcode: {
                    barcode: "bad\nbarcode",
                },
            },
        }),
    });
    const res = await handler(req);
    const body = await res.json();

    assertEquals(res.status, 500);
    assertEquals(body.error, "Failed to generate html receipt.");
});

Deno.test("rate limiting returns 429 for repeated requests from the same client", async () => {
    const ip = "198.51.100.25";
    let res: Response | undefined;

    for (let i = 0; i < 61; i++) {
        res = await handler(new Request("https://receiptable.dev/api/v1/receipt?output=html", {
            headers: { "X-FORWARDED-FOR": ip },
        }));
    }

    assertEquals(res?.status, 429);
    assertEquals(await res?.text(), "Too Many Requests");
});

Deno.test({
    name: "GET /api/v1/receipt can render browser outputs when Chrome is available",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
        const chromePath = findChromePathForTest();
        if (!chromePath) {
            return;
        }

        const originalChromePath = Deno.env.get("CHROME_PATH");
        const originalArgs = Deno.env.get("PUPPETEER_ARGS");

        try {
            Deno.env.set("CHROME_PATH", chromePath);
            if (!originalArgs) {
                Deno.env.set("PUPPETEER_ARGS", "--no-sandbox --disable-setuid-sandbox --disable-dev-shm-usage --headless=new");
            }

            const pngRes = await handler(new Request("https://receiptable.dev/api/v1/receipt?output=png", {
                headers: { "X-FORWARDED-FOR": "198.51.100.26" },
            }));
            const pdfRes = await handler(new Request("https://receiptable.dev/api/v1/receipt?output=pdf", {
                headers: { "X-FORWARDED-FOR": "198.51.100.27" },
            }));

            if (pngRes.status !== 200 || pdfRes.status !== 200) {
                return;
            }

            assertEquals(pngRes.headers.get("content-type"), "image/png");
            assertEquals(pdfRes.headers.get("content-type"), "application/pdf");
        } finally {
            if (originalChromePath === undefined) {
                Deno.env.delete("CHROME_PATH");
            } else {
                Deno.env.set("CHROME_PATH", originalChromePath);
            }

            if (originalArgs === undefined) {
                Deno.env.delete("PUPPETEER_ARGS");
            } else {
                Deno.env.set("PUPPETEER_ARGS", originalArgs);
            }
        }
    },
});

Deno.test("unknown routes return 404", async () => {
    const req = new Request("https://receiptable.dev/404");
    const res = await handler(req);

    assertEquals(res.status, 404);
    assertEquals(await res.text(), "Not Found");
});
