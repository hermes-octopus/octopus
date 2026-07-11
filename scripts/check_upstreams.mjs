#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lockPath = path.join(root, "upstreams.lock.yaml");

export function parseLock(text) {
  const upstreams = {};
  let inUpstreams = false;
  let current;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "upstreams:") {
      inUpstreams = true;
      continue;
    }
    if (!inUpstreams || !raw.trim() || raw.trimStart().startsWith("#")) continue;
    const section = /^  ([a-z0-9_-]+):\s*$/.exec(raw);
    if (section) {
      current = section[1];
      upstreams[current] = {};
      continue;
    }
    const field = /^    ([a-z0-9_-]+):\s+"?([^"#]+?)"?\s*$/.exec(raw);
    if (field && current) upstreams[current][field[1]] = field[2].trim();
  }
  return upstreams;
}

export function validateLock(upstreams) {
  const errors = [];
  for (const project of ["hermes", "opencode", "openwork"]) {
    if (!Object.hasOwn(upstreams, project)) errors.push(`missing upstream section: ${project}`);
  }
  for (const [name, item] of Object.entries(upstreams)) {
    for (const field of ["repository", "version", "tag", "commit", "compatibility_status"]) {
      if (!item[field]) errors.push(`${name}: missing ${field}`);
    }
    if (item.commit && !/^[0-9a-f]{40}$/.test(item.commit)) {
      errors.push(`${name}: commit must be a full 40-character lowercase SHA`);
    }
  }
  return errors;
}

async function latestRelease(repository, token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "hermes-octopus-upstream-checker",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return response.json();
}

export async function main(args = process.argv.slice(2)) {
  const allowed = new Set(["--validate-only", "--fail-on-update"]);
  const unknown = args.find((arg) => !allowed.has(arg));
  if (unknown) {
    console.error(`Unknown argument: ${unknown}`);
    return 1;
  }
  const upstreams = parseLock(await readFile(lockPath, "utf8"));
  const errors = validateLock(upstreams);
  if (errors.length) {
    console.error("Upstream lock validation failed:");
    for (const error of errors) console.error(`- ${error}`);
    return 1;
  }
  if (args.includes("--validate-only")) {
    console.log("upstreams.lock.yaml is valid");
    return 0;
  }

  const updates = [];
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  for (const [name, item] of Object.entries(upstreams)) {
    let release;
    try {
      release = await latestRelease(item.repository, token);
    } catch (error) {
      console.error(`- ${name}: release check failed: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const latestTag = String(release.tag_name ?? "");
    const published = String(release.published_at ?? "");
    const state = latestTag === item.tag ? "current" : "update available";
    console.log(`- ${name}: locked ${item.tag}; latest ${latestTag}; ${state}`);
    if (latestTag && latestTag !== item.tag) {
      updates.push([name, item.tag, latestTag, published]);
    }
  }
  if (!updates.length) return 0;

  console.log("\n## Upstream updates detected\n");
  console.log("| Project | Locked tag | Latest tag | Published |");
  console.log("|---|---|---|---|");
  for (const [name, current, latest, published] of updates) {
    console.log(`| ${name} | \`${current}\` | \`${latest}\` | ${published || "unknown"} |`);
  }
  console.log("\nNo supported version was changed automatically. Open a compatibility proposal and run the full test matrix.");
  return args.includes("--fail-on-update") ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
