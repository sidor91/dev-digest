import { describe, expect, it } from "vitest";
import { safeGithubUrl } from "./github-urls";

describe("safeGithubUrl", () => {
  it.each([
    "https://github.com/acme/payments/pull/7",
    "https://github.com/acme/payments/actions/runs/1",
    "https://github.com/",
  ])("keeps the https://github.com link %s", (url) => {
    expect(safeGithubUrl(url)).toBe(url);
  });

  it.each([
    ["a script URL", "javascript:alert(1)"],
    ["a data URL", "data:text/html,<script>alert(1)</script>"],
    ["plain http", "http://github.com/acme/payments"],
    ["a host that only starts with github.com", "https://github.com.evil.example/acme"],
    ["a host that ends with github.com", "https://evilgithub.com/acme"],
    ["a subdomain of github.com", "https://gist.github.com/acme"],
    ["github.com as the user name of another host", "https://github.com@evil.example/acme"],
    ["a user name on github.com", "https://user@github.com/acme"],
    ["credentials on github.com", "https://user:secret@github.com/acme"],
    ["a port on github.com", "https://github.com:8443/acme"],
    ["github.com in the path of another host", "https://evil.example/https://github.com/"],
    ["a protocol-relative URL", "//github.com/acme"],
    ["a relative path", "/acme/payments"],
    ["text that is not a URL", "not a url"],
    ["an empty string", ""],
    ["null", null],
    ["undefined", undefined],
  ])("rejects %s", (_name, url) => {
    expect(safeGithubUrl(url)).toBeNull();
  });
});
