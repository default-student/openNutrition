#!/usr/bin/env python3
"""Fork release workflow: is there a newer stable upstream release to merge, and is a build due?

Writes to GITHUB_OUTPUT: version (the version main will have), merge_tag and upstream_sha (set when
upstream has a newer stable release than main), build (true when no fork release of that version
has an APK yet) and source_sha (main as checked out).

Every build has a release of its own, lh-v<version>-lh.<build>: a published APK is never replaced.
"""
import base64
import json
import os
import re
import subprocess
import sys
from pathlib import Path

UPSTREAM = "DuarteSantos8/openNutrition"
RELEASE_PREFIX = "lh-v"
SEMVER = re.compile(r"^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")


def version_key(value):
    match = SEMVER.fullmatch(value)
    if not match:
        raise ValueError(f"Unsupported semantic version: {value}")
    major, minor, patch, prerelease = match.groups()
    # Stable is greater than every prerelease with the same numbers.
    identifiers = () if prerelease is None else tuple(
        (0, int(part)) if part.isdigit() else (1, part) for part in prerelease.split("."))
    return (int(major), int(minor), int(patch), 1 if prerelease is None else 0, identifiers)


def newest_stable(releases):
    stable = []
    for release in releases:
        match = SEMVER.fullmatch(release.get("tag_name", ""))
        if match and match.group(4) is None and not release.get("draft") and not release.get("prerelease"):
            stable.append(release)
    if not stable:
        raise ValueError("Upstream has no stable semantic-version release")
    return max(stable, key=lambda release: version_key(release["tag_name"]))


def builds_of(releases, version):
    """The fork's releases of one upstream version: lh-v0.3.3-lh.4, and lh-v0.3.3 from before builds were numbered."""
    tag = re.compile(re.escape(RELEASE_PREFIX + version) + r"(-lh\.\d+)?")
    return [release for release in releases if tag.fullmatch(release.get("tag_name", ""))]


def decide(local_version, upstream_version, fork_releases, force=False):
    target = max((local_version, upstream_version), key=version_key)
    merge = version_key(target) > version_key(local_version)
    has_apk = any(asset.get("name", "").lower().endswith(".apk")
                  for release in builds_of(fork_releases, target) for asset in release.get("assets", []))
    return {"version": target, "merge": merge, "build": "true" if force or not has_apk else "false"}


def git(*args):
    return subprocess.run(["git", *args], check=True, text=True, capture_output=True).stdout.strip()


def api_json(endpoint, paginate=False):
    args = ["gh", "api"] + (["--paginate", "--jq", ".[] | @json"] if paginate else []) + [endpoint]
    out = subprocess.run(args, check=True, text=True, capture_output=True).stdout
    return [json.loads(line) for line in out.splitlines()] if paginate else json.loads(out)


def main():
    if sys.argv[1:] != ["resolve"]:
        raise SystemExit("Usage: fork-release.py resolve")
    local_version = json.loads(Path("package.json").read_text())["version"]
    upstream_tag = newest_stable(api_json(f"repos/{UPSTREAM}/releases?per_page=100", paginate=True))["tag_name"]
    package = api_json(f"repos/{UPSTREAM}/contents/package.json?ref={upstream_tag}")
    upstream_version = json.loads(base64.b64decode(package["content"]).decode())["version"]
    fork_releases = api_json(f"repos/{os.environ['GITHUB_REPOSITORY']}/releases?per_page=100", paginate=True)
    result = decide(local_version, upstream_version, fork_releases, os.environ.get("FORCE_BUILD") == "true")
    upstream_sha = ""
    if result["merge"]:
        ref = "refs/remotes/upstream/fork-release"
        git("fetch", "upstream", f"+refs/tags/{upstream_tag}:{ref}")
        upstream_sha = git("rev-parse", f"{ref}^{{commit}}")
        if json.loads(git("show", f"{upstream_sha}:package.json"))["version"] != upstream_version:
            raise ValueError("The fetched upstream tag does not carry the version the API reported")
    outputs = {"version": result["version"], "build": result["build"], "merge_tag": upstream_tag if result["merge"] else "",
               "upstream_sha": upstream_sha, "source_sha": git("rev-parse", "HEAD")}
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        for key, value in outputs.items():
            output.write(f"{key}={value}\n")
    print(f"Upstream newest stable: {upstream_tag}; main: v{local_version}; target: v{result['version']}; build: {result['build']}")


if __name__ == "__main__":
    main()
