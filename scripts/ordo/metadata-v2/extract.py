#!/usr/bin/env python3
"""Ordo Metadata V2: re-run the four adapters on the 2026-2027 editions.

Usage: python3 scripts/ordo/metadata-v2/extract.py --sources DIR [--out DIR]

DIR is the unpacked private archive (`<year>/<diocese>/<file>`). The originals
are only read. The published build (`scripts/ordo/extract.py`) is not changed.
Output goes to `.ordo-sources/metadata-v2/raw` (ignored by Git).

Source-specific corrections are applied here and recorded in
`unresolved` / `corrections` so that a reviewer can check them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "ordo"))
sys.path.insert(0, HERE)

import adapter_grodno  # noqa: E402
import adapter_minsk  # noqa: E402
import adapter_pinsk  # noqa: E402
import adapter_vitebsk  # noqa: E402
import pinsk_prose  # noqa: E402

SOURCES = {
    "minsk-mohilev": (adapter_minsk, "2027/minsk-mohilev", "2026-2027"),
    "vitebsk": (adapter_vitebsk, "2027/vitebsk", "2026-2027"),
    "grodno": (adapter_grodno, "2027/grodno", "2027"),
    "pinsk": (adapter_pinsk, "2026/pinsk", "2026"),
}

corrections: list[dict] = []


def patch_vitebsk() -> None:
    """The III Sunday of Lent is printed as «21 сакавіка» (it is 28 February 2027)."""
    read = adapter_vitebsk.read_paragraphs

    def patched(path):
        paragraphs = read(path)
        for p in paragraphs:
            if p["text"].startswith("21 сакавіка") and "ІІІ НЯДЗЕЛЯ ВЯЛІКАГА ПОСТУ" in p["text"]:
                p["text"] = p["text"].replace("21 сакавіка", "28 лютага", 1)
                corrections.append({"diocese": "vitebsk", "kind": "source-date-typo", "paragraph": p["index"],
                                    "printed": "21 сакавіка", "used": "28 лютага"})
        return paragraphs

    adapter_vitebsk.read_paragraphs = patched


def fix_vitebsk_sections(result: dict) -> None:
    """Section headings whose period guess is wider than what they say."""
    for section in result["sections"]:
        title = unicodedata.normalize("NFC", section["title"]).upper()
        if "СВЯТОГА ЯНА" in title or ("НАРАДЖЭННЯ СВЯТОГА" in title):
            corrections.append({"diocese": "vitebsk", "kind": "section-scope", "section": section["title"],
                                "was": section.get("scopeHint"), "now": "anchor day"})
            section["scopeHint"] = None
        elif "З 17 ДА 24 СНЕЖНЯ" in title:
            corrections.append({"diocese": "vitebsk", "kind": "section-scope", "section": section["title"],
                                "was": section.get("scopeHint"), "now": "advent dec17-24"})
            section["scopeHint"] = "period-phase"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sources", required=True)
    parser.add_argument("--out", default=os.path.join(ROOT, ".ordo-sources", "metadata-v2", "raw"))
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    patch_vitebsk()
    inventory = []
    for diocese, (module, folder, period) in SOURCES.items():
        directory = os.path.join(args.sources, folder)
        names = [n for n in os.listdir(directory) if not n.startswith(".")]
        if len(names) != 1:
            raise SystemExit(f"{folder}: expected exactly one source file, found {len(names)}")
        path = os.path.join(directory, names[0])
        module.FILE = unicodedata.normalize("NFC", names[0])
        result = module.extract(path)
        if diocese == "vitebsk":
            fix_vitebsk_sections(result)
        if diocese == "pinsk":
            corrections.append(pinsk_prose.apply(result, path, module.FILE))
        with open(path, "rb") as handle:
            data = handle.read()
        days = [d["date"] for d in result["days"] if not d.get("preview")]
        inventory.append({
            "diocese": diocese, "period": period, "file": module.FILE,
            "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
            "adapter": module.__name__, "days": len(days), "from": min(days), "to": max(days),
            "sections": len(result["sections"]), "announcements": len(result["announcements"]),
            "excluded": len(result["excluded"]), "unresolved": len(result["unresolved"]),
        })
        with open(os.path.join(args.out, f"{diocese}.json"), "w", encoding="utf-8") as handle:
            json.dump(result, handle, ensure_ascii=False, indent=1)
        print(f"{diocese}: {len(days)} days {min(days)}..{max(days)}")
    with open(os.path.join(args.out, "inventory.json"), "w", encoding="utf-8") as handle:
        json.dump({"sources": inventory, "corrections": corrections}, handle, ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
