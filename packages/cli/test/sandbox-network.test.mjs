import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net, { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openProxy, publicTarget } from "../dist/sandbox/network.js";

test("public routing denies local, metadata, private and noncanonical addresses and pins resolution", async () => {
	for (const address of [
		"0.0.0.0",
		"127.0.0.1",
		"169.254.169.254",
		"168.63.129.16",
		"10.1.2.3",
		"172.31.0.1",
		"192.168.2.3",
		"100.100.100.200",
		"198.18.1.1",
		"224.0.0.1",
		"::1",
		"::ffff:7f00:1",
		"192.0.2.1",
		"255.255.255.255",
	])
		await assert.rejects(publicTarget("fixture.example:443", async () => [address]));
	for (const target of [
		"example.org:80",
		"example.org:443/path",
		"user@site:443",
		"[::1]:443",
		"localhost:443",
		"internal.local:443",
		"127.1:443",
	])
		await assert.rejects(publicTarget(target, async () => ["8.8.8.8"]));
	let lookups = 0;
	assert.equal(
		await publicTarget("fixture.example:443", async (name) => {
			assert.equal(name, "fixture.example");
			lookups++;
			return ["8.8.8.8"];
		}),
		"8.8.8.8",
	);
	assert.equal(lookups, 1);
	await assert.rejects(publicTarget("fixture.example:443", async () => ["8.8.8.8", "127.0.0.1"]));
});
test("proxy tunnels to the approved numeric address using a local transport fixture", {
	skip: process.platform !== "linux",
}, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "jz-proxy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const endpoint = join(dir, "fixture.sock");
	const fixture = net.createServer((socket) => socket.once("data", (data) => socket.end(data)));
	await new Promise((done) => fixture.listen(endpoint, done));
	t.after(() => fixture.close());
	const proxy = await openProxy(dir);
	t.after(() => proxy.close());
	const dial = net.connect;
	const targets = [];
	const stub = t.mock.method(net, "connect", (options) => {
		targets.push(options);
		return dial(endpoint);
	});
	syncBuiltinESMExports();
	try {
		const socket = dial(proxy.path);
		socket.write("CONNECT 8.8.8.8:443 HTTP/1.1\r\nHost: fixture\r\n\r\nhello");
		let response = "";
		for await (const bytes of socket) response += bytes;
		assert.match(response, /200 Connection Established\r\n\r\nhello/);
		assert.deepEqual(targets, [{ host: "8.8.8.8", port: 443, family: 4 }]);
	} finally {
		stub.mock.restore();
		syncBuiltinESMExports();
	}
});
test("proxy denies loopback and non-CONNECT requests without contacting a service", {
	skip: process.platform !== "linux",
}, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "proxy-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const proxy = await openProxy(dir);
	t.after(() => proxy.close());
	for (const line of ["CONNECT 127.0.0.1:443", "GET /", "CONNECT 169.254.169.254:443"]) {
		const socket = connect(proxy.path);
		socket.write(`${line} HTTP/1.1\r\nHost: fixture\r\n\r\n`);
		let data = "";
		for await (const chunk of socket) data += chunk;
		assert.match(data, /^HTTP\/1\.1 403/);
	}
});
