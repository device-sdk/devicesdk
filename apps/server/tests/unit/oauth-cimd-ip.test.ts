import { describe, expect, test } from "bun:test";
import {
	isForbiddenIp,
	isPublicIp,
	parseIpAddress,
} from "../../src/oauth/cimd/ip";

describe("cimd IP classifier: IPv4", () => {
	const forbidden = [
		"0.0.0.0",
		"0.1.2.3",
		"10.0.0.1",
		"10.255.255.255",
		"100.64.0.1",
		"100.127.255.254",
		"127.0.0.1",
		"127.255.255.255",
		"169.254.0.1",
		"169.254.169.254",
		"172.16.0.1",
		"172.31.255.255",
		"192.168.1.1",
		"192.0.0.1",
		"192.0.2.1",
		"192.31.196.1",
		"192.31.196.255",
		"192.52.193.1",
		"192.52.193.255",
		"192.88.99.1",
		"192.175.48.1",
		"192.175.48.255",
		"198.18.0.1",
		"198.19.255.255",
		"198.51.100.1",
		"203.0.113.1",
		"224.0.0.1",
		"239.255.255.255",
		"240.0.0.1",
		"255.255.255.255",
	];
	for (const ip of forbidden) {
		test(`forbidden: ${ip}`, () => {
			expect(isForbiddenIp(ip)).toBe(true);
			expect(isPublicIp(ip)).toBe(false);
		});
	}

	const publicIps = [
		"1.1.1.1",
		"8.8.8.8",
		"93.184.216.34",
		"11.0.0.1",
		"100.63.255.255",
		"100.128.0.0",
		"172.15.255.255",
		"172.32.0.1",
		"192.0.1.1",
		"192.0.3.1",
		"192.31.195.255",
		"192.31.197.1",
		"192.52.192.255",
		"192.52.194.1",
		"192.175.47.255",
		"192.175.49.1",
		"198.17.255.255",
		"198.20.0.0",
		"198.51.101.1",
		"203.0.114.1",
		"223.255.255.255",
	];
	for (const ip of publicIps) {
		test(`public: ${ip}`, () => {
			expect(isForbiddenIp(ip)).toBe(false);
			expect(isPublicIp(ip)).toBe(true);
		});
	}

	test("invalid or non-IP strings fail closed", () => {
		for (const value of [
			"",
			"example.com",
			"999.1.1.1",
			"01.2.3.4",
			"192.168.evil.com",
			"10.evil.com",
			"fe8b.example.com",
		]) {
			expect(isForbiddenIp(value)).toBe(true);
		}
	});
});

describe("cimd IP classifier: IPv6", () => {
	const forbidden = [
		"::",
		"::1",
		"fc00::1",
		"fd12:3456:789a::1",
		"fe80::1",
		"febf::1",
		"fec0::1",
		"ff02::1",
		"::ffff:127.0.0.1",
		"::ffff:10.0.0.1",
		"::ffff:192.168.1.1",
		"::ffff:8.8.8.8",
		"64:ff9b::7f00:1",
		"64:ff9b::808:808",
		"64:ff9b:1::1",
		"100::1",
		"2001::1",
		"2001:1ff::1",
		"2001:db8::1",
		"2001:0db8:0000:0000:0000:0000:0000:0001",
		"2002::1",
		"2001:2::1",
		"3fff::1",
		"3fff:0fff:ffff:ffff:ffff:ffff:ffff:ffff",
		"5f00::1",
		"5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
	];
	for (const ip of forbidden) {
		test(`forbidden: ${ip}`, () => {
			expect(isForbiddenIp(ip)).toBe(true);
			expect(isPublicIp(ip)).toBe(false);
		});
	}

	const publicIps = [
		"2606:4700:4700::1111",
		"2001:4860:4860::8888",
		"2a00:1450:4001:81b::200e",
		"0fe8::1",
		"fd::2",
		"3fff:1000::1",
		"5f01::1",
		"5eff:ffff::1",
	];
	for (const ip of publicIps) {
		test(`public: ${ip}`, () => {
			expect(isForbiddenIp(ip)).toBe(false);
			expect(isPublicIp(ip)).toBe(true);
		});
	}

	test("bracketed IPv6 is parsed the same way", () => {
		expect(parseIpAddress("[::1]")?.family).toBe(6);
		expect(isForbiddenIp("[::1]")).toBe(true);
		expect(isForbiddenIp("[2606:4700:4700::1111]")).toBe(false);
	});
});
