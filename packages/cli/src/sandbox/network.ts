import { resolve4 } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect, isIPv4, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

const blocked = new BlockList();
for (const range of [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.0.2.0/24",
	"192.88.99.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"198.51.100.0/24",
	"203.0.113.0/24",
	"224.0.0.0/3",
]) {
	const [address, bits] = range.split("/");
	blocked.addSubnet(address, Number(bits));
}
blocked.addAddress("168.63.129.16");
const denied = () => new Error("SANDBOX_NETWORK_DENIED");

function publicHost(authority: string) {
	const match = /^([a-z0-9.-]{1,253}):443$/i.exec(authority);
	if (!match) throw denied();
	const host = match[1].toLowerCase();
	if (
		!host.includes(".") ||
		/\.(?:local|internal|localhost|home|lan)$/.test(host) ||
		host.split(".").some((part) => !part || part.length > 63 || part.startsWith("-") || part.endsWith("-"))
	)
		throw denied();
	if (!isIPv4(host) && !/[a-z]/.test(host.split(".").at(-1) ?? "")) throw denied();
	if (isIPv4(host) && blocked.check(host)) throw denied();
	return host;
}

export function networkHosts(network: string, value: string | undefined) {
	if (value === undefined) return undefined;
	if (network !== "public-443" || value.length > 8192) throw new Error("SANDBOX_INVALID_HOSTS");
	try {
		return Object.freeze([...new Set(value.split(",").map((name) => publicHost(`${name}:443`)))].sort());
	} catch {
		throw new Error("SANDBOX_INVALID_HOSTS");
	}
}

// Refuse unlisted names before DNS. Connect only to the address checked here.
export async function publicTarget(
	authority: string,
	lookup: (name: string) => Promise<string[]> = resolve4,
	hosts?: readonly string[],
) {
	const host = publicHost(authority);
	if (hosts && !hosts.includes(host)) throw denied();
	const addresses = isIPv4(host) ? [host] : await lookup(host);
	// Refresh after DNS: a VPN or other interface can change during a session.
	const local = new BlockList();
	for (const info of Object.values(networkInterfaces()).flat()) {
		if (info?.family !== "IPv4") continue;
		if (!info.cidr) throw denied();
		const prefix = Number(info.cidr.split("/")[1]);
		if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) throw denied();
		local.addSubnet(info.address, prefix);
	}
	if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || blocked.check(ip) || local.check(ip))) throw denied();
	return addresses[0];
}

export async function openProxy(directory: string, hosts?: readonly string[]) {
	const path = join(directory, "connect.sock");
	const sockets = new Set<Socket>();
	let attempts = 0;
	let resolving = 0;
	const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (_request, response) => {
		response.writeHead(403, { Connection: "close" });
		response.end();
	});
	server.maxConnections = 32;
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		socket.setTimeout(30000, () => socket.destroy());
	});
	server.on("connect", async (request, client, head) => {
		client.on("error", () => client.destroy());
		try {
			if (++attempts > 512 || resolving >= 32) throw denied();
			resolving++;
			const ip = await publicTarget(request.url ?? "", resolve4, hosts).finally(() => {
				resolving--;
			});
			if (client.destroyed || !server.listening) return;
			const upstream = connect({ host: ip, port: 443, family: 4 });
			client.once("close", () => upstream.destroy());
			upstream.on("error", () => client.destroy());
			upstream.once("close", () => client.destroy());
			upstream.once("connect", () => {
				client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				if (head.length) upstream.write(head);
				client.pipe(upstream);
				upstream.pipe(client);
			});
		} catch {
			client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.on("error", (error) => {
			server.close();
			for (const socket of sockets) socket.destroy();
			reject(error);
		});
		server.listen(path, () => resolve());
	});
	return {
		path,
		close() {
			server.close();
			for (const socket of sockets) socket.destroy();
		},
	};
}
