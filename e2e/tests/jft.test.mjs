// What JFT Browser adds to the upstream app: connections of the VPN form
// besides WireGuard, and Chromium profiles where upstream asks for a plan.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import en from "../../src/i18n/locales/en.json" with { type: "json" };
import { withApp } from "../lib/app.mjs";
import { CdpClient } from "../lib/cdp.mjs";

/** Ports `local_proxies.rs` looks at. */
const CLIENT_PORTS = [7897, 12334, 20170, 7891, 2080, 7890];
const LINK =
  "vless://6d6e21a1-4829-4d2b-bc7f-1b25707b61e4@example.com:443" +
  "?security=tls&encryption=none&type=tcp&sni=example.com#Berlin%20exit";

/**
 * A SOCKS5 server on the first free client port. Names under `.test` go to
 * `target`, so a page that opens proves its traffic came through here.
 */
async function startLocalClient(target) {
  const requests = [];
  const sockets = new Set();
  const track = (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  };
  const server = net.createServer((client) => {
    track(client);
    client.on("error", () => client.destroy());
    client.once("data", () => {
      client.write(Buffer.from([5, 0]));
      client.once("data", (request) => {
        if (request[1] !== 1 || request[3] !== 3) {
          client.end(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0]));
          return;
        }
        const host = request.subarray(5, 5 + request[4]).toString();
        requests.push(host);
        // Chromium tries https first and falls back when it is refused.
        const port = request.readUInt16BE(5 + request[4]);
        if (!host.endsWith(".test") || port !== 80) {
          client.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0]));
          return;
        }
        const upstream = net.connect(target, "127.0.0.1", () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          client.pipe(upstream).pipe(client);
        });
        track(upstream);
        upstream.on("error", () => client.destroy());
      });
    });
  });
  for (const port of CLIENT_PORTS) {
    const listening = await new Promise((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (listening) {
      const close = () => {
        server.close();
        for (const socket of sockets) socket.destroy();
      };
      return { port, requests, close };
    }
  }
  throw new Error("every port a local client uses is taken");
}

async function startPage() {
  const server = http.createServer((_, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<title>Through the local client</title><h1>ok</h1>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { port: server.address().port, close };
}

test("the VPN form makes share links and local clients beside WireGuard", async () => {
  const client = await startLocalClient(9);
  try {
    await withApp("jft-vpn-kinds", async (app) => {
      const present = (selector) =>
        app.execute(`return Boolean(document.querySelector(arguments[0]));`, [
          selector,
        ]);
      const openForm = async (kind) => {
        await app.clickSelector('[data-slot="new-button"][data-kind="vpn"]');
        await app.waitFor(() => present('[data-slot="vpn-kind"]'), {
          description: "the VPN form",
        });
        await app.clickSelector(
          `[data-slot="vpn-kind"] [data-value="${kind}"]`,
        );
      };
      const submit = async () => {
        await app.clickTextIn('[role="dialog"]', en.vpns.form.createButton, {
          roles: ["button"],
        });
        await app.waitFor(
          async () => !(await present('[data-slot="vpn-kind"]')),
          { description: "the form to close" },
        );
      };

      await app.clickSelector(`[aria-label="${en.rail.network}"]`);
      await app.clickText(en.proxies.management.tabVpns, {
        roles: ["tab"],
        exact: false,
      });
      await app.waitForText(en.entities.empty.vpns.body);

      await openForm("link");
      await app.fillSelector("#vpn-share-link", "vless://broken");
      await app.waitFor(() => present('#vpn-share-link-help[role="alert"]'), {
        description: "the reason a link is refused",
      });
      await app.fillSelector("#vpn-share-link", LINK);
      await app.waitFor(
        async () =>
          (await app.execute(
            `return document.querySelector('#wg-name').placeholder;`,
          )) === "Berlin exit" &&
          !(await present('#vpn-share-link-help[role="alert"]')),
        { description: "the link's own name" },
      );
      await app.capture("vpn-link");
      await submit();

      await openForm("local");
      const found = `[data-slot="local-proxy"][data-port="${client.port}"]`;
      await app.waitFor(() => present(found), {
        description: "the running client",
      });
      await app.clickSelector(found);
      await app.capture("vpn-local");
      await submit();

      const stored = await app.invoke("get_stored_proxies");
      const link = stored.find((proxy) => proxy.name === "Berlin exit");
      assert.equal(link.proxy_settings.proxy_type, "vless");
      assert.equal(link.proxy_settings.host, "example.com");
      const local = stored.find(
        (proxy) => proxy.proxy_settings.port === client.port,
      );
      assert.equal(local.proxy_settings.proxy_type, "socks5");
      assert.equal(local.proxy_settings.host, "127.0.0.1");

      // Both are on the VPN tab, where they were made.
      for (const { id } of [link, local]) {
        await app.waitFor(
          () => present(`[data-slot="tunnel-proxies"] [data-proxy-id="${id}"]`),
          { description: "the connection on the VPN tab" },
        );
      }
      await app.capture("vpn-tab");

      // And in the network list of a new profile.
      await app.clickSelector(`[aria-label="${en.rail.profiles}"]`);
      await app.clickSelector('[data-slot="new-button"]');
      await app.waitFor(() => present("#profile-proxy"), {
        description: "the profile form",
      });
      await app.capture("profile-form");
      assert.equal(await present('[data-slot="pro-badge"]'), false);
      await app.clickSelector("#profile-proxy");
      await app.waitForText("Berlin exit");
      await app.capture("profile-network-list");
    });
  } finally {
    client.close();
  }
});

test("a Chromium profile is made, run and stopped over REST through a local client", {
  skip: process.env.JFT_E2E_CHROMIUM
    ? false
    : "set JFT_E2E_CHROMIUM to a Chromium executable or .app",
}, async () => {
  const page = await startPage();
  const client = await startLocalClient(page.port);
  try {
    await withApp("jft-chromium-rest", async (app) => {
      let stopBrowser = null;
      try {
        await app.invoke("add_local_chromium", {
          path: process.env.JFT_E2E_CHROMIUM,
        });
        const proxy = await app.invoke("create_stored_proxy", {
          name: "Local client",
          proxySettings: {
            proxy_type: "socks5",
            host: "127.0.0.1",
            port: client.port,
          },
        });
        const settings = await app.invoke("get_app_settings");
        const { api_token: token } = await app.invoke("save_app_settings", {
          settings: {
            ...settings,
            api_enabled: true,
            api_port: 0,
            api_token: null,
          },
        });
        const port = await app.invoke("start_api_server", { port: 0 });
        const api = async (method, path, body) => {
          const response = await fetch(`http://127.0.0.1:${port}/v1${path}`, {
            method,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: body && JSON.stringify(body),
          });
          const text = await response.text();
          let value = text;
          try {
            value = JSON.parse(text);
          } catch {
            // An empty or plain-text body.
          }
          return { status: response.status, value };
        };

        const created = await api("POST", "/profiles", {
          name: "REST Chromium",
          browser: "chromium",
        });
        assert.equal(created.status, 200, JSON.stringify(created.value));
        const { id } = created.value.profile;
        // Assigned after creation, which would ask the internet for the
        // client's exit address.
        await app.invoke("update_profile_proxy", {
          profileId: id,
          proxyId: proxy.id,
        });

        // A browser outlives the app, so a failure must not leave one behind.
        stopBrowser = () => api("POST", `/profiles/${id}/kill`);
        const run = await api("POST", `/profiles/${id}/run`, {
          url: "http://shop.test/",
          headless: true,
        });
        assert.equal(run.status, 200, JSON.stringify(run.value));
        const cdp = await CdpClient.connect(run.value.remote_debugging_port);
        try {
          await cdp.waitFor(`document.title === "Through the local client"`, {
            description: "the page behind the local client",
          });
        } finally {
          await cdp.close();
        }
        assert.ok(client.requests.includes("shop.test"));

        const preview = await app.invoke("capture_profile_preview", {
          profileId: id,
        });
        assert.match(preview.image, /^data:image\/jpeg;base64,/);
        assert.equal(preview.host, "shop.test");

        const opened = await api("POST", `/profiles/${id}/open-url`, {
          url: "http://second.test/",
        });
        assert.equal(opened.status, 200, JSON.stringify(opened.value));
        await app.waitFor(() => client.requests.includes("second.test"), {
          description: "the second address through the local client",
        });
        assert.equal((await stopBrowser()).status, 204);
        stopBrowser = null;

        const bulk = await app.invoke("bulk_create_profiles", {
          settings: { browser: "chromium" },
          name: "Batch",
          count: 2,
        });
        assert.equal(bulk.error, null);
        assert.deepEqual(
          bulk.created.map((profile) => profile.browser),
          ["chromium", "chromium"],
        );
        const ids = bulk.created.map((profile) => profile.id);
        stopBrowser = () =>
          api("POST", "/profiles/batch/stop", { profile_ids: ids });
        for (const action of ["run", "stop"]) {
          const batch = await api("POST", `/profiles/batch/${action}`, {
            profile_ids: ids,
            ...(action === "run" && { headless: true }),
          });
          assert.equal(batch.status, 200, JSON.stringify(batch.value));
          assert.deepEqual(
            batch.value.results.map((result) => result.ok),
            [true, true],
            JSON.stringify(batch.value),
          );
        }
        stopBrowser = null;
      } finally {
        await stopBrowser?.();
      }
    });
  } finally {
    client.close();
    page.close();
  }
});
