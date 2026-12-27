"""Tries the deletion rules of rules.json on events, with Sentry's own published library (#534).

It changes nothing at Sentry: the owner sets the rules there by hand.

By hand, on this Mac, in a Python environment that is deleted afterwards:

    python3 -m venv "$ENVIRONMENT"
    "$ENVIRONMENT/bin/pip" install --require-hashes -r scripts/sentry-project/requirements.txt
    "$ENVIRONMENT/bin/python" -I scripts/sentry-project/try-rules.py --check
    "$ENVIRONMENT/bin/python" -I scripts/sentry-project/try-rules.py < events > stripped

--check holds that every selector is valid, and what the rules delete and leave.
Without it: one event as JSON on each line in, the same without what is deleted out.

Only for the reports of test builds, which hold planted text and nothing real.
It shows what the library does, not what Sentry's servers do.
"""

import json
import os
import sys

from sentry_relay.processing import (
    convert_datascrubbing_config,
    pii_strip_event,
    validate_pii_config,
    validate_pii_selector,
)

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "rules.json"), encoding="utf-8") as file:
    LIST = json.load(file)

REMOVE = {"type": "anything", "redaction": {"method": "remove"}}


def apply(event, selectors):
    config = {"rules": {"0": REMOVE}, "applications": {selector: ["0"] for selector in selectors}}
    validate_pii_config(json.dumps(config))
    return pii_strip_event(config, event)


def scrub(event):
    """The scrubbers that the project's switches turn on. Sentry runs them after the rules."""
    settings = LIST["settings"]
    return pii_strip_event(
        convert_datascrubbing_config(
            {
                "scrubData": settings["dataScrubber"],
                "scrubDefaults": settings["dataScrubberDefaults"],
                "scrubIpAddresses": settings["scrubIPAddresses"],
                "excludeFields": settings["safeFields"],
                "sensitiveFields": [],
            }
        ),
        event,
    )


def valid(selector):
    try:
        validate_pii_selector(selector)
        return True
    except ValueError:
        return False


# Each deletion rule has something to delete here, in a name too where code can
# choose one. The rest is what must stay.
GONE = "PLANTED"
FRAME = {"function": "crash", "filename": "a.swift", "package": "/x/Ansari.app/Ansari", "instruction_addr": "0x1"}


def sample():
    return {
        "platform": "cocoa",
        "level": "fatal",
        "release": "chat.ansari.app@4.0.0+1",
        "logentry": {"formatted": GONE, "params": [GONE]},
        "exception": {
            "values": [
                {"type": "NSRangeException", "value": GONE, "stacktrace": {"frames": [FRAME]}},
                {"type": "Cause", "value": GONE, "stacktrace": {"frames": [FRAME]}},
            ]
        },
        "threads": {"values": [{"id": "1", "name": "hades", "stacktrace": {"frames": [FRAME]}}]},
        "contexts": {
            "user info": {GONE: GONE, "more": {GONE: 1}},
            "device": {
                "type": "device",
                "model": "iPhone18,3",
                "free_memory": 5,
                "locale": "en_AU",
                "timezone": "Australia/Sydney",
                "id": GONE,
                "name": GONE,
                "boot_time": GONE,
            },
            "app": {"type": "app", "device_app_hash": GONE, "permissions": {"CAMERA": "not_granted"}},
            "ota_updates": {"type": "ota_updates", "update_id": "0191b6a0-0000-7000-8000-000000000534"},
        },
        "user": {"id": GONE, "ip_address": "203.0.113.9", "data": {GONE: GONE}, "geo": {"city": GONE}},
        "breadcrumbs": {"values": [{"message": GONE, "data": {GONE: GONE}}]},
        "extra": {GONE: GONE},
        "request": {"url": "https://example.org/" + GONE, "headers": [[GONE, GONE]], "data": {GONE: GONE}},
        "tags": [["error_code", "INVALID_TOKEN"]],
    }


def without_empty(value):
    """An event without its empty places and without `_meta`, where the library notes what it did."""
    if isinstance(value, dict):
        value = {k: without_empty(v) for k, v in value.items() if k != "_meta"}
        return {k: v for k, v in value.items() if v not in (None, {}, [])}
    if isinstance(value, list):
        return [without_empty(item) for item in value]
    return value


def check():
    problems = []
    selectors = LIST["remove"]

    problems += ["not a valid selector: " + s for s in selectors if not valid(s)]
    # The control: the same with a mistake in it is refused.
    for mistake in ("contexts.user info", "contexts.'user info", "exception.values.*.", "$nosuch.**"):
        if valid(mistake):
            problems.append("accepted, and should not be: " + mistake)
    if problems:
        return problems

    stripped = apply(sample(), selectors)
    if GONE in json.dumps(stripped):
        problems.append("the planted text is still there: " + json.dumps(without_empty(stripped)))

    wanted = sample()
    for name in ("logentry", "user", "extra", "request", "breadcrumbs"):
        del wanted[name]
    for value in wanted["exception"]["values"]:
        del value["value"]
    del wanted["contexts"]["user info"]
    for name in ("id", "name", "boot_time"):
        del wanted["contexts"]["device"][name]
    del wanted["contexts"]["app"]["device_app_hash"]
    for title, event in (("the rules", stripped), ("the rules and the scrubbers", scrub(stripped))):
        left = without_empty(event)
        # An emptied breadcrumb keeps its place in the list.
        if not any(left.get("breadcrumbs", {}).get("values", [])):
            left.pop("breadcrumbs", None)
        for name in sorted(set(left) | set(wanted)):
            if left.get(name) != wanted.get(name):
                problems.append(title + " leave another " + name + ": " + json.dumps(left.get(name)))

    # No rule reaches the name of a thread, so none is listed, and the device check
    # holds that no planted text is in one. Should that change, a rule is wanted.
    for selector in ("threads.values.*.name", "$thread.**", "**"):
        if apply(sample(), [selector])["threads"] != sample()["threads"]:
            problems.append("a rule can delete the name of a thread now, and none is listed: " + selector)

    # Each rule is needed for the sample, but for two that another one covers. They
    # are second locks: each still deletes its part should the wider one be lost.
    covered = {"$user.geo.**": "$user.**", "$message": "logentry.**"}
    for selector in selectors:
        rest = [s for s in selectors if s != selector]
        if selector not in covered and GONE not in json.dumps(apply(sample(), rest)):
            problems.append("nothing in the sample needs the rule " + selector)
        elif selector in covered and GONE in json.dumps(apply(sample(), rest)):
            problems.append(selector + " is no longer covered by " + covered[selector])
    return problems


if sys.argv[1:] == ["--check"]:
    found = check()
    for problem in found:
        print("try-rules.py: " + problem, file=sys.stderr)
    if found:
        sys.exit(1)
    print("try-rules.py: %d selectors are valid, delete what is planted and leave the rest" % len(LIST["remove"]))
elif sys.argv[1:]:
    sys.exit("try-rules.py: takes --check, or events on its input")
else:
    count = 0
    for line in sys.stdin:
        if line.strip():
            print(json.dumps(apply(json.loads(line), LIST["remove"])))
            count += 1
    if not count:
        sys.exit("try-rules.py: no event on its input")
