"""Pinsk 2026: prose printed around the day tables and the Triduum pages.

The published adapter reads a calendar page as day bands, so on the pages that
mix day tables with instructions it loses the text above the first table and
splits the text below the last one into two columns. These pages were checked
visually; here their prose is read again as full-width text and anchored by the
printed headings.
"""

from __future__ import annotations

import re

from ordo_common import evidence, join_hyphenated
from pdf_lines import build_lines, open_pdf, page_words, union_bbox

# Pages whose whole body is prose, and pages where it surrounds a day table.
FULL = {60, 61, 62, 64, 65, 66, 67, 70, 71, 91}
MIXED = {42: "above", 59: "both", 63: "both", 68: "both", 69: "both", 72: "both", 90: "below", 92: "above"}

HEADINGS = [
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ПАПЯЛЬЦОВУЮ", "ash"),
    (r"^Вялікі чацвер\. Імша Хрызма", "holy-thursday-chrism"),
    (r"^МАЛІТВА ПАСЛЯ ПОЎДНЯ", "holy-thursday-chrism"),
    (r"^СВЯТЫ ПАСХАЛЬНЫ ТРЫДУУМ$", "triduum"),
    (r"^УДЗЯЛЕННЕ СВЯТОЙ КАМУНІІ", "triduum-three-days"),
    (r"^ПАХАВАННЕ$", "triduum-three-days"),
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ІМШУ ВЯЧЭРЫ", "holy-thursday"),
    (r"^ПЕРАНЯСЕННЕ НАЙСВЯЦЕЙШАГА", "holy-thursday"),
    (r"^Аб’явы на Вялікую пятніцу", "announce-for-friday"),
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ВЯЛІКУЮ ПЯТНІЦУ", "good-friday"),
    (r"^Аб’явы на Вялікую суботу", "announce-for-saturday"),
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ВЯЛІКУЮ СУБОТУ", "holy-saturday"),
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ПАСХАЛЬНУЮ", "vigil"),
    (r"^РЭЗУРЭКЦЫЙНАЯ ПРАЦЭСІЯ", "vigil"),
    (r"^Аб’явы на Нядзелю Змёртвыхпаўстання", "easter-sunday"),
    (r"^НЕШПАРАМІ НЯДЗЕЛІ", "easter-sunday"),
    (r"^ЗВЫЧАЙНЫ ПЕРЫЯД", "ordinary-time"),
    (r"^ЛІТУРГІЧНЫЯ ЎКАЗАННІ НА ЎРАЧЫСТАСЦЬ", "corpus-christi"),
]
# Second lines of the headings above: they carry no norm of their own.
TITLE_TAIL = re.compile(r"^[А-ЯЁІЎ ]{4,}$|^ЗАКАНЧВАЕ")
ITEM = re.compile(r"^(?:•|\d{1,2}\.\s|Абрады:|В\. Амэн)")


def rules_of(page) -> list[float]:
    """Horizontal rules of the day tables."""
    return sorted(l["top"] for l in page.lines + page.rects + page.curves if l["width"] > 200 and l["height"] < 2)


def table_top(page) -> float:
    """Top of the first day table: where its column divider starts (the page
    also has a rule under the running header, so the first rule is not it)."""
    return min(l["top"] for l in page.lines + page.rects + page.curves if l["width"] < 2 and l["height"] > 20)


def prose_lines(page, number: int):
    words = [w for w in page_words(page) if w["top"] >= 26]
    if number in FULL:
        return build_lines(words, number)
    rules = rules_of(page)
    above = [w for w in words if w["bottom"] <= table_top(page) + 2]
    below = [w for w in words if w["top"] >= rules[-1] - 1]
    side = MIXED[number]
    return build_lines((above if side != "below" else []) + (below if side != "above" else []), number)


def blocks_of(path: str, file: str) -> list[dict]:
    items: list[dict] = []
    current: dict | None = None
    block = None
    pdf = open_pdf(path)
    for number in sorted(FULL | set(MIXED)):
        previous = None
        for line in prose_lines(pdf.pages[number - 1], number):
            text = line.text
            heading = next((name for pattern, name in HEADINGS if re.match(pattern, text)), None)
            if heading:
                block, current, previous = heading, None, line
                if heading == "holy-thursday-chrism" and text.startswith("МАЛІТВА"):
                    current = {"block": block, "lines": [line]}
                    items.append(current)
                elif text.startswith("НЕШПАРАМІ"):
                    current = {"block": block, "lines": [line]}
                    items.append(current)
                continue
            if current is None and TITLE_TAIL.match(text):
                previous = line
                continue
            if text.startswith("ЗАКАНЧВАЕ") and current:
                current["lines"].append(line)
                continue
            gap = previous is not None and previous.page == line.page and line.top - previous.bottom > 8
            if current is None or ITEM.match(text) or gap:
                current = {"block": block, "lines": [line]}
                items.append(current)
            else:
                current["lines"].append(line)
            previous = line
    result = []
    for item in items:
        lines = item["lines"]
        text = join_hyphenated([l.text for l in lines]).lstrip("• ")
        if item["block"] is None or len(text) < 12:
            continue
        first = [l for l in lines if l.page == lines[0].page]
        result.append({"block": item["block"], "text": text,
                       "evidence": evidence(file, page=lines[0].page, bbox=union_bbox(first), raw=text)})
    return result


def apply(result: dict, path: str, file: str) -> dict:
    """Replace the unreliable adapter items of these pages with `result["prose"]`."""
    pdf = open_pdf(path)
    covered = FULL | set(MIXED)
    below_top = {n: rules_of(pdf.pages[n - 1])[-1] for n, side in MIXED.items() if side != "above"}
    removed = 0

    def keep(item) -> bool:
        nonlocal removed
        removed += 1
        return False

    for section in result["sections"]:
        section["items"] = [i for i in section["items"] if i["evidence"]["page"] not in covered or keep(i)]
    result["sections"] = [s for s in result["sections"] if s["items"]]
    for day in result["days"]:
        day["lines"] = [
            i for i in day["lines"]
            if not (i["evidence"]["page"] in below_top and i["evidence"]["bbox"][1] >= below_top[i["evidence"]["page"]] - 1) or keep(i)
        ]
    # Easter Sunday announcements were attached to the previous Sunday.
    result["announcements"] = [a for a in result["announcements"] if a["evidence"]["page"] != 72 or keep(a)]
    result["prose"] = blocks_of(path, file)
    return {"diocese": "pinsk", "kind": "prose-around-day-tables", "pages": sorted(covered),
            "replacedItems": removed, "proseItems": len(result["prose"])}
